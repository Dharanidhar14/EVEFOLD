import { config as loadEnv } from "dotenv";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

const ENV_PATH = path.resolve(process.cwd(), ".env.local");
loadEnv({ path: ENV_PATH, override: true });

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function probeAppConnection(connectionString: string): Promise<boolean> {
  const probePool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10000,
  });
  try {
    const res = await probePool.query<{ current_user: string }>(
      "SELECT current_user",
    );
    return res.rows[0]?.current_user === "app_runtime";
  } catch {
    return false;
  } finally {
    await probePool.end().catch(() => {});
  }
}

function upsertEnvVar(envPath: string, key: string, value: string): void {
  const serialized = `${key}="${value}"`;
  let existing = "";
  if (fs.existsSync(envPath)) {
    existing = fs.readFileSync(envPath, "utf8");
  }

  const lineBreak = existing.includes("\r\n") ? "\r\n" : "\n";
  const lines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  const keyRegex = new RegExp(`^\\s*${key}\\s*=`);
  let replaced = false;

  const updatedLines = lines.map((line) => {
    if (keyRegex.test(line)) {
      replaced = true;
      return serialized;
    }
    return line;
  });

  if (!replaced) {
    if (updatedLines.length > 0 && updatedLines[updatedLines.length - 1] === "") {
      updatedLines[updatedLines.length - 1] = serialized;
      updatedLines.push("");
    } else {
      updatedLines.push(serialized);
    }
  }

  const content = updatedLines.join(lineBreak);
  const tmpPath = `${envPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, envPath);
}

async function main(): Promise<void> {
  const directUrl = requireEnv("DIRECT_URL");
  const databaseUrl = requireEnv("DATABASE_URL");
  const rotate = process.argv.includes("--rotate");

  const adminPool = new Pool({
    connectionString: directUrl,
    max: 1,
    connectionTimeoutMillis: 10000,
  });

  try {
    const existingRole = await adminPool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolcanlogin: boolean;
      rolreplication: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin, rolreplication
       FROM pg_roles
       WHERE rolname = 'app_runtime'`,
    );
    const existingFlags = existingRole.rows[0];
    const roleExists = Boolean(existingFlags);

    let appDatabaseUrl = process.env.APP_DATABASE_URL?.trim() ?? "";
    let needsPasswordUpdate = rotate || !appDatabaseUrl;

    if (existingFlags) {
      const attrsToEnforce: string[] = [];
      if (!existingFlags.rolcanlogin) attrsToEnforce.push("LOGIN");
      if (existingFlags.rolsuper) attrsToEnforce.push("NOSUPERUSER");
      if (existingFlags.rolbypassrls) attrsToEnforce.push("NOBYPASSRLS");
      if (existingFlags.rolcreatedb) attrsToEnforce.push("NOCREATEDB");
      if (existingFlags.rolcreaterole) attrsToEnforce.push("NOCREATEROLE");
      if (existingFlags.rolreplication) attrsToEnforce.push("NOREPLICATION");

      if (attrsToEnforce.length > 0) {
        await adminPool.query(
          `ALTER ROLE app_runtime WITH ${attrsToEnforce.join(" ")}`,
        );
      }
      if (!needsPasswordUpdate) {
        const probeOk = await probeAppConnection(appDatabaseUrl);
        if (!probeOk) {
          needsPasswordUpdate = true;
        }
      }
    }

    if (!roleExists || needsPasswordUpdate) {
      const password = crypto.randomBytes(32).toString("base64url");
      const ddlSql = roleExists
        ? "SELECT format('ALTER ROLE app_runtime WITH PASSWORD %L', $1::text) AS ddl"
        : "SELECT format('CREATE ROLE app_runtime WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', $1::text) AS ddl";

      const ddlResult = await adminPool.query<{ ddl: string }>(ddlSql, [
        password,
      ]);
      const ddl = ddlResult.rows[0]?.ddl;
      if (!ddl) {
        throw new Error("Failed to construct role DDL statement");
      }
      await adminPool.query(ddl);

      const parsedUrl = new URL(databaseUrl);
      parsedUrl.username = "app_runtime";
      parsedUrl.password = password;
      appDatabaseUrl = parsedUrl.toString();

      upsertEnvVar(ENV_PATH, "APP_DATABASE_URL", appDatabaseUrl);
    }

    const flagsResult = await adminPool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolcanlogin: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin
       FROM pg_roles
       WHERE rolname = 'app_runtime'`,
    );

    const flags = flagsResult.rows[0];
    if (
      !flags ||
      flags.rolsuper !== false ||
      flags.rolbypassrls !== false ||
      flags.rolcreatedb !== false ||
      flags.rolcreaterole !== false ||
      flags.rolcanlogin !== true
    ) {
      throw new Error("app_runtime role flags verification failed");
    }

    const verified = await probeAppConnection(appDatabaseUrl);
    if (!verified) {
      throw new Error("APP_DATABASE_URL connection probe failed");
    }

    console.log("app_runtime provisioned and verified");
  } finally {
    await adminPool.end();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "Unknown error";
  console.error(`Role provisioning failed: ${message}`);
  process.exitCode = 1;
});

import dns from "node:dns";
import tls from "node:tls";
import type { PoolConfig } from "pg";

/**
 * Builds a pg PoolConfig, optionally resolving the DB hostname through custom
 * DNS servers when TEST_DNS_SERVERS is set (e.g. "8.8.8.8") while preserving
 * strict TLS verification against the original hostname.
 */
export async function createPoolConfig(
  connectionString: string,
  max = 5,
  connectionTimeoutMillis = 10000,
): Promise<PoolConfig> {
  const rawServers = process.env.TEST_DNS_SERVERS?.trim();
  if (!rawServers) {
    return {
      connectionString,
      max,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis,
    };
  }

  const servers = rawServers
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (servers.length === 0) {
    throw new Error("TEST_DNS_SERVERS was set but contained no valid DNS server IPs");
  }

  const url = new URL(connectionString);
  const host = url.hostname;
  if (!host) {
    throw new Error("Database connection string is missing a hostname");
  }

  const resolver = new dns.promises.Resolver();
  resolver.setServers(servers);
  const addresses = await resolver.resolve4(host);
  const targetIp = addresses[0];
  if (!targetIp) {
    throw new Error(`Custom DNS resolution returned no IPv4 addresses for ${host}`);
  }

  url.hostname = targetIp;
  // Remove sslmode/channel_binding only on the in-memory URL so pg does not
  // overwrite ssl.servername with the IP literal.
  url.searchParams.delete("sslmode");
  url.searchParams.delete("channel_binding");

  return {
    connectionString: url.toString(),
    max,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis,
    ssl: {
      servername: host,
      rejectUnauthorized: true,
      checkServerIdentity: (_ip, cert) => tls.checkServerIdentity(host, cert),
    },
  };
}

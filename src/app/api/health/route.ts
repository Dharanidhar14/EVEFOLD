import { getHealthStatus } from "@/lib/server/gift-service";
import { jsonNoStore } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const status = await getHealthStatus();
  return jsonNoStore(status, status.ok ? 200 : 503);
}

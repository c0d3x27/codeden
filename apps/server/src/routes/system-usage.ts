import type { SystemUsage } from "@codeden/contracts";
import { Hono } from "hono";
import { SystemUsageSampler } from "../services/system-usage";

/** `/api/system`: the load of this computer, for the System panel beside a session (§13). */
export function systemUsageRoutes(sampler = new SystemUsageSampler()) {
  return new Hono().get("/usage", async (c) => {
    const body: SystemUsage = await sampler.sample();
    return c.json(body);
  });
}

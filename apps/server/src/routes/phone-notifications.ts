import { Hono } from "hono";
import type { AppServices } from "../services/container";

/** `/api/notifications/phone`: the last delivery's failure, and a test message (§11.1). */
export function phoneNotificationRoutes(s: AppServices) {
  return new Hono()
    .get("/", (c) => c.json(s.phoneNotifications.status()))
    .post("/test", async (c) => c.json(await s.phoneNotifications.test()));
}

import { isFactorySession, type Session } from "@codeden/contracts";

export { FACTORY_STARTER, isFactorySession } from "@codeden/contracts";

/** Native factory assignments, not arbitrary sessions with a similarly named work key. */
export function isLocalFactorySession(s: Pick<Session, "startedBy" | "workKey">): boolean {
  return isFactorySession(s) && Boolean(s.workKey?.startsWith("factory:local:"));
}

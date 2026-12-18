import type { LocalForgeSnapshot } from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import { LocalIssues } from "./local-issues";

/** Native issue backend, independent of the GitHub service. */
export class LocalForge {
  readonly issues: LocalIssues;

  constructor(db: Db, store: EventStore) {
    this.issues = new LocalIssues(db, store);
  }

  snapshot(projectId: string): LocalForgeSnapshot {
    return { backend: "local", issues: this.issues.list(projectId) };
  }
}

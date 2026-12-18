import type { LocalForgeSnapshot } from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import type { Exec } from "../exec";
import type { RunnerPort } from "../runner-port";
import { LocalChanges } from "./local-changes";
import { LocalChecks } from "./local-checks";
import { LocalIssues } from "./local-issues";
import { LocalMerges } from "./local-merges";

/** Shared local backend instance. No GitHub service is needed to construct it. */
export class LocalForge {
  readonly issues: LocalIssues;
  readonly changes: LocalChanges;
  readonly checks: LocalChecks;
  readonly merges: LocalMerges;

  constructor(db: Db, store: EventStore, exec: Exec, runner: RunnerPort) {
    this.issues = new LocalIssues(db, store);
    this.changes = new LocalChanges(db, store, this.issues, exec);
    this.checks = new LocalChecks(db, store, this.changes, exec, runner);
    this.merges = new LocalMerges(db, store, this.changes, this.checks, this.issues, exec);
  }

  snapshot(projectId: string): LocalForgeSnapshot {
    return {
      backend: "local",
      issues: this.issues.list(projectId),
      changes: this.changes.list(projectId),
      merges: this.merges.history(projectId),
    };
  }
}

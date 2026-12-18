/**
 * A server process for the batch crash test: stores runner events together with
 * `ingestRunnerEvents`, and stops inside the batch's transaction at the first event whose
 * payload holds `marker`, after the events before it and their projections were written. It
 * creates `ready` there and waits to be killed.
 *   node --import tsx batch-crash-writer.ts <db> <ready> <events.json> <marker>
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { RunnerEventMessage } from "@codeden/contracts";
import { openDatabase } from "../../src/db/client";
import { ingestRunnerEvents } from "../../src/events/ingest-batch";
import { EventStore } from "../../src/events/store";

const [dbFile, ready, eventsFile, marker] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const database = openDatabase(dbFile);
database.client.function("stop_here", (payload) => {
  if (!String(payload).includes(marker)) return 0;
  writeFileSync(ready, "");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // until killed
  return 0;
});
database.client.exec(`
  CREATE TEMP TRIGGER stop_here BEFORE INSERT ON main.events
    WHEN stop_here(NEW.payload) BEGIN SELECT 1; END;
`);
const events = JSON.parse(readFileSync(eventsFile, "utf8")) as RunnerEventMessage[];
ingestRunnerEvents(database.db, new EventStore(database.db), "r1", events);
process.stderr.write("batch-crash-writer: the batch committed; it should have been killed\n");
process.exit(1);

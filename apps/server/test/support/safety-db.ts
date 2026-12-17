import { type Database, openDatabase } from "../../src/db/client";
import { EventStore } from "../../src/events/store";
import { sampleSession } from "../helpers";

/**
 * A real SQLite database for the event pipeline's data-safety tests: sessions s1 and s2, and
 * temporary triggers that fail the writes `failOn` picks with a real SQLite error, in the
 * middle of whatever transaction makes them.
 */
export function safetyDb(path: string): {
  database: Database;
  store: EventStore;
  /** Fail the next `times` writes to `table` whose JSON holds `marker`. */
  failOn: (table: "events" | "items" | "runner_state", marker: string, times?: number) => void;
} {
  const database = openDatabase(path);
  const store = new EventStore(database.db);
  store.append([
    { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
    {
      type: "session.created",
      sessionId: "s2",
      payload: { session: { ...sampleSession, id: "s2" } },
    },
  ]);
  let armed: { table: string; marker: string; times: number } | null = null;
  // Counted in JavaScript: a counter in the database would be rolled back with the batch.
  database.client.function("fail_write", (table, json) => {
    if (!armed || armed.table !== table || !String(json).includes(armed.marker)) return 0;
    armed.times -= 1;
    if (armed.times <= 0) armed = null;
    return 1;
  });
  database.client.exec(`
    CREATE TEMP TRIGGER fail_event BEFORE INSERT ON main.events
      WHEN fail_write('events', NEW.payload) BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    CREATE TEMP TRIGGER fail_item_insert BEFORE INSERT ON main.items
      WHEN fail_write('items', NEW.data) BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    CREATE TEMP TRIGGER fail_item_update BEFORE UPDATE ON main.items
      WHEN fail_write('items', NEW.data) BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    CREATE TEMP TRIGGER fail_ack_insert BEFORE INSERT ON main.runner_state
      WHEN fail_write('runner_state', NEW.runner_id) BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    CREATE TEMP TRIGGER fail_ack_update BEFORE UPDATE ON main.runner_state
      WHEN fail_write('runner_state', NEW.runner_id) BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
  `);
  return {
    database,
    store,
    failOn: (table, marker, times = 1) => {
      armed = { table, marker, times };
    },
  };
}

/** Every row of every table, rows in a stable order, store-time timestamps blanked. */
export function snapshot(database: Database, skip: string[] = []): Record<string, string[]> {
  const tables = database.client
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  const out: Record<string, string[]> = {};
  for (const { name } of tables) {
    if (skip.includes(name)) continue;
    const rows = database.client.prepare(`SELECT * FROM "${name}"`).all();
    out[name] = rows
      .map((row) => JSON.stringify(row).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "<ts>"))
      .sort();
  }
  return out;
}

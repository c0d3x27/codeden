import { create } from "zustand";
import { persist } from "zustand/middleware";

/** How many used or dismissed suggestions a session keeps, and how many sessions are kept. */
const KEYS_PER_SESSION = 60;
const SESSIONS = 200;

interface FollowupsState {
  /**
   * The follow-up suggestions used or dismissed, by session id (`OpenFollowup.key`), so they
   * leave the chips (§7.5). Kept in the browser (localStorage), never on the server.
   */
  done: Record<string, string[]>;
  markDone: (sessionId: string, key: string) => void;
}

/** Follow-up suggestions already used or dismissed, per session. */
export const useFollowupsStore = create<FollowupsState>()(
  persist(
    (set) => ({
      done: {},
      markDone: (sessionId, key) =>
        set((s) => {
          const keys = s.done[sessionId] ?? [];
          if (keys.includes(key)) return s;
          const { [sessionId]: _old, ...rest } = s.done;
          // The session moves to the end, so the oldest are the first to go past the limit.
          const sessions = Object.entries(rest).slice(-(SESSIONS - 1));
          return {
            done: {
              ...Object.fromEntries(sessions),
              [sessionId]: [...keys, key].slice(-KEYS_PER_SESSION),
            },
          };
        }),
    }),
    { name: "codeden.followups" },
  ),
);

import { z } from "zod";

/** A local preview has its own checkout and process tree, independent of agent sessions. */
export const FactoryPreview = z.object({
  phase: z.enum(["idle", "syncing", "ready", "installing", "starting", "running", "failed"]),
  branch: z.string(),
  sha: z.string().nullable(),
  syncedAt: z.iso.datetime().nullable(),
  /** The user's original checkout may be dirty or on a different branch. */
  localNote: z.string().nullable(),
  /** The plan is discovered from the checked-out revision, never supplied by a client. */
  plan: z
    .object({
      id: z.string(),
      setup: z.array(z.string()),
      command: z.string(),
      cwd: z.string(),
      port: z.int().min(1).max(65535).nullable(),
    })
    .nullable(),
  /** Only local HTTP(S) addresses, with an explicit port. */
  url: z
    .string()
    .regex(/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}\/$/)
    .nullable(),
  error: z.string().nullable(),
  output: z.string().max(8192),
});
export type FactoryPreview = z.infer<typeof FactoryPreview>;

/** Preparing fetches the default branch. Only start can authorize executing a new launch plan. */
export const PreviewAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare") }),
  z.object({ action: z.literal("start"), planId: z.string().min(1) }),
  z.object({ action: z.literal("stop") }),
  z.object({ action: z.literal("refresh") }),
]);
export type PreviewAction = z.infer<typeof PreviewAction>;

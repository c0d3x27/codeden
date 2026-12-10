import type { AutonomyLevel, ImageMediaType, ReasoningEffort } from "@codeden/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * A file attached in the composer. Its bytes were uploaded when it was attached (streamed, never
 * held as base64); the message names the upload by `uploadId`.
 */
export type ComposerAttachment =
  | {
      id: string;
      type: "image";
      name: string;
      mediaType: ImageMediaType;
      uploadId: string;
      /** An object URL of the local file, for the thumbnail. */
      previewUrl: string;
    }
  | {
      id: string;
      type: "file";
      name: string;
      /** The browser's type for the file; absent when it doesn't know one. */
      mediaType?: string;
      uploadId: string;
    };

export interface Draft {
  text: string;
  attachments: ComposerAttachment[];
}

export interface TurnOptions {
  provider: string;
  model: string | null;
  effort: ReasoningEffort | null;
  autonomy: AutonomyLevel;
}

interface ComposerState {
  drafts: Record<string, Draft>;
  options: Record<string, TurnOptions>;
  /** Bumped when something outside the composer wants it focused. */
  focusToken: number;
  setText: (sessionId: string, text: string) => void;
  addAttachments: (sessionId: string, items: ComposerAttachment[]) => void;
  removeAttachment: (sessionId: string, id: string) => void;
  clear: (sessionId: string) => void;
  setOptions: (sessionId: string, options: Partial<TurnOptions>, fallback: TurnOptions) => void;
  focus: () => void;
}

const empty: Draft = { text: "", attachments: [] };

export function getDraft(state: { drafts: Record<string, Draft> }, sessionId: string): Draft {
  return state.drafts[sessionId] ?? empty;
}

const NEW_SESSION_PREFIX = "new:";

/** Composer draft key of a project's New session draft (the session doesn't exist yet). */
export const newSessionDraftKey = (projectId: string) => `${NEW_SESSION_PREFIX}${projectId}`;

/**
 * What survives a reload: the text of New session drafts, so a task written before leaving is
 * still there. Attachments (uploads the server drops after a day) and session drafts stay in
 * memory only.
 */
export function persistedDrafts(drafts: Record<string, Draft>): Record<string, Draft> {
  return Object.fromEntries(
    Object.entries(drafts)
      .filter(([key, d]) => key.startsWith(NEW_SESSION_PREFIX) && d.text.length > 0)
      .map(([key, d]) => [key, { text: d.text, attachments: [] }]),
  );
}

/** Let go of the local files behind image thumbnails that leave the composer. */
function releasePreviews(attachments: ComposerAttachment[]): void {
  for (const a of attachments) {
    if (a.type === "image" && a.previewUrl.startsWith("blob:")) URL.revokeObjectURL(a.previewUrl);
  }
}

/** Composer drafts and per-session turn options (provider, model, effort, autonomy). */
export const useComposerStore = create<ComposerState>()(
  persist(
    (set) => ({
      drafts: {},
      options: {},
      focusToken: 0,
      setText: (sessionId, text) =>
        set((s) => ({
          drafts: { ...s.drafts, [sessionId]: { ...getDraft(s, sessionId), text } },
        })),
      addAttachments: (sessionId, items) =>
        set((s) => {
          const d = getDraft(s, sessionId);
          return {
            drafts: {
              ...s.drafts,
              [sessionId]: { ...d, attachments: [...d.attachments, ...items] },
            },
          };
        }),
      removeAttachment: (sessionId, id) =>
        set((s) => {
          const d = getDraft(s, sessionId);
          releasePreviews(d.attachments.filter((a) => a.id === id));
          return {
            drafts: {
              ...s.drafts,
              [sessionId]: { ...d, attachments: d.attachments.filter((a) => a.id !== id) },
            },
          };
        }),
      clear: (sessionId) =>
        set((s) => {
          releasePreviews(getDraft(s, sessionId).attachments);
          return { drafts: { ...s.drafts, [sessionId]: empty } };
        }),
      setOptions: (sessionId, options, fallback) =>
        set((s) => ({
          options: {
            ...s.options,
            [sessionId]: { ...(s.options[sessionId] ?? fallback), ...options },
          },
        })),
      focus: () => set((s) => ({ focusToken: s.focusToken + 1 })),
    }),
    {
      name: "codeden.composer",
      partialize: (s) => ({ drafts: persistedDrafts(s.drafts) }),
    },
  ),
);

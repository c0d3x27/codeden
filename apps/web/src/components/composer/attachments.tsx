import {
  type Attachment,
  type AttachmentUpload,
  attachmentLimitBytes,
  ImageMediaType,
} from "@codeden/contracts";
import { FileText, X } from "lucide-react";
import type { ComposerAttachment } from "@/stores/composer";

let n = 0;
const nextId = () => `att-${Date.now().toString(36)}-${n++}`;

/**
 * Composer attachments as message input: each names the upload that holds its bytes. A file's
 * `path` is only its name; the server stores the bytes and gives the agent the stored file's
 * path.
 */
export function toInputAttachments(attachments: ComposerAttachment[]): Attachment[] {
  return attachments.map((a) =>
    a.type === "image"
      ? {
          type: "image",
          mediaType: a.mediaType,
          name: a.name,
          source: { type: "upload", uploadId: a.uploadId },
        }
      : {
          type: "file",
          path: a.name,
          name: a.name,
          ...(a.mediaType ? { mediaType: a.mediaType } : {}),
          source: { type: "upload", uploadId: a.uploadId },
        },
  );
}

/**
 * Upload dropped, pasted or picked files and turn them into composer attachments: images to show
 * and send, other files for the server to store for the agent. Each file streams from disk as
 * it is, so its size doesn't matter to the browser's memory. Files over `limitMb` (the
 * `attachments.maxFileMb` setting, which the server enforces too) are left out and named in
 * `tooLarge`; files the upload failed for are named in `failed` with the reason.
 */
export async function filesToAttachments(
  files: File[],
  limitMb: number,
  upload: (file: File) => Promise<AttachmentUpload>,
): Promise<{
  attachments: ComposerAttachment[];
  tooLarge: string[];
  failed: { name: string; message: string }[];
}> {
  const attachments: ComposerAttachment[] = [];
  const tooLarge: string[] = [];
  const failed: { name: string; message: string }[] = [];
  for (const file of files) {
    const name = file.name || "A pasted file";
    if (file.size > attachmentLimitBytes(limitMb)) {
      tooLarge.push(name);
      continue;
    }
    let uploaded: AttachmentUpload;
    try {
      uploaded = await upload(file);
    } catch (e) {
      failed.push({ name, message: (e as Error).message });
      continue;
    }
    const media = ImageMediaType.safeParse(file.type);
    if (media.success) {
      attachments.push({
        id: nextId(),
        type: "image",
        name: file.name || "pasted-image.png",
        mediaType: media.data,
        uploadId: uploaded.uploadId,
        previewUrl: URL.createObjectURL(file),
      });
    } else {
      attachments.push({
        id: nextId(),
        type: "file",
        name: file.name || "attachment",
        ...(file.type ? { mediaType: file.type } : {}),
        uploadId: uploaded.uploadId,
      });
    }
  }
  return { attachments, tooLarge, failed };
}

/** Thumbnails and file chips above the composer text. */
export function AttachmentStrip({
  items,
  onRemove,
}: {
  items: ComposerAttachment[];
  onRemove: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2 px-3 pt-3">
      {items.map((a) => (
        <div key={a.id} className="group relative animate-rise">
          {a.type === "image" ? (
            <img
              src={a.previewUrl}
              alt={a.name}
              className="size-14 rounded-lg border border-border object-cover"
            />
          ) : (
            <div className="flex h-14 max-w-44 items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate font-mono text-2xs">{a.name}</span>
            </div>
          )}
          <button
            type="button"
            aria-label={`Remove ${a.name}`}
            onClick={() => onRemove(a.id)}
            className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-popover text-muted-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 hover:text-foreground touch:opacity-100"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

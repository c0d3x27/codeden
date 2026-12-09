import { memo, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type { MarkdownOptions, MarkdownRenderer } from "./markdown-renderer";

export type { MarkdownOptions } from "./markdown-renderer";

type Renderer = typeof MarkdownRenderer;

let renderer: Renderer | null = null;
let loading: Promise<Renderer> | null = null;

/**
 * Load the markdown renderer (Streamdown, its parsers and Shiki). The app starts this right
 * after its first paint, so transcripts usually find it ready; a `Markdown` that renders first
 * shows its text plainly for that moment.
 */
export function preloadMarkdown(): Promise<Renderer> {
  loading ??= import("./markdown-renderer").then((m) => {
    renderer = m.MarkdownRenderer;
    return renderer;
  });
  return loading;
}

/**
 * Streaming-safe markdown with highlighted code blocks (§13). The renderer is about a megabyte
 * of parsers and highlighters, so it loads on demand (`preloadMarkdown`) rather than with the
 * app's entry. Until it's there the text shows as it was written, never as HTML: nothing in it
 * (an image, a link) can load or run before the renderer's guards are in place.
 */
export const Markdown = memo(function Markdown(props: {
  children: string;
  streaming?: boolean;
  className?: string;
  /** Keep it stable (a module constant), or the memo re-renders every time. */
  options?: MarkdownOptions;
}) {
  const [Loaded, setLoaded] = useState<Renderer | null>(() => renderer);
  useEffect(() => {
    if (Loaded) return;
    let live = true;
    void preloadMarkdown().then((r) => {
      if (live) setLoaded(() => r);
    });
    return () => {
      live = false;
    };
  }, [Loaded]);
  if (Loaded) return <Loaded {...props} />;
  return (
    <div className={cn("markdown whitespace-pre-wrap wrap-break-word", props.className)}>
      {props.children}
    </div>
  );
});

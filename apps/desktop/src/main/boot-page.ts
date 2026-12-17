/** The window's background in each theme, the same as the UI's (`apps/web/index.html`). */
export const BOOT_BACKGROUND = { dark: "#0f1115", light: "#f9fafb" } as const;

/** The CodeDen mark (`apps/web/src/components/shell/logo.tsx`). */
const MARK_PATH =
  "M15.04 5.78L10.7 5.78A1.04 1.04 0 0 0 9.8 6.3L4.5 15.48A1.04 1.04 0 0 0 4.5 16.52L9.8 25.7A1.04 1.04 0 0 0 10.7 26.22L15.04 26.22L15.04 21.54L13.1 21.54A0.52 0.52 0 0 1 12.65 21.28L9.75 16.26A0.52 0.52 0 0 1 9.75 15.74L12.65 10.72A0.52 0.52 0 0 1 13.1 10.46L15.04 10.46ZM16.96 5.78L21.3 5.78A1.04 1.04 0 0 1 22.2 6.3L27.5 15.48A1.04 1.04 0 0 1 27.5 16.52L22.2 25.7A1.04 1.04 0 0 1 21.3 26.22L16.96 26.22ZM19.32 12.22A0.42 0.42 0 0 1 20.1 12.01L22.25 15.74A0.52 0.52 0 0 1 22.25 16.26L20.1 19.99A0.42 0.42 0 0 1 19.32 19.78Z";

/**
 * The page the window shows from the moment it opens until the server's UI loads: the mark on
 * the UI's background, then "Starting CodeDen…" when it takes a moment. The UI's own loading
 * screen (`index.html`) looks the same, so the hand-over doesn't flash.
 */
export function bootPage(dark: boolean): string {
  const background = dark ? BOOT_BACKGROUND.dark : BOOT_BACKGROUND.light;
  const text = dark ? "#8b909a" : "#6b7280";
  const tile = dark ? "rgba(255,255,255,0.06)" : "rgba(15,17,21,0.06)";
  return `<!doctype html><html><head><meta charset="utf-8"><title>CodeDen</title><style>
html,body{margin:0;height:100%;background:${background};color-scheme:${dark ? "dark" : "light"}}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:${text};cursor:default;user-select:none}
svg{width:44px;height:44px;animation:pulse 1.6s ease-in-out infinite}
p{margin:0;opacity:0;animation:show .3s ease-out .4s forwards}
@keyframes pulse{50%{opacity:.55}}@keyframes show{to{opacity:1}}
@media (prefers-reduced-motion:reduce){svg{animation:none}}
</style></head><body role="status" aria-label="Starting CodeDen">
<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="${tile}"/>
<path fill="#f59e0b" fill-rule="evenodd" d="${MARK_PATH}"/></svg>
<p>Starting CodeDen…</p></body></html>`;
}

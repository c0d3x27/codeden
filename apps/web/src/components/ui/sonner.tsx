import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type CSSProperties, useEffect } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { resolveTheme, useThemeStore } from "@/stores/theme";

const Toaster = ({ ...props }: ToasterProps) => {
  const preference = useThemeStore((s) => s.preference);

  // Esc with focus in the notifications collapses them. Sonner doesn't mark the key handled, so do
  // it here (the document runs before the window), or the composer would also stop a running turn.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if ((e.target as Element | null)?.closest?.("[data-sonner-toaster]")) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <Sonner
      theme={resolveTheme(preference)}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4 text-status-done" />,
        info: <InfoIcon className="size-4 text-status-running" />,
        warning: <TriangleAlertIcon className="size-4 text-status-waiting" />,
        error: <OctagonXIcon className="size-4 text-status-failed" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };

import { create } from "zustand";
import { persist } from "zustand/middleware";

export type RightTab = "diff" | "files" | "browser" | "terminal" | "github" | "details" | "thread";

export const SIDEBAR = { min: 220, max: 420, default: 284, rail: 56 } as const;
export const RIGHT = { min: 340, max: 900, default: 460 } as const;
export const DRAWER = { min: 140, max: 600, default: 260 } as const;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** How many sessions `browserShownFor` remembers. */
const BROWSER_SHOWN_MAX = 200;

interface LayoutState {
  /** Density stays local to this browser. Focus is temporary and keeps panel sizes intact. */
  density: "comfortable" | "compact";
  setDensity: (density: LayoutState["density"]) => void;
  focusMode: boolean;
  toggleFocus: () => void;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  rightOpen: boolean;
  /**
   * The right panel as an overlay sheet (phones and tablets). Not persisted, so a phone
   * never opens on a sheet covering the transcript.
   */
  rightSheetOpen: boolean;
  rightWidth: number;
  rightTab: RightTab;
  /**
   * Subagent thread shown in the right panel's Thread tab; `focusItemId` (a search hit) opens
   * it at that item instead of the end.
   */
  childThread: { sessionId: string; threadId: string; focusItemId?: string } | null;
  drawerOpen: boolean;
  drawerHeight: number;
  expandedProjects: Record<string, boolean>;
  /** The System usage strip at the foot of the right panel. */
  systemUsageVisible: boolean;
  /**
   * Set when the right panel opens from closed, so it slides in (and not when the page loads
   * with it open). The panel clears it once it has mounted. Not persisted.
   */
  rightSlideIn: boolean;
  /**
   * Sessions whose browser panel already opened by itself when an agent first used the browser
   * (newest last), so it never pops up again after the user closes it.
   */
  browserShownFor: string[];
  /** Open the right panel on the Browser tab, once per session. Returns whether it did. */
  showBrowserOnce: (sessionId: string) => boolean;
  setSystemUsageVisible: (visible: boolean) => void;
  setSidebarWidth: (w: number) => void;
  toggleSidebar: () => void;
  setRightWidth: (w: number) => void;
  toggleRight: (open?: boolean) => void;
  openRightTab: (tab: RightTab) => void;
  openChildThread: (sessionId: string, threadId: string, focusItemId?: string) => void;
  setDrawerHeight: (h: number) => void;
  toggleDrawer: (open?: boolean) => void;
  toggleProject: (id: string, open?: boolean) => void;
}

/** Shell layout: panel sizes, open state and tabs. Persisted per browser. */
export const useLayoutStore = create<LayoutState>()(
  persist(
    (set, get) => ({
      density: "comfortable",
      setDensity: (density) => set({ density }),
      focusMode: false,
      toggleFocus: () => set((s) => ({ focusMode: !s.focusMode })),
      sidebarWidth: SIDEBAR.default,
      sidebarCollapsed: false,
      rightOpen: true,
      rightSheetOpen: false,
      rightWidth: RIGHT.default,
      rightTab: "diff",
      childThread: null,
      drawerOpen: false,
      drawerHeight: DRAWER.default,
      expandedProjects: { "p-storefront": true, "p-billing": true },
      systemUsageVisible: true,
      rightSlideIn: false,
      browserShownFor: [],
      setSystemUsageVisible: (visible) => set({ systemUsageVisible: visible }),
      setSidebarWidth: (w) => set({ sidebarWidth: clamp(w, SIDEBAR.min, SIDEBAR.max) }),
      toggleSidebar: () =>
        set((s) => ({ focusMode: false, sidebarCollapsed: !s.sidebarCollapsed })),
      setRightWidth: (w) => set({ rightWidth: clamp(w, RIGHT.min, RIGHT.max) }),
      toggleRight: (open) =>
        set((s) => {
          const next = open ?? (s.focusMode || !s.rightOpen);
          return {
            focusMode: false,
            rightOpen: next,
            rightSheetOpen: next,
            rightSlideIn: next && !s.rightOpen,
          };
        }),
      openRightTab: (tab) =>
        set((s) => ({
          focusMode: false,
          rightTab: tab,
          rightOpen: true,
          rightSheetOpen: true,
          rightSlideIn: !s.rightOpen,
        })),
      openChildThread: (sessionId, threadId, focusItemId) =>
        set((s) => ({
          childThread: { sessionId, threadId, ...(focusItemId ? { focusItemId } : {}) },
          focusMode: false,
          rightTab: "thread",
          rightOpen: true,
          rightSheetOpen: true,
          rightSlideIn: !s.rightOpen,
        })),
      showBrowserOnce: (sessionId) => {
        if (get().browserShownFor.includes(sessionId)) return false;
        get().openRightTab("browser");
        set((s) => ({
          browserShownFor: [...s.browserShownFor, sessionId].slice(-BROWSER_SHOWN_MAX),
        }));
        return true;
      },
      setDrawerHeight: (h) => set({ drawerHeight: clamp(h, DRAWER.min, DRAWER.max) }),
      toggleDrawer: (open) =>
        set((s) => ({ focusMode: false, drawerOpen: open ?? (s.focusMode || !s.drawerOpen) })),
      toggleProject: (id, open) =>
        set((s) => ({
          expandedProjects: { ...s.expandedProjects, [id]: open ?? !s.expandedProjects[id] },
        })),
    }),
    {
      name: "codeden.layout",
      partialize: ({
        focusMode: _f,
        childThread: _c,
        rightSheetOpen: _s,
        rightSlideIn: _r,
        ...rest
      }) => rest,
    },
  ),
);

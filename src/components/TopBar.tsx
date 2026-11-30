import type { ReactNode } from "react";
import { Menu, Mic, Watch } from "lucide-react";
import type { AppTab } from "../types";
import { PWAInstallButton } from "./PWAInstallButton";

interface TopBarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  onStartQuickVoice: () => void;
  onOpenWatchMode: () => void;
  onToggleMobileMenu: () => void;
  cloudSyncControl?: ReactNode;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string }> = [
  { id: "assistant", label: "Assistant" },
  { id: "live", label: "Live Voice" },
  { id: "translate", label: "Translate" },
  { id: "read", label: "Read" },
  { id: "notes", label: "Study Notes" },
  { id: "family", label: "Family" },
];

export function TopBar({
  activeTab,
  onSelectTab,
  onStartQuickVoice,
  onOpenWatchMode,
  onToggleMobileMenu,
  cloudSyncControl,
}: TopBarProps) {
  return (
    <header className="no-print sticky top-0 z-30 pt-safe select-none bg-white/95 backdrop-blur-md border-b border-slate-200 px-3 sm:px-5 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 lg:gap-6 min-h-14 md:min-h-16">
      {/* Zone 1: Menu toggle (mobile/tablet) + Brand wordmark */}
      <div className="flex items-center gap-2 sm:gap-3 shrink-0 min-w-0">
        <button
          type="button"
          onClick={onToggleMobileMenu}
          aria-label="Open family profiles and quick settings"
          className="lg:hidden inline-flex items-center justify-center h-11 w-11 -ml-1 rounded-xl text-slate-700 hover:text-slate-950 hover:bg-slate-100 active:scale-95 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          <Menu className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={() => onSelectTab("assistant")}
          className="font-display text-lg md:text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 rounded"
        >
          Jogi Jarvis
        </button>
      </div>

      {/* Zone 2: Clean single-line Desktop & Tablet navigation links */}
      <nav
        aria-label="Primary navigation"
        className="hidden md:flex items-center md:gap-3.5 lg:gap-5 xl:gap-6 text-xs lg:text-sm font-medium min-w-0"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? "page" : undefined}
              className={`relative py-5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                isActive
                  ? "text-slate-950 font-semibold"
                  : "text-slate-600 hover:text-slate-950"
              }`}
            >
              {item.label}
              {isActive && (
                <span className="absolute left-0 right-0 bottom-0 h-0.5 bg-blue-700 rounded-full" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Secondary utilities (tablet/desktop), direct Mobile Install App button & primary Talk Now action */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {/* Cloud Sync, Watch, and Install App are shown in TopBar on md+ */}
        <div className="hidden md:flex items-center gap-1.5 lg:gap-2">
          {cloudSyncControl}
          <button
            type="button"
            onClick={onOpenWatchMode}
            title="Open Android Watch (Wear OS) live voice mode"
            className="inline-flex items-center justify-center gap-1.5 px-2.5 xl:px-3 py-2 text-xs lg:text-sm font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px] min-w-[40px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <Watch className="h-4 w-4 text-blue-700 shrink-0" />
            <span className="hidden xl:inline">Watch</span>
          </button>
          <PWAInstallButton />
        </div>

        {/* Direct Mobile Install App button (automatically hides once installed as a standalone phone app) */}
        <div className="md:hidden flex items-center">
          <PWAInstallButton variant="mobile" />
        </div>

        {/* Compact mobile-only Watch button on sm (480–767px) when width permits */}
        <button
          type="button"
          onClick={onOpenWatchMode}
          aria-label="Open Watch mode"
          title="Open Android Watch (Wear OS) live voice mode"
          className="hidden sm:inline-flex md:hidden items-center justify-center h-10 w-10 text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors shrink-0"
        >
          <Watch className="h-4 w-4 text-blue-700" />
        </button>

        <button
          type="button"
          onClick={onStartQuickVoice}
          className="inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-[0.98] rounded-xl md:rounded-lg transition-all whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          <Mic className="h-4 w-4 shrink-0" />
          <span>Talk Now</span>
        </button>
      </div>
    </header>
  );
}

import {
  BookOpen,
  FileText,
  Languages,
  MessageSquare,
  Mic,
  Users,
} from "lucide-react";
import type { AppTab } from "../types";

interface MobileBottomNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
}

const MOBILE_TABS: Array<{
  id: AppTab;
  label: string;
  Icon: typeof MessageSquare;
}> = [
  { id: "assistant", label: "Assistant", Icon: MessageSquare },
  { id: "live", label: "Voice", Icon: Mic },
  { id: "translate", label: "Translate", Icon: Languages },
  { id: "read", label: "Read", Icon: BookOpen },
  { id: "notes", label: "Notes", Icon: FileText },
  { id: "family", label: "Family", Icon: Users },
];

export function MobileBottomNav({
  activeTab,
  onSelectTab,
}: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Mobile navigation"
      className="no-print md:hidden fixed bottom-0 inset-x-0 z-30 select-none bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe shadow-[0_-4px_16px_-6px_rgba(15,23,42,0.08)]"
    >
      <div className="grid grid-cols-6 h-14">
        {MOBILE_TABS.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={isActive ? "page" : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] px-1 transition-colors active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-600 ${
                isActive
                  ? "text-blue-700"
                  : "text-slate-500 hover:text-slate-900"
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-2.5 right-2.5 h-0.5 rounded-full bg-blue-700"
                />
              )}
              <Icon
                className={`h-[19px] w-[19px] shrink-0 ${
                  isActive ? "stroke-[2.25]" : "stroke-[1.9]"
                }`}
              />
              <span
                className={`text-[10px] leading-none tracking-tight truncate max-w-full ${
                  isActive ? "font-bold" : "font-medium"
                }`}
              >
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

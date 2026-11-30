import { useState } from "react";
import { Check, Copy, Download, MonitorSmartphone, X } from "lucide-react";
import { usePWAInstall } from "../hooks/usePWAInstall";

interface PWAInstallButtonProps {
  variant?: "compact" | "mobile" | "full";
}

export function PWAInstallButton({
  variant = "compact",
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isInIframe, install } =
    usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Automatically hide once running in installed standalone mode
  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        title={
          isInstallable
            ? "Install Jogi Jarvis App directly on your phone or desktop"
            : "Install Jogi Jarvis as a full-screen mobile or desktop app"
        }
        className={
          variant === "full"
            ? "w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg shadow-xs transition-colors whitespace-nowrap min-h-[40px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            : variant === "mobile"
              ? `inline-flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  isInstallable
                    ? "text-blue-800 bg-blue-50 hover:bg-blue-100 border-blue-300"
                    : "text-slate-800 bg-white hover:bg-slate-50 border-slate-200"
                }`
              : `inline-flex items-center justify-center gap-1.5 px-2.5 lg:px-3 py-2 text-xs lg:text-sm font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 min-h-[40px] min-w-[40px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  isInstallable
                    ? "text-blue-800 bg-blue-50 hover:bg-blue-100 border-blue-300"
                    : "text-slate-800 bg-white hover:bg-slate-50 border-slate-200"
                }`
        }
      >
        <Download
          className={`h-4 w-4 shrink-0 ${
            variant === "full" ? "text-white" : "text-blue-700"
          }`}
        />
        <span
          className={
            variant === "full" || variant === "mobile"
              ? ""
              : "hidden lg:inline"
          }
        >
          {variant === "full"
            ? "Install Jogi Jarvis App"
            : variant === "mobile"
              ? "Install"
              : "Install App"}
        </span>
      </button>

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center shrink-0">
                  <MonitorSmartphone className="h-5 w-5 text-blue-700" />
                </div>
                <div>
                  <h3
                    id="pwa-install-guide-title"
                    className="text-base font-bold text-slate-900"
                  >
                    {isIOS
                      ? "Install Jogi Jarvis on iPhone / iPad"
                      : "Install & Create Chrome Shortcut"}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Launch Jogi Jarvis directly like a native desktop or mobile
                    app
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="space-y-2.5 text-sm text-slate-700 list-decimal pl-5">
                <li>
                  Open this app URL directly in{" "}
                  <strong className="text-slate-900">Safari</strong> on your
                  iPhone or iPad.
                </li>
                <li>
                  Tap the <strong className="text-slate-900">Share</strong>{" "}
                  button at the bottom of Safari, then tap{" "}
                  <strong className="text-slate-900">Add to Home Screen</strong>
                  .
                </li>
                <li>
                  Tap <strong className="text-slate-900">Add</strong>, then open{" "}
                  <strong className="text-slate-900">Jogi Jarvis</strong> from
                  your home screen — it launches full-screen like a real mobile
                  app (no browser bar).
                </li>
              </ol>
            ) : (
              <div className="space-y-3 text-sm text-slate-700">
                {isInIframe && (
                  <div className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-xs text-blue-900 leading-relaxed">
                    To save as a full-screen mobile app (without the browser
                    address bar), copy the direct app URL below and open it in{" "}
                    <strong>Google Chrome</strong> on your phone.
                  </div>
                )}
                <ol className="space-y-2.5 list-decimal pl-5">
                  <li>
                    <strong className="text-slate-900">On Android Chrome:</strong>{" "}
                    Tap Chrome&apos;s{" "}
                    <strong className="text-slate-900">⋮ Menu</strong> →{" "}
                    <strong className="text-slate-900">Add to Home screen</strong>{" "}
                    → choose <strong className="text-slate-900">Install</strong>{" "}
                    (not &ldquo;Create shortcut&rdquo;) so it opens as a true
                    full-screen mobile app without the browser bar.
                  </li>
                  <li>
                    <strong className="text-slate-900">On Desktop Chrome:</strong>{" "}
                    Click the <strong className="text-slate-900">Install</strong>{" "}
                    icon in the right side of the address bar, or{" "}
                    <strong className="text-slate-900">⋮ Menu</strong> →{" "}
                    <strong className="text-slate-900">
                      Cast, save, and share
                    </strong>{" "}
                    →{" "}
                    <strong className="text-slate-900">
                      Install page as app…
                    </strong>
                    .
                  </li>
                  <li>
                    Once saved, launch{" "}
                    <strong className="text-slate-900">Jogi Jarvis</strong> from
                    your phone&apos;s home screen icon for native full-screen
                    mobile mode.
                  </li>
                </ol>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              {!isIOS && (
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors whitespace-nowrap"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                      <span>URL Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy App URL</span>
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 transition-colors whitespace-nowrap"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Floating one-tap install banner that appears automatically whenever the browser
 * supports direct native PWA installation (beforeinstallprompt) and hides once installed or dismissed.
 */
export function PWAInstallBanner() {
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem("jogi_pwa_banner_dismissed") === "1";
    } catch {
      return false;
    }
  });

  if (isInstalled || !isInstallable || dismissed) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem("jogi_pwa_banner_dismissed", "1");
    } catch {
      // ignore
    }
  };

  return (
    <div className="no-print fixed bottom-[4.5rem] md:bottom-4 inset-x-3 sm:inset-x-auto sm:right-4 z-40 sm:max-w-sm rounded-2xl bg-white border border-blue-200 shadow-lg p-3.5 sm:p-4 flex items-center gap-3">
      <img
        src="/pwa-192x192.png"
        alt="Jogi Jarvis App Icon"
        className="h-11 w-11 rounded-xl border border-slate-200 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-slate-900 truncate">
          Install Jogi Jarvis
        </p>
        <p className="text-xs text-slate-600 leading-snug">
          Add to your home screen or desktop for instant full-screen access.
        </p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => void install()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 transition-colors whitespace-nowrap"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Install</span>
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss install banner"
          className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

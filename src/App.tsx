import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Clock,
  RefreshCw,
  Settings,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import type {
  ActiveAlarm,
  AppTab,
  ChatMessage,
  FamilyProfile,
  StudyNote,
} from "./types";
import { auth, googleProvider } from "./firebase";
import {
  deleteCloudAlarm,
  deleteCloudNote,
  deleteCloudProfile,
  ensureUserAccount,
  saveCloudAlarm,
  saveCloudChatThread,
  saveCloudNote,
  saveCloudProfile,
  subscribeToFamilyCloud,
  syncLocalWorkspaceToCloud,
} from "./services/cloudSync";
import {
  loadChats,
  loadNotes,
  loadProfiles,
  saveChats,
  saveNotes,
  saveProfiles,
} from "./utils/storage";
import {
  applyStudyActivityToProfile,
  STUDY_POINTS,
} from "./utils/studyPoints";
import { TopBar } from "./components/TopBar";
import { MobileBottomNav } from "./components/MobileBottomNav";
import {
  ProfileSidebar,
  type RecentPointsAward,
} from "./components/ProfileSidebar";
import { AssistantView } from "./components/AssistantView";
import { LiveVoiceView } from "./components/LiveVoiceView";
import { StudyNotesView } from "./components/StudyNotesView";
import { FamilyView } from "./components/FamilyView";
import { OfflineIndicator } from "./components/OfflineIndicator";
import { WatchModeView } from "./components/WatchModeView";
import { AlarmTray } from "./components/AlarmTray";
import { ReadAloudView } from "./components/ReadAloudView";
import { TranslateView } from "./components/TranslateView";
import { CloudSyncButton } from "./components/CloudSyncButton";
import { PWAInstallBanner } from "./components/PWAInstallButton";
import type { AppCommand } from "./utils/mobileActions";

const ALARMS_STORAGE_KEY = "jogi_jarvis_alarms_v1";

function loadStoredAlarms(): ActiveAlarm[] {
  try {
    const raw = localStorage.getItem(ALARMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (a) => a && typeof a.id === "string" && typeof a.triggerAt === "number"
    );
  } catch {
    return [];
  }
}

function getInitialTabFromUrl(): AppTab {
  if (typeof window === "undefined") return "assistant";
  const tab = new URLSearchParams(window.location.search).get("tab");
  if (
    tab === "live" ||
    tab === "read" ||
    tab === "notes" ||
    tab === "family" ||
    tab === "assistant"
  ) {
    return tab;
  }
  return "assistant";
}

function getInitialWatchMode(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get("mode") === "watch") return true;
  // Auto-enable Wear OS Watch Mode on smartwatch viewports
  return window.innerWidth <= 320 && window.innerHeight <= 360;
}

type GlobalErrorKind = "quota" | "auth" | "generic";

interface ClassifiedGlobalError {
  kind: GlobalErrorKind;
  title: string;
  message: string;
  suggestion: string;
  detail?: string;
  source?: "render" | "api" | "auth" | "runtime";
}

function extractRawErrorMessage(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message || error.name || "";
  if (typeof error === "object") {
    const obj = error as {
      message?: unknown;
      error?: unknown;
      code?: unknown;
      status?: unknown;
    };
    if (typeof obj.message === "string" && obj.message) return obj.message;
    if (typeof obj.error === "string" && obj.error) return obj.error;
    if (typeof obj.code === "string" && obj.code) return obj.code;
  }
  return String(error);
}

function classifyGlobalError(
  error: unknown,
  statusCode?: number,
  source: ClassifiedGlobalError["source"] = "runtime"
): ClassifiedGlobalError {
  let raw = extractRawErrorMessage(error).trim();

  // Unwrap JSON-encoded FirestoreErrorInfo payloads if present
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string };
      if (parsed.error) {
        raw = parsed.error;
      }
    } catch {
      // Keep raw string
    }
  }

  const lower = raw.toLowerCase();

  const isQuotaError =
    statusCode === 429 ||
    /\b429\b/.test(raw) ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota exceeded") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("too many requests") ||
    lower.includes("rate limit") ||
    lower.includes("rate-limit") ||
    lower.includes("daily free quota") ||
    /\(1011\)/.test(raw);

  if (isQuotaError) {
    return {
      kind: "quota",
      title: "Usage Limit Reached (429)",
      message:
        "Too many requests were sent or the current service quota has been reached temporarily.",
      suggestion:
        "Please wait a few minutes before trying again, or check your Settings & Secrets configuration to continue smoothly.",
      detail: raw || undefined,
      source,
    };
  }

  const isAuthError =
    statusCode === 401 ||
    statusCode === 403 ||
    /\b401\b|\b403\b/.test(raw) ||
    lower.includes("api_key_invalid") ||
    lower.includes("invalid api key") ||
    lower.includes("api key not valid") ||
    lower.includes("permission_denied") ||
    lower.includes("permission denied") ||
    lower.includes("unauthenticated") ||
    lower.includes("unauthorized") ||
    lower.includes("authentication") ||
    lower.includes("auth/") ||
    lower.includes("expired token") ||
    lower.includes("verify your google email") ||
    lower.includes("missing or insufficient permissions");

  if (isAuthError) {
    return {
      kind: "auth",
      title: "Authentication or Permission Error",
      message:
        "We could not verify access to the AI or cloud sync service for this request.",
      suggestion:
        "Please check your account sign-in or Settings & Secrets configuration, then try again.",
      detail: raw || undefined,
      source,
    };
  }

  return {
    kind: "generic",
    title: "Jogi Jarvis hit a temporary snag",
    message:
      raw ||
      "Something unexpected happened while displaying this screen.",
    suggestion:
      "You can try recovering below, check your Settings, or wait a few minutes and reload.",
    detail: raw || undefined,
    source,
  };
}

interface GlobalErrorBoundaryProps {
  children: ReactNode;
}

interface GlobalErrorBoundaryState {
  caughtError: ClassifiedGlobalError | null;
}

class GlobalErrorBoundary extends Component<
  GlobalErrorBoundaryProps,
  GlobalErrorBoundaryState
> {
  state: GlobalErrorBoundaryState = {
    caughtError: null,
  };

  static getDerivedStateFromError(error: Error): GlobalErrorBoundaryState {
    return {
      caughtError: classifyGlobalError(error, undefined, "render"),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[GlobalErrorBoundary] Caught render error:", error, info);
  }

  handleTryAgain = () => {
    this.setState({ caughtError: null });
  };

  handleReload = () => {
    this.setState({ caughtError: null });
    window.location.reload();
  };

  render() {
    const { caughtError } = this.state;
    if (!caughtError) {
      return this.props.children;
    }

    const isQuota = caughtError.kind === "quota";
    const isAuth = caughtError.kind === "auth";

    const accentWrap = isQuota
      ? "bg-amber-50 border-amber-200 text-amber-700"
      : isAuth
        ? "bg-rose-50 border-rose-200 text-rose-700"
        : "bg-blue-50 border-blue-200 text-blue-700";

    const guidanceWrap = isQuota
      ? "bg-amber-50/70 border-amber-200/80 text-amber-950"
      : isAuth
        ? "bg-rose-50/70 border-rose-200/80 text-rose-950"
        : "bg-slate-50 border-slate-200 text-slate-800";

    return (
      <div
        role="alert"
        className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 sm:p-6"
      >
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5">
          <div className="flex items-start gap-4">
            <div
              className={`h-11 w-11 rounded-xl border flex items-center justify-center shrink-0 ${accentWrap}`}
            >
              {isQuota ? (
                <Clock className="h-5 w-5" />
              ) : isAuth ? (
                <ShieldAlert className="h-5 w-5" />
              ) : (
                <AlertTriangle className="h-5 w-5" />
              )}
            </div>
            <div className="space-y-1 min-w-0">
              <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900">
                {caughtError.title}
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                {caughtError.message}
              </p>
            </div>
          </div>

          <div
            className={`rounded-xl border px-4 py-3 text-sm leading-relaxed ${guidanceWrap}`}
          >
            {caughtError.suggestion}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleTryAgain}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Try Again</span>
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold transition-colors"
            >
              <span>Reload App</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}

function AppContent() {
  const [profiles, setProfiles] = useState<FamilyProfile[]>(() =>
    loadProfiles()
  );
  const [activeProfileId, setActiveProfileId] = useState<string>(() => {
    const initial = loadProfiles();
    return initial[0]?.id || "jogi-parent";
  });
  const [activeTab, setActiveTab] = useState<AppTab>(() =>
    getInitialTabFromUrl()
  );
  const [watchMode, setWatchMode] = useState<boolean>(() =>
    getInitialWatchMode()
  );
  const [activeSubject, setActiveSubject] = useState<string>("All Subjects");
  const [autoNoteEnabled, setAutoNoteEnabled] = useState<boolean>(true);
  const [chatsByProfile, setChatsByProfile] = useState<
    Record<string, ChatMessage[]>
  >(() => loadChats());
  const [notes, setNotes] = useState<StudyNote[]>(() => loadNotes());
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(
    () => loadNotes()[0]?.id || null
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [voiceStartSignal, setVoiceStartSignal] = useState(0);
  const [readDraftText, setReadDraftText] = useState("");
  const [readDraftLanguage, setReadDraftLanguage] = useState<
    string | undefined
  >(undefined);
  const [readAutoStartSignal, setReadAutoStartSignal] = useState(0);
  const [alarms, setAlarms] = useState<ActiveAlarm[]>(() => loadStoredAlarms());

  // Firebase Auth & Cloud Sync state
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<
    "idle" | "syncing" | "synced" | "error"
  >("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<ClassifiedGlobalError | null>(
    null
  );
  const [recentPointsAward, setRecentPointsAward] =
    useState<RecentPointsAward | null>(null);

  const cloudUidRef = useRef<string | null>(null);
  const chatSyncTimersRef = useRef<Record<string, number>>({});
  const recentAwardTimerRef = useRef<number | null>(null);
  const awardedAssistantMsgIdsRef = useRef<Set<string> | null>(null);
  const awardedQuizKeysRef = useRef<Set<string>>(new Set());

  if (awardedAssistantMsgIdsRef.current === null) {
    const initialIds = new Set<string>();
    for (const msgs of Object.values(chatsByProfile)) {
      for (const m of msgs) {
        if (m.role === "assistant" && m.id) {
          initialIds.add(m.id);
        }
      }
    }
    awardedAssistantMsgIdsRef.current = initialIds;
  }
  const latestLocalStateRef = useRef({
    profiles,
    notes,
    chatsByProfile,
    alarms,
  });

  useEffect(() => {
    latestLocalStateRef.current = {
      profiles,
      notes,
      chatsByProfile,
      alarms,
    };
  }, [profiles, notes, chatsByProfile, alarms]);

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCloudUser(user);
      cloudUidRef.current = user && user.emailVerified ? user.uid : null;
      setAuthReady(true);
      if (!user) {
        setSyncStatus("idle");
        setSyncError(null);
      }
    });
    return () => unsubscribe();
  }, []);

  // Surface Firebase auth/quota sync errors into the friendly global notice
  useEffect(() => {
    if (!syncError) return;
    const classified = classifyGlobalError(syncError, undefined, "auth");
    if (classified.kind === "quota" || classified.kind === "auth") {
      setGlobalError(classified);
    }
  }, [syncError]);

  // Global async & API catch for 429 (quota exceeded) and 401/403 (authentication) errors
  useEffect(() => {
    if (typeof window === "undefined") return;

    const reportIfQuotaOrAuth = (
      err: unknown,
      statusCode?: number,
      source: ClassifiedGlobalError["source"] = "runtime"
    ): boolean => {
      const classified = classifyGlobalError(err, statusCode, source);
      if (classified.kind === "quota" || classified.kind === "auth") {
        setGlobalError(classified);
        return true;
      }
      return false;
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (reportIfQuotaOrAuth(event.reason, undefined, "runtime")) {
        event.preventDefault();
      }
    };

    const handleWindowError = (event: ErrorEvent) => {
      reportIfQuotaOrAuth(event.error || event.message, undefined, "runtime");
    };

    const handleCustomApiError = (event: Event) => {
      const customEv = event as CustomEvent<{
        error?: unknown;
        statusCode?: number;
      }>;
      if (customEv.detail) {
        reportIfQuotaOrAuth(
          customEv.detail.error,
          customEv.detail.statusCode,
          "api"
        );
      }
    };

    window.addEventListener("unhandledrejection", handleUnhandledRejection);
    window.addEventListener("error", handleWindowError);
    window.addEventListener("jogi-jarvis:api-error", handleCustomApiError);

    return () => {
      window.removeEventListener("unhandledrejection", handleUnhandledRejection);
      window.removeEventListener("error", handleWindowError);
      window.removeEventListener("jogi-jarvis:api-error", handleCustomApiError);
    };
  }, []);

  // Connect real-time Firestore cloud sync once authenticated and verified
  useEffect(() => {
    if (!authReady || !cloudUser) return;
    if (!cloudUser.emailVerified) {
      setSyncStatus("error");
      setSyncError("Please verify your Google email address to enable cloud sync.");
      return;
    }

    let cancelled = false;
    let unsubscribeCloud: (() => void) | null = null;

    const connectCloud = async () => {
      setSyncStatus("syncing");
      setSyncError(null);
      try {
        await ensureUserAccount(cloudUser);
        if (cancelled) return;

        // Automatically migrate existing local Study Notes, profiles, chats, and alarms if cloud is empty
        await syncLocalWorkspaceToCloud(
          cloudUser.uid,
          latestLocalStateRef.current,
          true
        );
        if (cancelled) return;

        unsubscribeCloud = subscribeToFamilyCloud(cloudUser.uid, {
          onProfiles: (cloudProfiles) => {
            setProfiles(cloudProfiles);
            setActiveProfileId((prev) =>
              cloudProfiles.some((p) => p.id === prev)
                ? prev
                : cloudProfiles[0]?.id || prev
            );
          },
          onNotes: (cloudNotes) => {
            setNotes(cloudNotes);
            setSelectedNoteId((prev) =>
              prev && cloudNotes.some((n) => n.id === prev)
                ? prev
                : cloudNotes[0]?.id || null
            );
          },
          onChats: (cloudChats) => {
            if (awardedAssistantMsgIdsRef.current) {
              for (const msgs of Object.values(cloudChats)) {
                for (const m of msgs) {
                  if (m.role === "assistant" && m.id) {
                    awardedAssistantMsgIdsRef.current.add(m.id);
                  }
                }
              }
            }
            setChatsByProfile((prev) => ({ ...prev, ...cloudChats }));
          },
          onAlarms: (cloudAlarms) => {
            setAlarms(cloudAlarms);
          },
          onSyncError: (message) => {
            setSyncStatus("error");
            setSyncError(message);
          },
        });
        setSyncStatus("synced");
      } catch (err) {
        if (!cancelled) {
          setSyncStatus("error");
          setSyncError(
            err instanceof Error ? err.message : "Could not connect to Cloud Sync."
          );
        }
      }
    };

    void connectCloud();

    return () => {
      cancelled = true;
      if (unsubscribeCloud) unsubscribeCloud();
      for (const timerId of Object.values(chatSyncTimersRef.current)) {
        window.clearTimeout(timerId);
      }
      chatSyncTimersRef.current = {};
    };
  }, [authReady, cloudUser]);

  const handleSignInCloud = useCallback(async () => {
    setSyncError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setSyncStatus("error");
      setSyncError(
        err instanceof Error ? err.message : "Google Sign-In was cancelled."
      );
    }
  }, []);

  const handleSignOutCloud = useCallback(async () => {
    await signOut(auth);
  }, []);

  const handleBackupNow = useCallback(async () => {
    const uid = cloudUidRef.current;
    if (!uid) return;
    setSyncStatus("syncing");
    setSyncError(null);
    try {
      await syncLocalWorkspaceToCloud(uid, latestLocalStateRef.current, false);
      setSyncStatus("synced");
    } catch (err) {
      setSyncStatus("error");
      setSyncError(
        err instanceof Error ? err.message : "Manual cloud backup failed."
      );
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(ALARMS_STORAGE_KEY, JSON.stringify(alarms));
    } catch {
      // ignore storage quota errors
    }
  }, [alarms]);

  const handleAddAlarm = useCallback(
    (alarm: Omit<ActiveAlarm, "id" | "ringing">) => {
      const created: ActiveAlarm = {
        ...alarm,
        id: `alarm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        ringing: false,
      };
      setAlarms((prev) => [...prev, created]);
      const uid = cloudUidRef.current;
      if (uid) {
        void saveCloudAlarm(uid, created).catch((err) => {
          setSyncStatus("error");
          setSyncError(err instanceof Error ? err.message : "Alarm sync error.");
        });
      }
    },
    []
  );

  const handleDismissAlarm = useCallback((id: string) => {
    setAlarms((prev) => prev.filter((a) => a.id !== id));
    const uid = cloudUidRef.current;
    if (uid) {
      void deleteCloudAlarm(uid, id).catch(() => {});
    }
  }, []);

  const handleSnoozeAlarm = useCallback((id: string, minutes: number) => {
    let updatedAlarm: ActiveAlarm | null = null;
    setAlarms((prev) =>
      prev.map((a) => {
        if (a.id !== id) return a;
        updatedAlarm = {
          ...a,
          triggerAt: Date.now() + minutes * 60 * 1000,
          ringing: false,
        };
        return updatedAlarm;
      })
    );
    const uid = cloudUidRef.current;
    if (uid && updatedAlarm) {
      void saveCloudAlarm(uid, updatedAlarm).catch(() => {});
    }
  }, []);

  const handleMarkAlarmRinging = useCallback((id: string) => {
    let updatedAlarm: ActiveAlarm | null = null;
    setAlarms((prev) =>
      prev.map((a) => {
        if (a.id !== id) return a;
        updatedAlarm = { ...a, ringing: true };
        return updatedAlarm;
      })
    );
    const uid = cloudUidRef.current;
    if (uid && updatedAlarm) {
      void saveCloudAlarm(uid, updatedAlarm).catch(() => {});
    }
  }, []);

  useEffect(() => {
    saveProfiles(profiles);
  }, [profiles]);

  useEffect(() => {
    saveChats(chatsByProfile);
  }, [chatsByProfile]);

  useEffect(() => {
    saveNotes(notes);
  }, [notes]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || profiles[0],
    [profiles, activeProfileId]
  );

  const notesCountByProfile = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const n of notes) {
      counts[n.profileId] = (counts[n.profileId] || 0) + 1;
    }
    return counts;
  }, [notes]);

  const completedNotesCountByProfile = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const n of notes) {
      if (n.completed) {
        counts[n.profileId] = (counts[n.profileId] || 0) + 1;
      }
    }
    return counts;
  }, [notes]);

  const awardProfileStudyActivity = useCallback(
    (
      profileId: string,
      opts: {
        pointsDelta: number;
        sessionsDelta?: number;
        completedNotesDelta?: number;
        reason?: string;
      }
    ) => {
      if (
        opts.pointsDelta === 0 &&
        !opts.sessionsDelta &&
        !opts.completedNotesDelta
      ) {
        return;
      }

      const currentProfile = latestLocalStateRef.current.profiles.find(
        (p) => p.id === profileId
      );
      if (!currentProfile) return;

      const updatedTarget = applyStudyActivityToProfile(currentProfile, {
        pointsDelta: opts.pointsDelta,
        sessionsDelta: opts.sessionsDelta,
        completedNotesDelta: opts.completedNotesDelta,
        touchTimestamp: opts.pointsDelta > 0,
      });

      latestLocalStateRef.current = {
        ...latestLocalStateRef.current,
        profiles: latestLocalStateRef.current.profiles.map((p) =>
          p.id === profileId ? updatedTarget : p
        ),
      };

      setProfiles((prev) =>
        prev.map((p) =>
          p.id === profileId
            ? applyStudyActivityToProfile(p, {
                pointsDelta: opts.pointsDelta,
                sessionsDelta: opts.sessionsDelta,
                completedNotesDelta: opts.completedNotesDelta,
                touchTimestamp: opts.pointsDelta > 0,
              })
            : p
        )
      );

      if (opts.reason) {
        if (recentAwardTimerRef.current) {
          window.clearTimeout(recentAwardTimerRef.current);
        }
        setRecentPointsAward({
          profileId,
          delta: opts.pointsDelta,
          reason: opts.reason,
          id: Date.now(),
        });
        recentAwardTimerRef.current = window.setTimeout(() => {
          setRecentPointsAward(null);
        }, 4200);
      }

      const uid = cloudUidRef.current;
      if (uid) {
        void saveCloudProfile(uid, updatedTarget).catch(() => {});
      }
    },
    []
  );

  const handleRecordStudySession = useCallback(
    (profileId: string, reason = "Active study session") => {
      awardProfileStudyActivity(profileId, {
        pointsDelta: STUDY_POINTS.ACTIVE_SESSION,
        sessionsDelta: 1,
        reason,
      });
    },
    [awardProfileStudyActivity]
  );

  const handlePracticeCorrect = useCallback(
    (profileId: string, noteId: string, questionIndex: number) => {
      const key = `${noteId}:${questionIndex}`;
      if (awardedQuizKeysRef.current.has(key)) return;
      awardedQuizKeysRef.current.add(key);
      awardProfileStudyActivity(profileId, {
        pointsDelta: STUDY_POINTS.QUIZ_CORRECT,
        reason: "Correct self-check answer",
      });
    },
    [awardProfileStudyActivity]
  );

  const handleUpdateMessages = (profileId: string, updated: ChatMessage[]) => {
    setChatsByProfile((prev) => ({ ...prev, [profileId]: updated }));

    // Award active study session points once for each new Assistant Desk reply
    const awardedSet = awardedAssistantMsgIdsRef.current;
    if (awardedSet && updated.length > 0) {
      const lastMsg = updated[updated.length - 1];
      if (
        lastMsg.role === "assistant" &&
        lastMsg.id &&
        !awardedSet.has(lastMsg.id) &&
        (lastMsg.content.trim().length >= 8 ||
          Boolean(lastMsg.studyDiagram) ||
          Boolean(lastMsg.studyVideo))
      ) {
        awardedSet.add(lastMsg.id);
        handleRecordStudySession(profileId, "Active study session");
      }
    }

    const uid = cloudUidRef.current;
    if (uid) {
      const prevTimer = chatSyncTimersRef.current[profileId];
      if (prevTimer) window.clearTimeout(prevTimer);
      chatSyncTimersRef.current[profileId] = window.setTimeout(() => {
        void saveCloudChatThread(uid, profileId, updated).catch(() => {});
      }, 1200);
    }
  };

  const handleAddNote = (note: StudyNote) => {
    setNotes((prev) => [note, ...prev]);
    awardProfileStudyActivity(note.profileId, {
      pointsDelta: STUDY_POINTS.NOTE_CREATED,
      reason: "Saved study note",
    });
    const uid = cloudUidRef.current;
    if (uid) {
      void saveCloudNote(uid, note).catch((err) => {
        setSyncStatus("error");
        setSyncError(err instanceof Error ? err.message : "Note sync error.");
      });
    }
  };

  const handleUpdateNote = (updated: StudyNote) => {
    setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
    const uid = cloudUidRef.current;
    if (uid) {
      void saveCloudNote(uid, updated).catch((err) => {
        setSyncStatus("error");
        setSyncError(err instanceof Error ? err.message : "Note update sync error.");
      });
    }
  };

  const handleToggleNoteCompleted = useCallback(
    (noteId: string) => {
      const target = latestLocalStateRef.current.notes.find(
        (n) => n.id === noteId
      );
      if (!target) return;

      const nextCompleted = !target.completed;
      const now = new Date().toISOString();
      const updatedNote: StudyNote = {
        ...target,
        completed: nextCompleted,
        completedAt: nextCompleted ? now : undefined,
        updatedAt: now,
      };

      setNotes((prev) =>
        prev.map((n) => (n.id === noteId ? updatedNote : n))
      );

      awardProfileStudyActivity(target.profileId, {
        pointsDelta: nextCompleted
          ? STUDY_POINTS.NOTE_COMPLETED
          : -STUDY_POINTS.NOTE_COMPLETED,
        completedNotesDelta: nextCompleted ? 1 : -1,
        reason: nextCompleted ? "Completed study note" : "Note marked in-progress",
      });

      const uid = cloudUidRef.current;
      if (uid) {
        void saveCloudNote(uid, updatedNote).catch((err) => {
          setSyncStatus("error");
          setSyncError(
            err instanceof Error ? err.message : "Note completion sync error."
          );
        });
      }
    },
    [awardProfileStudyActivity]
  );

  const handleDeleteNote = (id: string) => {
    setNotes((prev) => {
      const remaining = prev.filter((n) => n.id !== id);
      if (selectedNoteId === id) {
        setSelectedNoteId(remaining[0]?.id || null);
      }
      return remaining;
    });
    const uid = cloudUidRef.current;
    if (uid) {
      void deleteCloudNote(uid, id).catch(() => {});
    }
  };

  const handleOpenNote = (noteId: string) => {
    setSelectedNoteId(noteId);
    setActiveTab("notes");
  };

  const handleStartQuickVoice = () => {
    setActiveTab("live");
    setVoiceStartSignal((n) => n + 1);
  };

  const handleOpenInReader = useCallback(
    (text: string, language?: string, autoStart = true) => {
      setReadDraftText(text);
      setReadDraftLanguage(language);
      setActiveTab("read");
      if (autoStart) {
        setReadAutoStartSignal((n) => n + 1);
      }
    },
    []
  );

  const handleExecuteAppCommand = useCallback(
    (cmd: AppCommand, lastAssistantReply?: string): string => {
      if (cmd.type === "watch") {
        setWatchMode(true);
        return "Opening Android Watch Mode now.";
      }
      if (cmd.type === "profile") {
        setActiveProfileId(cmd.profileId);
        setActiveSubject("All Subjects");
        return `Switched to ${cmd.profileName}'s profile.`;
      }
      if (cmd.type === "read") {
        const textToRead = cmd.readLastReply
          ? (lastAssistantReply || "").trim()
          : (cmd.text || "").trim();
        if (textToRead) {
          handleOpenInReader(textToRead, cmd.language, cmd.autoStart);
          return cmd.language
            ? `Opening Read Studio and reading aloud in ${cmd.language}.`
            : "Opening Read Studio and reading aloud now.";
        }
        setActiveTab("read");
        return "Opened the Read tab. Paste, speak, or scan a page to listen.";
      }
      setActiveTab(cmd.tab);
      if (cmd.tab === "live" && cmd.autoStartVoice) {
        setVoiceStartSignal((n) => n + 1);
        return "Opening Live Voice Studio now.";
      }
      const labels: Record<AppTab, string> = {
        assistant: "Assistant",
        live: "Live Voice",
        translate: "Live Voice Translator & Conversation",
        read: "Read Aloud Studio",
        notes: "Study Notes",
        family: "Family Profiles",
      };
      return `Navigated to ${labels[cmd.tab]}.`;
    },
    [handleOpenInReader]
  );

  const handleUpdateProfile = (updated: FamilyProfile) => {
    setProfiles((prev) =>
      prev.map((p) => (p.id === updated.id ? updated : p))
    );
    const uid = cloudUidRef.current;
    if (uid) {
      void saveCloudProfile(uid, updated).catch((err) => {
        setSyncStatus("error");
        setSyncError(err instanceof Error ? err.message : "Profile sync error.");
      });
    }
  };

  const handleAddProfile = (created: FamilyProfile) => {
    setProfiles((prev) => [...prev, created]);
    setActiveProfileId(created.id);
    const uid = cloudUidRef.current;
    if (uid) {
      void saveCloudProfile(uid, created).catch((err) => {
        setSyncStatus("error");
        setSyncError(err instanceof Error ? err.message : "Profile sync error.");
      });
    }
  };

  const handleDeleteProfile = (id: string) => {
    setProfiles((prev) => {
      const remaining = prev.filter((p) => p.id !== id);
      if (activeProfileId === id && remaining[0]) {
        setActiveProfileId(remaining[0].id);
      }
      return remaining;
    });
    const uid = cloudUidRef.current;
    if (uid) {
      void deleteCloudProfile(uid, id).catch(() => {});
    }
  };

  if (watchMode) {
    return (
      <>
        <WatchModeView
          profile={activeProfile}
          onAddAlarm={handleAddAlarm}
          onExitWatchMode={() => {
            setWatchMode(false);
            if (window.location.search.includes("mode=watch")) {
              window.history.replaceState({}, "", "/");
            }
          }}
        />
        <AlarmTray
          alarms={alarms}
          onDismissAlarm={handleDismissAlarm}
          onSnoozeAlarm={handleSnoozeAlarm}
          onMarkRinging={handleMarkAlarmRinging}
        />
        <OfflineIndicator />
      </>
    );
  }

  const cloudSyncNode = (
    <CloudSyncButton
      user={cloudUser}
      authReady={authReady}
      syncStatus={syncStatus}
      syncError={syncError}
      onSignIn={handleSignInCloud}
      onSignOut={handleSignOutCloud}
      onBackupNow={handleBackupNow}
    />
  );

  return (
    <div className="min-h-dvh flex flex-col bg-[#F8FAFC] text-[#0F172A] overflow-x-clip">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onStartQuickVoice={handleStartQuickVoice}
        onOpenWatchMode={() => setWatchMode(true)}
        onToggleMobileMenu={() => setMobileMenuOpen((v) => !v)}
        cloudSyncControl={cloudSyncNode}
      />

      {globalError && (
        <div
          role="alert"
          className={`border-b px-4 sm:px-6 py-3 no-print ${
            globalError.kind === "quota"
              ? "bg-amber-50 border-amber-200 text-amber-950"
              : "bg-rose-50 border-rose-200 text-rose-950"
          }`}
        >
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <div
                className={`mt-0.5 h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${
                  globalError.kind === "quota"
                    ? "bg-amber-100 text-amber-700"
                    : "bg-rose-100 text-rose-700"
                }`}
              >
                {globalError.kind === "quota" ? (
                  <Clock className="h-4 w-4" />
                ) : (
                  <ShieldAlert className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-semibold leading-snug">
                  {globalError.title}
                </p>
                <p className="text-xs sm:text-sm opacity-90 leading-relaxed">
                  {globalError.message} {globalError.suggestion}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {globalError.kind === "auth" && globalError.source === "auth" && (
                <button
                  type="button"
                  onClick={() => {
                    setGlobalError(null);
                    void handleSignInCloud();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-700 hover:bg-rose-800 text-white transition-colors whitespace-nowrap"
                >
                  <span>Sign In Again</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setActiveTab("family");
                  setGlobalError(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                  globalError.kind === "quota"
                    ? "bg-white border-amber-300 text-amber-900 hover:bg-amber-100/60"
                    : "bg-white border-rose-300 text-rose-900 hover:bg-rose-100/60"
                }`}
              >
                <Settings className="h-3.5 w-3.5" />
                <span>Open Settings</span>
              </button>
              <button
                type="button"
                aria-label="Dismiss notice"
                onClick={() => setGlobalError(null)}
                className="p-1.5 rounded-lg hover:bg-black/5 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-1 min-h-0">
        <ProfileSidebar
          profiles={profiles}
          activeProfileId={activeProfile.id}
          onSelectProfile={(id) => {
            setActiveProfileId(id);
            setActiveSubject("All Subjects");
          }}
          activeSubject={activeSubject}
          onSelectSubject={setActiveSubject}
          autoNoteEnabled={autoNoteEnabled}
          onToggleAutoNote={() => setAutoNoteEnabled((v) => !v)}
          notesCountByProfile={notesCountByProfile}
          completedNotesCountByProfile={completedNotesCountByProfile}
          totalNotesCount={notes.length}
          recentPointsAward={recentPointsAward}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onOpenWatchMode={() => setWatchMode(true)}
          cloudSyncControl={cloudSyncNode}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <main className="flex-1 min-w-0">
          {activeTab === "assistant" && (
            <AssistantView
              profile={activeProfile}
              profiles={profiles}
              subject={activeSubject}
              messages={chatsByProfile[activeProfile.id] || []}
              autoNoteEnabled={autoNoteEnabled}
              onUpdateMessages={handleUpdateMessages}
              onChangeLanguage={(lang) =>
                handleUpdateProfile({ ...activeProfile, preferredLanguage: lang })
              }
              onChangePersonality={(voicePersonality) =>
                handleUpdateProfile({ ...activeProfile, voicePersonality })
              }
              onSaveNote={handleAddNote}
              onOpenNote={handleOpenNote}
              onOpenLiveVoice={handleStartQuickVoice}
              onAddAlarm={handleAddAlarm}
              onExecuteAppCommand={handleExecuteAppCommand}
              onOpenInReader={(text, lang) =>
                handleOpenInReader(text, lang, true)
              }
            />
          )}

          {activeTab === "live" && (
            <LiveVoiceView
              profile={activeProfile}
              subject={activeSubject}
              autoStartSignal={voiceStartSignal}
              onChangeLanguage={(lang) =>
                handleUpdateProfile({ ...activeProfile, preferredLanguage: lang })
              }
              onChangePersonality={(voicePersonality) =>
                handleUpdateProfile({ ...activeProfile, voicePersonality })
              }
              onSaveNote={handleAddNote}
              onOpenNote={handleOpenNote}
              onStudySessionComplete={handleRecordStudySession}
            />
          )}

          {activeTab === "translate" && (
            <TranslateView
              profile={activeProfile}
              onStudySessionComplete={handleRecordStudySession}
            />
          )}

          {activeTab === "read" && (
            <ReadAloudView
              profile={activeProfile}
              notes={notes}
              initialText={readDraftText}
              initialLanguage={readDraftLanguage}
              autoStartSignal={readAutoStartSignal}
              onChangeLanguage={(lang) =>
                handleUpdateProfile({ ...activeProfile, preferredLanguage: lang })
              }
              onSaveNote={handleAddNote}
              onOpenNote={handleOpenNote}
              onStudySessionComplete={handleRecordStudySession}
            />
          )}

          {activeTab === "notes" && (
            <StudyNotesView
              notes={notes}
              profiles={profiles}
              activeProfile={activeProfile}
              selectedNoteId={selectedNoteId}
              onSelectNote={setSelectedNoteId}
              onAddNote={handleAddNote}
              onUpdateNote={handleUpdateNote}
              onDeleteNote={handleDeleteNote}
              onToggleNoteCompleted={handleToggleNoteCompleted}
              onPracticeCorrect={handlePracticeCorrect}
              onOpenInReader={(text, lang) =>
                handleOpenInReader(text, lang, true)
              }
            />
          )}

          {activeTab === "family" && (
            <FamilyView
              profiles={profiles}
              activeProfileId={activeProfile.id}
              notesCountByProfile={notesCountByProfile}
              onSelectProfile={(id) => {
                setActiveProfileId(id);
                setActiveTab("assistant");
              }}
              onUpdateProfile={handleUpdateProfile}
              onAddProfile={handleAddProfile}
              onDeleteProfile={handleDeleteProfile}
            />
          )}
        </main>
      </div>
      <MobileBottomNav activeTab={activeTab} onSelectTab={setActiveTab} />
      <AlarmTray
        alarms={alarms}
        onDismissAlarm={handleDismissAlarm}
        onSnoozeAlarm={handleSnoozeAlarm}
        onMarkRinging={handleMarkAlarmRinging}
      />
      <OfflineIndicator />
      <PWAInstallBanner />
    </div>
  );
}

export default function App() {
  return (
    <GlobalErrorBoundary>
      <AppContent />
    </GlobalErrorBoundary>
  );
}

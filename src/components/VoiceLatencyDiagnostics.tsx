import { useState } from "react";
import { Activity, CheckCircle2, AlertTriangle, Loader2, Play } from "lucide-react";
import type { FamilyProfile } from "../types";

interface StageResult {
  key: "network" | "transcribe" | "chat" | "tts";
  label: string;
  description: string;
  status: "idle" | "running" | "ok" | "error";
  ms: number | null;
  detail?: string;
}

function createSilentTestWavBase64(): string {
  // Valid 0.35s 16kHz mono 16-bit PCM WAV containing a soft 440Hz tone so server audio pipelines process cleanly
  const sampleRate = 16000;
  const numSamples = Math.round(sampleRate * 0.35);
  const dataSize = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 600);
    view.setInt16(44 + i * 2, sample, true);
  }
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

const INITIAL_STAGES: StageResult[] = [
  {
    key: "network",
    label: "1. Network & API Reachability",
    description: "Round-trip ping to your Jogi Jarvis backend",
    status: "idle",
    ms: null,
  },
  {
    key: "transcribe",
    label: "2. Voice Transcription",
    description: "Speech-to-text audio upload and recognition",
    status: "idle",
    ms: null,
  },
  {
    key: "chat",
    label: "3. AI Reply Generation",
    description: "Spoken-mode answer via unified LLM failover gateway",
    status: "idle",
    ms: null,
  },
  {
    key: "tts",
    label: "4. Human Voice Synthesis (TTS)",
    description: "Natural Jarvis neural voice generation",
    status: "idle",
    ms: null,
  },
];

export function VoiceLatencyDiagnostics({ profile }: { profile: FamilyProfile }) {
  const [stages, setStages] = useState<StageResult[]>(INITIAL_STAGES);
  const [running, setRunning] = useState(false);
  const [ranAt, setRanAt] = useState<string | null>(null);

  const updateStage = (key: StageResult["key"], patch: Partial<StageResult>) => {
    setStages((prev) =>
      prev.map((s) => (s.key === key ? { ...s, ...patch } : s))
    );
  };

  const runDiagnostics = async () => {
    if (running) return;
    setRunning(true);
    setStages(INITIAL_STAGES);

    // Stage 1: Network Ping
    updateStage("network", { status: "running" });
    try {
      const t0 = performance.now();
      const res = await fetch("/api/providers", { cache: "no-store" });
      const elapsed = Math.round(performance.now() - t0);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { totalActiveModels?: number };
      updateStage("network", {
        status: "ok",
        ms: elapsed,
        detail: `${data.totalActiveModels ?? 0} active cloud models reachable`,
      });
    } catch (err) {
      updateStage("network", {
        status: "error",
        ms: null,
        detail: err instanceof Error ? err.message : "Network check failed",
      });
    }

    // Stage 2: Audio Transcription
    updateStage("transcribe", { status: "running" });
    try {
      const wavBase64 = createSilentTestWavBase64();
      const t0 = performance.now();
      const res = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64: wavBase64, mimeType: "audio/wav" }),
      });
      const elapsed = Math.round(performance.now() - t0);
      const data = (await res.json()) as { model?: string; error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      updateStage("transcribe", {
        status: "ok",
        ms: elapsed,
        detail: data.model ? `Engine: ${data.model}` : "Transcribed cleanly",
      });
    } catch (err) {
      updateStage("transcribe", {
        status: "error",
        ms: null,
        detail: err instanceof Error ? err.message : "Transcription failed",
      });
    }

    // Stage 3: AI Reply Generation
    updateStage("chat", { status: "running" });
    try {
      const t0 = performance.now();
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Reply in one short sentence: hello Jarvis." }],
          profile,
          useSearch: false,
          language: profile.preferredLanguage || "English",
          speedMode: "fast",
          stream: false,
          spokenMode: true,
        }),
      });
      const elapsed = Math.round(performance.now() - t0);
      const data = (await res.json()) as {
        provider?: string;
        model?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      updateStage("chat", {
        status: "ok",
        ms: elapsed,
        detail:
          data.provider && data.model
            ? `${data.provider} · ${data.model}`
            : "Reply received",
      });
    } catch (err) {
      updateStage("chat", {
        status: "error",
        ms: null,
        detail: err instanceof Error ? err.message : "AI chat failed",
      });
    }

    // Stage 4: Natural Human Voice TTS
    updateStage("tts", { status: "running" });
    try {
      const t0 = performance.now();
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Hello! Jogi Jarvis voice pipeline is ready.",
          voiceName: profile.voiceName,
          role: profile.role,
          language: profile.preferredLanguage || "English",
          personality: profile.voicePersonality || "concise-jarvis",
          conversational: true,
        }),
      });
      const elapsed = Math.round(performance.now() - t0);
      const data = (await res.json()) as { audioBase64?: string; error?: string };
      if (!res.ok || !data.audioBase64) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      updateStage("tts", {
        status: "ok",
        ms: elapsed,
        detail: `Voice: ${profile.voiceName} (${Math.round((data.audioBase64.length * 0.75) / 1024)} KB)`,
      });
    } catch (err) {
      updateStage("tts", {
        status: "error",
        ms: null,
        detail: err instanceof Error ? err.message : "TTS failed (falls back to browser voice)",
      });
    }

    setRanAt(
      new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    );
    setRunning(false);
  };

  const completedStages = stages.filter((s) => s.status === "ok" && s.ms !== null);
  const totalMs = completedStages.reduce((sum, s) => sum + (s.ms || 0), 0);
  const slowestStage =
    completedStages.length > 0
      ? completedStages.reduce((max, s) => ((s.ms || 0) > (max.ms || 0) ? s : max), completedStages[0])
      : null;

  return (
    <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-blue-700" />
            <h2 className="text-base font-bold text-slate-900">
              Voice Pipeline Latency Diagnostic
            </h2>
          </div>
          <p className="text-xs text-slate-600 max-w-xl">
            Measures end-to-end round-trip speed across Network, Voice Transcription, AI Reply, and Human Voice TTS so you can immediately see where any delay happens.
          </p>
        </div>

        <button
          type="button"
          disabled={running}
          onClick={() => void runDiagnostics()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          {running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          <span>{running ? "Testing Pipeline…" : "Run Speed Diagnostic"}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {stages.map((stage) => {
          const msColor =
            stage.ms === null
              ? "text-slate-400"
              : stage.ms <= 600
                ? "text-emerald-700"
                : stage.ms <= 1800
                  ? "text-amber-700"
                  : "text-red-700";

          return (
            <div
              key={stage.key}
              className="border border-slate-200 rounded-xl p-4 bg-slate-50/70 flex flex-col justify-between space-y-3"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    {stage.label}
                  </span>
                  {stage.status === "running" && (
                    <Loader2 className="h-3.5 w-3.5 text-blue-700 animate-spin shrink-0" />
                  )}
                  {stage.status === "ok" && (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  )}
                  {stage.status === "error" && (
                    <AlertTriangle className="h-3.5 w-3.5 text-red-600 shrink-0" />
                  )}
                </div>
                <p className="text-[11px] text-slate-500">{stage.description}</p>
              </div>

              <div>
                <p className={`text-xl font-bold tabular-nums ${msColor}`}>
                  {stage.ms !== null
                    ? `${stage.ms} ms`
                    : stage.status === "running"
                      ? "Measuring…"
                      : stage.status === "error"
                        ? "Failed"
                        : "—"}
                </p>
                {stage.detail && (
                  <p className="text-[11px] text-slate-600 mt-1 break-words">
                    {stage.detail}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {ranAt && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              Total Voice-to-Speech Round-Trip:{" "}
              <strong className="text-slate-900 tabular-nums">
                {(totalMs / 1000).toFixed(2)}s ({totalMs} ms)
              </strong>
            </span>
            {slowestStage && (
              <span>
                Primary Bottleneck:{" "}
                <strong className="text-amber-800">
                  {slowestStage.label.replace(/^\d+\.\s*/, "")} ({slowestStage.ms} ms)
                </strong>
              </span>
            )}
          </div>
          <span className="text-[11px] text-slate-400">Tested at {ranAt}</span>
        </div>
      )}
    </section>
  );
}

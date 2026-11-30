import {
  base64ToAudioBlobUrl,
  playAudioBlobReliably,
  speakWithChunkedBrowserTts,
} from "./backgroundAudio";
import type { VoicePersonality } from "../types";

export interface PipelinedHumanVoiceOptions {
  text: string;
  voiceName: string;
  role: "parent" | "student";
  language: string;
  bcp47: string;
  personality?: VoicePersonality;
  audioEl: HTMLAudioElement;
  signal: AbortSignal;
  isStillCurrent: () => boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
  onQuotaCooldown?: () => void;
  skipServerTts?: boolean;
}

/**
 * Splits spoken text into natural sentence chunks:
 * - Chunk 1 is kept crisp (1 short sentence <= 135 chars) so Gemini human TTS returns fast (~700-950ms)
 * - Remaining chunks are grouped cleanly (<= 220 chars) and prefetched in parallel while Chunk 1 plays
 *   so there is ZERO audible pause between sentences.
 */
function splitIntoPipelinedChunks(rawText: string): string[] {
  const clean = rawText
    .replace(/```[\s\S]*?```/g, " I have included the code on your screen. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/[*_~>]+/g, " ")
    .replace(/\n{2,}/g, ". ")
    .replace(/\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) return [];
  if (clean.length <= 145) return [clean];

  const sentences = clean
    .split(/(?<=[.!?।॥])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length <= 1) {
    // Long single sentence without punctuation: split on comma/clause around 110 chars for fast first chunk
    const commaSplit = clean.match(/^(.{45,130}?[,;:])\s+(.+)$/);
    if (commaSplit) {
      return [commaSplit[1].trim(), commaSplit[2].trim()];
    }
    return [clean];
  }

  const chunks: string[] = [];
  // Keep the first chunk short & snappy so Jarvis starts talking fast
  let first = sentences[0];
  let idx = 1;
  if (first.length < 40 && sentences[1] && first.length + sentences[1].length + 1 <= 135) {
    first = `${first} ${sentences[1]}`;
    idx = 2;
  }
  chunks.push(first);

  let current = "";
  for (; idx < sentences.length; idx += 1) {
    const s = sentences[idx];
    if (!current) {
      current = s;
    } else if (current.length + s.length + 1 <= 240) {
      current = `${current} ${s}`;
    } else {
      chunks.push(current);
      current = s;
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, 8);
}

interface TtsFetchResult {
  audioBase64: string;
  mimeType: string;
}

async function fetchHumanTtsChunk(
  text: string,
  options: Pick<
    PipelinedHumanVoiceOptions,
    "voiceName" | "role" | "language" | "personality" | "signal" | "onQuotaCooldown"
  >
): Promise<TtsFetchResult> {
  const timeoutController = new AbortController();
  const timeoutId = window.setTimeout(() => timeoutController.abort(), 9000);
  const onParentAbort = () => timeoutController.abort();
  options.signal.addEventListener("abort", onParentAbort, { once: true });

  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: timeoutController.signal,
      body: JSON.stringify({
        text,
        voiceName: options.voiceName,
        role: options.role,
        language: options.language,
        personality: options.personality,
        conversational: true,
      }),
    });

    if (!res.ok) {
      if (res.status === 429 || res.status === 402 || res.status === 403) {
        options.onQuotaCooldown?.();
      }
      throw new Error(`TTS HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      audioBase64?: string;
      mimeType?: string;
    };
    if (!data.audioBase64) {
      throw new Error("Empty TTS audio");
    }
    return {
      audioBase64: data.audioBase64,
      mimeType: data.mimeType || "audio/wav",
    };
  } finally {
    window.clearTimeout(timeoutId);
    options.signal.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Plays natural, warm human Jarvis voice via `/api/tts` using sentence-pipelined
 * lookahead streaming (Sentence 2 prefetches while Sentence 1 plays) with instant
 * AbortSignal interruption for real human mid-speech barge-in.
 *
 * Only falls back to browser speechSynthesis if offline or `/api/tts` fails.
 */
export async function speakPipelinedHumanVoice(
  options: PipelinedHumanVoiceOptions
): Promise<void> {
  const chunks = splitIntoPipelinedChunks(options.text);
  if (chunks.length === 0 || !options.isStillCurrent() || options.signal.aborted) {
    options.onEnd?.();
    return;
  }

  let didStart = false;
  let didEnd = false;
  const finishOnce = () => {
    if (didEnd) return;
    didEnd = true;
    options.onEnd?.();
  };

  const fallbackRemainingWithBrowser = (remainingText: string) => {
    if (!options.isStillCurrent() || options.signal.aborted) {
      finishOnce();
      return;
    }
    const ok = speakWithChunkedBrowserTts({
      text: remainingText,
      bcp47: options.bcp47,
      isStillCurrent: () => options.isStillCurrent() && !options.signal.aborted,
      onStart: () => {
        if (!didStart) {
          didStart = true;
          options.onStart?.();
        }
      },
      onEnd: finishOnce,
      onError: finishOnce,
    });
    if (!ok) {
      finishOnce();
    }
  };

  if (
    options.skipServerTts ||
    (typeof navigator !== "undefined" && !navigator.onLine)
  ) {
    fallbackRemainingWithBrowser(chunks.join(" "));
    return;
  }

  // Prefetch pipeline: fetch chunk i, and immediately start fetching chunk i+1 while chunk i plays
  let nextPromise: Promise<TtsFetchResult> | null = fetchHumanTtsChunk(
    chunks[0],
    options
  );

  for (let i = 0; i < chunks.length; i += 1) {
    if (!options.isStillCurrent() || options.signal.aborted) {
      finishOnce();
      return;
    }

    const currentPromise = nextPromise!;
    // Kick off prefetch for chunk i+1 immediately (parallel lookahead)
    nextPromise =
      i + 1 < chunks.length ? fetchHumanTtsChunk(chunks[i + 1], options) : null;
    if (nextPromise) {
      // Prevent unhandledrejection if current chunk aborts or fails before nextPromise is awaited
      nextPromise.catch(() => undefined);
    }

    let audioData: TtsFetchResult;
    try {
      audioData = await currentPromise;
    } catch {
      if (!options.isStillCurrent() || options.signal.aborted) {
        finishOnce();
        return;
      }
      // Fallback cleanly to browser voice for the remaining unspoken text
      fallbackRemainingWithBrowser(chunks.slice(i).join(" "));
      return;
    }

    if (!options.isStillCurrent() || options.signal.aborted) {
      finishOnce();
      return;
    }

    const blobUrl = base64ToAudioBlobUrl(
      audioData.audioBase64,
      audioData.mimeType
    );

    try {
      if (!didStart) {
        didStart = true;
        options.onStart?.();
      }
      await playAudioBlobReliably(options.audioEl, blobUrl);

      if (!options.isStillCurrent() || options.signal.aborted) {
        try {
          options.audioEl.pause();
        } catch {
          // ignore
        }
        URL.revokeObjectURL(blobUrl);
        finishOnce();
        return;
      }

      // Wait for this sentence chunk to finish OR abort immediately on user barge-in
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          options.audioEl.onended = null;
          options.audioEl.onerror = null;
          options.signal.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          try {
            options.audioEl.pause();
          } catch {
            // ignore
          }
          done();
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        options.audioEl.onended = done;
        options.audioEl.onerror = done;
      });

      URL.revokeObjectURL(blobUrl);
    } catch {
      URL.revokeObjectURL(blobUrl);
      if (!options.isStillCurrent() || options.signal.aborted) {
        finishOnce();
        return;
      }
      fallbackRemainingWithBrowser(chunks.slice(i).join(" "));
      return;
    }
  }

  finishOnce();
}

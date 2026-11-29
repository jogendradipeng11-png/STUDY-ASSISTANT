import { WORLD_TRANSLATION_LANGUAGES } from "../data/defaults";

export interface BrowserSpeechRecognitionAlternative {
  transcript: string;
  confidence?: number;
}

export interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: BrowserSpeechRecognitionAlternative;
}

export interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: BrowserSpeechRecognitionResult;
  };
}

export interface BrowserSpeechRecognitionErrorEvent {
  readonly error: string;
  readonly message?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

export function getBrowserSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function resolveSpeechRecLocale(language?: string): string {
  const trimmed = (language || "").trim();
  if (
    !trimmed ||
    trimmed.toLowerCase() === "auto-detect" ||
    trimmed.toLowerCase() === "auto"
  ) {
    if (typeof navigator !== "undefined" && navigator.language) {
      return navigator.language;
    }
    return "en-IN";
  }

  const lower = trimmed.toLowerCase();
  const matched = WORLD_TRANSLATION_LANGUAGES.find(
    (l) =>
      l.id.toLowerCase() === lower ||
      l.label.toLowerCase().includes(lower) ||
      l.bcp47.toLowerCase() === lower
  );
  if (matched?.bcp47) return matched.bcp47;

  const quickMap: Record<string, string> = {
    english: "en-IN",
    hindi: "hi-IN",
    hinglish: "en-IN",
    odia: "or-IN",
    oriya: "or-IN",
    bengali: "bn-IN",
    tamil: "ta-IN",
    telugu: "te-IN",
    marathi: "mr-IN",
    gujarati: "gu-IN",
    punjabi: "pa-IN",
    kannada: "kn-IN",
    malayalam: "ml-IN",
    urdu: "ur-IN",
    nepali: "ne-NP",
    spanish: "es-ES",
    french: "fr-FR",
    german: "de-DE",
    arabic: "ar-SA",
    chinese: "zh-CN",
    japanese: "ja-JP",
    korean: "ko-KR",
  };
  return quickMap[lower] || "en-IN";
}

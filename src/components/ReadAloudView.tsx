import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  BookOpen,
  Camera,
  Check,
  ImagePlus,
  Languages,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { FamilyProfile, StudyNote, VoiceName } from "../types";
import { VOICE_OPTIONS } from "../data/defaults";
import { blobToBase64 } from "../utils/audio";
import { createFarFieldRecorderStream } from "../utils/alwaysOnMic";
import { LanguagePicker } from "./LanguagePicker";
import { ProfileAvatar } from "./ProfileAvatar";
import {
  StudyMediaQuickButtons,
  StudyMediaStudioModal,
  type StudyMediaMode,
} from "./StudyMediaStudioModal";

interface ReadAloudViewProps {
  profile: FamilyProfile;
  notes: StudyNote[];
  initialText?: string;
  initialLanguage?: string;
  autoStartSignal?: number;
  onChangeLanguage: (language: string) => void;
  onSaveNote: (note: StudyNote) => void;
  onOpenNote: (noteId: string) => void;
  onStudySessionComplete?: (profileId: string, reason?: string) => void;
}

type ReadingMode = "exact" | "translate" | "explain";

const SAMPLE_PASSAGES: Array<{ label: string; language: string; text: string }> = [
  {
    label: "Science (English)",
    language: "English",
    text: "Photosynthesis is the process by which green plants use sunlight, water, and carbon dioxide to make their own food. Chlorophyll in the leaves absorbs sunlight and converts it into chemical energy, releasing oxygen into the air.",
  },
  {
    label: "Odia Practice (ଓଡ଼ିଆ)",
    language: "Odia",
    text: "ବିଦ୍ୟା ହେଉଛି ମଣିଷର ସବୁଠାରୁ ବଡ଼ ଧନ। ନିୟମିତ ଅଭ୍ୟାସ ଏବଂ ମନଯୋଗ ଦେଇ ପଢ଼ିଲେ ପ୍ରତ୍ୟେକ ବିଷୟ ସହଜ ହୋଇଯାଏ।",
  },
  {
    label: "Hindi Practice (हिन्दी)",
    language: "Hindi",
    text: "नियमित अभ्यास और ध्यान से पढ़ने पर कठिन से कठिन विषय भी आसान हो जाता है। रोज़ थोड़ा-थोड़ा दोहराने से याददाश्त मजबूत होती है।",
  },
];

function splitIntoSentences(raw: string): string[] {
  const cleaned = raw.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  const paragraphs = cleaned
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const sentences: string[] = [];
  for (const para of paragraphs) {
    // Split on English (. ! ?), Hindi/Odia danda (। ॥), or CJK punctuation
    const parts = para.match(/[^.!?।॥。！？]+[.!?।॥。！？]*\s*/g);
    if (!parts) {
      sentences.push(para);
      continue;
    }
    for (const part of parts) {
      const s = part.trim();
      if (s) sentences.push(s);
    }
  }
  return sentences;
}

function getSpeechLangCode(language: string): string {
  const map: Record<string, string> = {
    English: "en-IN",
    Hindi: "hi-IN",
    Odia: "or-IN",
    Bengali: "bn-IN",
    Tamil: "ta-IN",
    Telugu: "te-IN",
    Marathi: "mr-IN",
    Gujarati: "gu-IN",
    Kannada: "kn-IN",
    Malayalam: "ml-IN",
    Punjabi: "pa-IN",
    Urdu: "ur-IN",
    Spanish: "es-ES",
    French: "fr-FR",
    German: "de-DE",
    Japanese: "ja-JP",
    Korean: "ko-KR",
    Arabic: "ar-SA",
    Chinese: "zh-CN",
  };
  return map[language] || "en-IN";
}

export function ReadAloudView({
  profile,
  notes,
  initialText = "",
  initialLanguage,
  autoStartSignal = 0,
  onChangeLanguage,
  onSaveNote,
  onOpenNote,
  onStudySessionComplete,
}: ReadAloudViewProps) {
  const [sourceText, setSourceText] = useState(initialText);
  const [preparedText, setPreparedText] = useState("");
  const [readLanguage, setReadLanguage] = useState<string>(
    initialLanguage || profile.preferredLanguage || "Auto-Detect"
  );
  const [voiceName, setVoiceName] = useState<VoiceName>(profile.voiceName);
  const [mode, setMode] = useState<ReadingMode>("exact");
  const [speed, setSpeed] = useState<number>(
    profile.role === "student" ? 0.9 : 1.0
  );

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [activeSentenceIdx, setActiveSentenceIdx] = useState<number | null>(
    null
  );

  // Free Search / Picture / Video Studio modal
  const [mediaStudio, setMediaStudio] = useState<{
    isOpen: boolean;
    mode: StudyMediaMode;
    prompt: string;
    autoRun: boolean;
  }>({
    isOpen: false,
    mode: "picture",
    prompt: "",
    autoRun: false,
  });

  // Prepare / OCR / Camera / Voice capture / Note save states
  const [isPreparing, setIsPreparing] = useState(false);
  const [isScanningPhoto, setIsScanningPhoto] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<"environment" | "user">(
    "environment"
  );
  const [cameraZoom, setCameraZoom] = useState(1);
  const [cameraZoomRange, setCameraZoomRange] = useState<{
    min: number;
    max: number;
    step: number;
    hardware: boolean;
  }>({ min: 1, max: 4, step: 0.1, hardware: false });
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playbackRunIdRef = useRef(0);
  const prefetchCacheRef = useRef<Map<string, Promise<string | null>>>(
    new Map()
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraCaptureInputRef = useRef<HTMLInputElement | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const lastSignalRef = useRef(0);

  const activeText = useMemo(
    () => (mode === "exact" ? sourceText : preparedText || sourceText),
    [mode, preparedText, sourceText]
  );

  const sentences = useMemo(() => splitIntoSentences(activeText), [activeText]);

  useEffect(() => {
    setVoiceName(profile.voiceName);
  }, [profile.voiceName]);

  useEffect(() => {
    if (initialLanguage) {
      setReadLanguage(initialLanguage);
    }
  }, [initialLanguage]);

  const stopReading = useCallback(() => {
    playbackRunIdRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setIsPlaying(false);
    setIsPaused(false);
    setIsLoadingAudio(false);
    setActiveSentenceIdx(null);
  }, []);

  const stopCameraStream = useCallback(() => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => track.stop());
      cameraStreamRef.current = null;
    }
    if (cameraVideoRef.current) {
      cameraVideoRef.current.srcObject = null;
    }
  }, []);

  const closeCamera = useCallback(() => {
    stopCameraStream();
    setCameraOpen(false);
    setCameraStarting(false);
    setCameraZoom(1);
    setCameraZoomRange({ min: 1, max: 4, step: 0.1, hardware: false });
    setCameraError(null);
  }, [stopCameraStream]);

  const handleCameraZoomChange = useCallback(
    async (nextValue: number) => {
      const clamped = Number(
        Math.min(
          cameraZoomRange.max,
          Math.max(cameraZoomRange.min, nextValue)
        ).toFixed(2)
      );
      setCameraZoom(clamped);

      if (!cameraZoomRange.hardware) return;
      const track = cameraStreamRef.current?.getVideoTracks?.()[0];
      if (!track || typeof track.applyConstraints !== "function") return;

      try {
        await track.applyConstraints({
          advanced: [{ zoom: clamped } as MediaTrackConstraintSet],
        });
      } catch {
        // Fallback cleanly to digital crop zoom if hardware zoom constraint is rejected
        setCameraZoomRange((prev) => ({
          ...prev,
          max: Math.min(4, prev.max),
          hardware: false,
        }));
      }
    },
    [cameraZoomRange.hardware, cameraZoomRange.max, cameraZoomRange.min]
  );

  const startCameraStream = useCallback(
    async (facing: "environment" | "user") => {
      stopCameraStream();
      setCameraError(null);
      setCameraStarting(true);
      setCameraZoom(1);
      setCameraZoomRange({ min: 1, max: 4, step: 0.1, hardware: false });

      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        setCameraStarting(false);
        setCameraError(
          "Live camera preview is not supported in this browser. Tap 'Use Device Camera' below to snap a page directly."
        );
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facing },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
            audio: false,
          });
        } catch {
          // Fallback to any available webcam/camera if exact facingMode fails
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        cameraStreamRef.current = stream;

        const videoTrack = stream.getVideoTracks()[0];
        const caps =
          videoTrack && typeof videoTrack.getCapabilities === "function"
            ? (videoTrack.getCapabilities() as MediaTrackCapabilities & {
                zoom?: { min: number; max: number; step?: number };
              })
            : null;
        if (
          caps?.zoom &&
          typeof caps.zoom.min === "number" &&
          typeof caps.zoom.max === "number" &&
          caps.zoom.max > caps.zoom.min
        ) {
          const minZoom = Math.max(1, caps.zoom.min);
          const maxZoom = Math.min(8, caps.zoom.max);
          const step =
            caps.zoom.step && caps.zoom.step > 0
              ? Math.min(caps.zoom.step, 0.1)
              : 0.1;
          const currentSettings =
            typeof videoTrack.getSettings === "function"
              ? (videoTrack.getSettings() as MediaTrackSettings & {
                  zoom?: number;
                })
              : null;
          const initialZoom =
            typeof currentSettings?.zoom === "number"
              ? Math.min(maxZoom, Math.max(minZoom, currentSettings.zoom))
              : minZoom;
          setCameraZoomRange({
            min: minZoom,
            max: maxZoom,
            step,
            hardware: true,
          });
          setCameraZoom(initialZoom);
        }

        if (cameraVideoRef.current) {
          cameraVideoRef.current.srcObject = stream;
          await cameraVideoRef.current.play().catch(() => {
            // AutoPlay handled by playsInline/muted
          });
        }
      } catch {
        setCameraError(
          "Camera permission was blocked or no camera was detected. Allow camera access or tap 'Use Device Camera' below."
        );
      } finally {
        setCameraStarting(false);
      }
    },
    [stopCameraStream]
  );

  useEffect(() => {
    if (cameraOpen) {
      void startCameraStream(cameraFacing);
    } else {
      stopCameraStream();
    }
  }, [cameraOpen, cameraFacing, startCameraStream, stopCameraStream]);

  useEffect(() => {
    return () => {
      stopReading();
      stopCameraStream();
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
    };
  }, [stopReading, stopCameraStream]);

  const fetchSentenceAudio = useCallback(
    async (
      sentence: string,
      lang: string,
      voice: VoiceName,
      currentSpeed: number,
      currentMode: ReadingMode
    ): Promise<string | null> => {
      const cacheKey = `${lang}|${voice}|${currentMode}|${currentSpeed <= 0.85 ? "slow" : "norm"}|${sentence}`;
      const existing = prefetchCacheRef.current.get(cacheKey);
      if (existing) return existing;

      const req = fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: sentence,
          voiceName: voice,
          role: profile.role,
          language: lang,
          readingStyle:
            currentSpeed <= 0.85
              ? "slow"
              : currentMode === "explain"
                ? "explain"
                : "normal",
        }),
      })
        .then(async (res) => {
          if (!res.ok) return null;
          const data = (await res.json()) as { audioBase64?: string };
          return data.audioBase64 || null;
        })
        .catch(() => null);

      prefetchCacheRef.current.set(cacheKey, req);
      if (prefetchCacheRef.current.size > 40) {
        const firstKey = prefetchCacheRef.current.keys().next().value;
        if (firstKey) prefetchCacheRef.current.delete(firstKey);
      }
      return req;
    },
    [profile.role]
  );

  const speakWithBrowserFallback = useCallback(
    (sentence: string, lang: string, rate: number): Promise<void> =>
      new Promise((resolve) => {
        if (typeof window === "undefined" || !("speechSynthesis" in window)) {
          resolve();
          return;
        }
        try {
          window.speechSynthesis.cancel();
          const utter = new SpeechSynthesisUtterance(sentence);
          utter.lang = getSpeechLangCode(lang);
          utter.volume = 1.0;
          utter.rate = Math.min(1.5, Math.max(0.6, rate));
          utter.onend = () => resolve();
          utter.onerror = () => resolve();
          window.speechSynthesis.speak(utter);
        } catch {
          resolve();
        }
      }),
    []
  );

  const playSentenceSequence = useCallback(
    async (
      list: string[],
      startIdx: number,
      lang: string,
      voice: VoiceName,
      currentSpeed: number,
      currentMode: ReadingMode
    ) => {
      if (list.length === 0) return;
      stopReading();
      const runId = playbackRunIdRef.current;
      setIsPlaying(true);
      setIsPaused(false);
      setErrorMsg(null);

      for (let i = startIdx; i < list.length; i++) {
        if (playbackRunIdRef.current !== runId) return;
        const sentence = list[i];
        setActiveSentenceIdx(i);
        setIsLoadingAudio(true);

        // Pre-fetch next 2 sentences in parallel for ultra-fast gapless reading
        if (i + 1 < list.length) {
          void fetchSentenceAudio(
            list[i + 1],
            lang,
            voice,
            currentSpeed,
            currentMode
          );
        }
        if (i + 2 < list.length) {
          void fetchSentenceAudio(
            list[i + 2],
            lang,
            voice,
            currentSpeed,
            currentMode
          );
        }

        const audioBase64 = await fetchSentenceAudio(
          sentence,
          lang,
          voice,
          currentSpeed,
          currentMode
        );
        if (playbackRunIdRef.current !== runId) return;
        setIsLoadingAudio(false);

        if (audioBase64) {
          await new Promise<void>((resolve) => {
            const audio = new Audio(`data:audio/wav;base64,${audioBase64}`);
            audio.muted = false;
            audio.volume = 1.0;
            audio.playbackRate = currentSpeed;
            audioRef.current = audio;
            audio.onended = () => {
              audioRef.current = null;
              resolve();
            };
            audio.onerror = () => {
              audioRef.current = null;
              resolve();
            };
            audio.play().catch(() => {
              audioRef.current = null;
              resolve();
            });
          });
        } else {
          await speakWithBrowserFallback(sentence, lang, currentSpeed);
        }
      }

      if (playbackRunIdRef.current === runId) {
        setIsPlaying(false);
        setIsPaused(false);
        setActiveSentenceIdx(null);
        onStudySessionComplete?.(profile.id, "Read Aloud study session");
      }
    },
    [
      fetchSentenceAudio,
      onStudySessionComplete,
      profile.id,
      speakWithBrowserFallback,
      stopReading,
    ]
  );

  const handleStartReading = useCallback(
    async (startIdx = 0, overrideText?: string, overrideLang?: string) => {
      const textToUse = (overrideText ?? sourceText).trim();
      const langToUse = overrideLang || readLanguage;
      if (!textToUse) {
        setErrorMsg(
          "Type, paste, speak, or scan a page photo first so Jogi Jarvis can read it aloud."
        );
        return;
      }

      setErrorMsg(null);
      setStatusMsg(null);

      let finalText = textToUse;
      if (mode !== "exact" && !overrideText) {
        setIsPreparing(true);
        try {
          const res = await fetch("/api/read/prepare", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: textToUse,
              targetLanguage: langToUse,
              mode,
              profile,
            }),
          });
          const data = (await res.json()) as { text?: string; error?: string };
          if (!res.ok || !data.text) {
            throw new Error(data.error || "Could not prepare reading text.");
          }
          finalText = data.text.trim();
          setPreparedText(finalText);
        } catch (err) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : "Could not prepare text for reading."
          );
          setIsPreparing(false);
          return;
        } finally {
          setIsPreparing(false);
        }
      }

      const list = splitIntoSentences(finalText);
      if (list.length === 0) return;
      await playSentenceSequence(
        list,
        Math.min(startIdx, list.length - 1),
        langToUse,
        voiceName,
        speed,
        mode
      );
    },
    [
      mode,
      playSentenceSequence,
      profile,
      readLanguage,
      sourceText,
      speed,
      voiceName,
    ]
  );

  // Auto-load & auto-start when triggered via voice command or "Read in Read Tab" button
  useEffect(() => {
    if (initialText) {
      setSourceText(initialText);
      setPreparedText("");
      setMode("exact");
    }
    if (autoStartSignal > 0 && autoStartSignal !== lastSignalRef.current) {
      lastSignalRef.current = autoStartSignal;
      const targetText = (initialText || sourceText).trim();
      const targetLang = initialLanguage || readLanguage;
      if (targetText) {
        const list = splitIntoSentences(targetText);
        if (list.length > 0) {
          void playSentenceSequence(
            list,
            0,
            targetLang,
            voiceName,
            speed,
            "exact"
          );
        }
      }
    }
  }, [
    autoStartSignal,
    initialLanguage,
    initialText,
    playSentenceSequence,
    readLanguage,
    sourceText,
    speed,
    voiceName,
  ]);

  const handleTogglePause = () => {
    if (!audioRef.current) return;
    if (isPaused) {
      void audioRef.current.play();
      setIsPaused(false);
    } else {
      audioRef.current.pause();
      setIsPaused(true);
    }
  };

  const handleJumpSentence = (idx: number) => {
    if (idx < 0 || idx >= sentences.length) return;
    void playSentenceSequence(
      sentences,
      idx,
      readLanguage,
      voiceName,
      speed,
      mode
    );
  };

  const processCapturedImage = useCallback(
    async (
      base64: string,
      mimeType: string,
      chosenMode: ReadingMode,
      overrideLang?: string
    ) => {
      if (!base64) {
        setErrorMsg("Could not capture image. Please try again.");
        return;
      }

      stopReading();
      setMode(chosenMode);
      setIsScanningPhoto(true);
      setErrorMsg(null);
      setSavedNoteId(null);

      const selectedLang = overrideLang ?? readLanguage;
      const targetLangLabel =
        selectedLang === "Auto-Detect"
          ? profile.preferredLanguage &&
            profile.preferredLanguage !== "Auto-Detect"
            ? profile.preferredLanguage
            : "English"
          : selectedLang;

      setStatusMsg(
        chosenMode === "exact"
          ? "Reading text directly from camera..."
          : chosenMode === "translate"
            ? `Reading & translating into ${targetLangLabel}...`
            : `Reading, translating & explaining simply in ${targetLangLabel}...`
      );

      try {
        const res = await fetch("/api/read/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: base64,
            imageMimeType: mimeType || "image/jpeg",
            targetLanguage: selectedLang,
            mode: chosenMode,
            includeOriginal: chosenMode !== "exact",
            profile,
          }),
        });
        const data = (await res.json()) as {
          text?: string;
          originalText?: string;
          languageUsed?: string;
          error?: string;
        };
        if (!res.ok || !data.text) {
          throw new Error(
            data.error || "Could not extract text from the camera image."
          );
        }

        const resultText = data.text.trim();
        const original = (data.originalText || "").trim();
        const spokenLang =
          data.languageUsed ||
          (chosenMode === "exact" ? selectedLang : targetLangLabel);

        if (chosenMode === "exact") {
          setSourceText(resultText);
          setPreparedText("");
          setStatusMsg("Camera text ready! Reading aloud now...");
        } else {
          setSourceText(original || resultText);
          setPreparedText(resultText);
          setStatusMsg(
            chosenMode === "translate"
              ? `Translated into ${spokenLang}! Reading aloud now...`
              : `Translated & explained in ${spokenLang}! Reading aloud now...`
          );
        }

        const list = splitIntoSentences(resultText);
        if (list.length > 0) {
          void playSentenceSequence(
            list,
            0,
            spokenLang,
            voiceName,
            speed,
            chosenMode
          );
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : "Could not read camera photo."
        );
        setStatusMsg(null);
      } finally {
        setIsScanningPhoto(false);
      }
    },
    [playSentenceSequence, profile, readLanguage, speed, stopReading, voiceName]
  );

  const handleCaptureCameraFrame = useCallback(
    async (chosenMode: ReadingMode, overrideLang?: string) => {
      const video = cameraVideoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        setCameraError(
          "Camera is still focusing. Wait a moment or tap 'Use Device Camera' below."
        );
        return;
      }

      // Crop center region when using digital zoom so small textbook print is captured at full native resolution
      const useDigitalCrop = !cameraZoomRange.hardware && cameraZoom > 1;
      const srcWidth = useDigitalCrop
        ? video.videoWidth / cameraZoom
        : video.videoWidth;
      const srcHeight = useDigitalCrop
        ? video.videoHeight / cameraZoom
        : video.videoHeight;
      const srcX = (video.videoWidth - srcWidth) / 2;
      const srcY = (video.videoHeight - srcHeight) / 2;

      // 1024px @ 0.76 JPEG keeps text razor-sharp while uploading 3-4x faster for instant camera reading
      const maxDim = 1024;
      const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(srcWidth * scale));
      canvas.height = Math.max(1, Math.round(srcHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        setCameraError("Could not capture camera frame.");
        return;
      }

      ctx.drawImage(
        video,
        srcX,
        srcY,
        srcWidth,
        srcHeight,
        0,
        0,
        canvas.width,
        canvas.height
      );
      const dataUrl = canvas.toDataURL("image/jpeg", 0.76);
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";

      // Keep camera open so user can read, translate, listen, and point at the next page continuously
      await processCapturedImage(base64, "image/jpeg", chosenMode, overrideLang);
    },
    [cameraZoom, cameraZoomRange.hardware, processCapturedImage]
  );

  const handleCameraLanguageChange = useCallback(
    async (newLang: string) => {
      setReadLanguage(newLang);
      onChangeLanguage(newLang);
      setPreparedText("");

      // If text is already captured on the open camera screen, immediately re-read/translate in the newly chosen language
      const existingText = sourceText.trim();
      if (!cameraOpen || !existingText || isScanningPhoto || isPreparing) {
        return;
      }

      const effectiveMode: ReadingMode =
        mode === "exact" && newLang !== "Auto-Detect" ? "translate" : mode;
      setMode(effectiveMode);
      stopReading();

      if (effectiveMode === "exact") {
        const list = splitIntoSentences(existingText);
        if (list.length > 0) {
          void playSentenceSequence(
            list,
            0,
            newLang,
            voiceName,
            speed,
            "exact"
          );
        }
        return;
      }

      setIsPreparing(true);
      setErrorMsg(null);
      setStatusMsg(
        effectiveMode === "translate"
          ? `Translating into ${newLang}...`
          : `Translating & explaining in ${newLang}...`
      );
      try {
        const res = await fetch("/api/read/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: existingText,
            targetLanguage: newLang,
            mode: effectiveMode,
            profile,
          }),
        });
        const data = (await res.json()) as {
          text?: string;
          languageUsed?: string;
          error?: string;
        };
        if (!res.ok || !data.text) {
          throw new Error(data.error || "Could not translate camera text.");
        }
        const finalText = data.text.trim();
        const spokenLang = data.languageUsed || newLang;
        setPreparedText(finalText);
        setStatusMsg(
          effectiveMode === "translate"
            ? `Translated into ${spokenLang}! Reading aloud now...`
            : `Translated & explained in ${spokenLang}! Reading aloud now...`
        );
        const list = splitIntoSentences(finalText);
        if (list.length > 0) {
          void playSentenceSequence(
            list,
            0,
            spokenLang,
            voiceName,
            speed,
            effectiveMode
          );
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Could not translate into the selected language."
        );
        setStatusMsg(null);
      } finally {
        setIsPreparing(false);
      }
    },
    [
      cameraOpen,
      isPreparing,
      isScanningPhoto,
      mode,
      onChangeLanguage,
      playSentenceSequence,
      profile,
      sourceText,
      speed,
      stopReading,
      voiceName,
    ]
  );

  const handleScanBookPhoto = async (
    file: File | undefined,
    overrideMode?: ReadingMode
  ) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setErrorMsg("Please choose a photo of a textbook, notebook, or page.");
      return;
    }

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(new Error("Could not read photo file."));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
      await processCapturedImage(base64, file.type, overrideMode ?? mode);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not scan book photo."
      );
      setStatusMsg(null);
    }
  };

  const handleToggleDictation = async () => {
    setErrorMsg(null);
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
    }

    stopReading();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "audio/mp4";

      const farField = createFarFieldRecorderStream(stream);
      const recorder = new MediaRecorder(farField ? farField.stream : stream, {
        mimeType,
      });
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        farField?.cleanup();
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 120) return;

        setIsTranscribing(true);
        try {
          const audioBase64 = await blobToBase64(blob);
          const cleanMime = mimeType.split(";")[0];
          const res = await fetch("/api/transcribe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ audioBase64, mimeType: cleanMime }),
          });
          const data = (await res.json()) as {
            transcript?: string;
            error?: string;
          };
          if (!res.ok || !data.transcript?.trim()) {
            throw new Error(data.error || "Could not transcribe voice.");
          }
          const spoken = data.transcript.trim();
          setSourceText((prev) => (prev ? `${prev}\n${spoken}` : spoken));
          setPreparedText("");
          setStatusMsg("Voice text added! Tap Read Aloud to listen.");
        } catch (err) {
          setErrorMsg(
            err instanceof Error ? err.message : "Voice dictation failed."
          );
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      setErrorMsg("Allow microphone access to dictate text for reading.");
    }
  };

  const handleLoadNote = (noteId: string) => {
    const note = notes.find((n) => n.id === noteId);
    if (!note) return;
    stopReading();
    const combined = [
      `${note.title}.`,
      note.summary,
      ...note.keyPoints,
      ...note.definitions.map((d) => `${d.term}: ${d.meaning}.`),
      note.teacherTip ? `Teacher Tip: ${note.teacherTip}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    setSourceText(combined);
    setPreparedText("");
    setMode("exact");
    setStatusMsg(`Loaded "${note.title}" — ready to read aloud.`);
  };

  const handleSaveAsStudyNote = async () => {
    const contentToSave = activeText.trim();
    if (!contentToSave || isSavingNote) return;
    setIsSavingNote(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/notes/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: contentToSave,
          profile,
          subject: profile.role === "parent" ? "Personal" : "General",
          language: readLanguage,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.note) {
        throw new Error(data.error || "Could not create study note.");
      }
      const now = new Date().toISOString();
      const created: StudyNote = {
        id: `note-read-${Date.now()}`,
        profileId: profile.id,
        profileName: profile.name,
        title: data.note.title || "Reading Study Note",
        subject: data.note.subject || "General",
        summary: data.note.summary || "",
        keyPoints: Array.isArray(data.note.keyPoints)
          ? data.note.keyPoints
          : [],
        definitions: Array.isArray(data.note.definitions)
          ? data.note.definitions
          : [],
        practiceQuestions: Array.isArray(data.note.practiceQuestions)
          ? data.note.practiceQuestions
          : [],
        teacherTip: data.note.teacherTip || "",
        createdAt: now,
        updatedAt: now,
        sourceMode: "topic",
      };
      onSaveNote(created);
      setSavedNoteId(created.id);
      setStatusMsg(`Saved "${created.title}" to Study Notes.`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not save study note."
      );
    } finally {
      setIsSavingNote(false);
    }
  };

  return (
    <div className="min-h-[calc(100dvh-7rem)] md:min-h-[calc(100dvh-4rem)] bg-[#F8FAFC] px-3.5 sm:px-8 pt-4 sm:pt-6 pb-20 md:pb-8">
      <div className="max-w-4xl mx-auto space-y-4 sm:space-y-5">
        {/* Header Bar */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <ProfileAvatar profile={profile} size="md" />
            <div className="min-w-0">
              <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900 truncate">
                {profile.name}&apos;s Read Aloud Studio
              </h1>
              <p className="text-xs sm:text-sm text-slate-500">
                Listen to any text, textbook photo, or study note in any
                language with sentence highlighting
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <LanguagePicker
              compact
              value={readLanguage}
              onChange={(lang) => {
                setReadLanguage(lang);
                onChangeLanguage(lang);
                setPreparedText("");
              }}
            />

            <select
              aria-label="Reading voice"
              value={voiceName}
              onChange={(e) => setVoiceName(e.target.value as VoiceName)}
              className="h-8 px-2.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-500"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>
                  Voice: {v.label}
                </option>
              ))}
            </select>

            <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
              {[
                { label: "0.75x", val: 0.75 },
                { label: "1.0x", val: 1.0 },
                { label: "1.25x", val: 1.25 },
              ].map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => {
                    setSpeed(opt.val);
                    if (audioRef.current) {
                      audioRef.current.playbackRate = opt.val;
                    }
                  }}
                  className={`px-2 py-1 rounded transition-colors ${
                    Math.abs(speed - opt.val) < 0.1
                      ? "bg-blue-700 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Reading Mode Selector + Quick Input Sources */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {
                    id: "exact",
                    label: "Read Exact Text",
                    icon: Volume2,
                  },
                  {
                    id: "translate",
                    label:
                      readLanguage === "Auto-Detect"
                        ? "Translate & Read"
                        : `Translate & Read (${readLanguage})`,
                    icon: Languages,
                  },
                  {
                    id: "explain",
                    label: "Read & Explain Simply",
                    icon: Sparkles,
                  },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = mode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setMode(item.id);
                      setPreparedText("");
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? "bg-blue-700 text-white border-blue-700"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void handleScanBookPhoto(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <input
                ref={cameraCaptureInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  e.target.value = "";
                  if (picked) {
                    void handleScanBookPhoto(picked);
                  }
                }}
              />

              <button
                type="button"
                disabled={isScanningPhoto}
                onClick={() => {
                  stopReading();
                  setErrorMsg(null);
                  setCameraOpen(true);
                }}
                title="Open live camera to read directly or translate & understand any book, sign, or document"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {isScanningPhoto ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Camera className="h-3.5 w-3.5" />
                )}
                <span>
                  {isScanningPhoto ? "Reading Camera..." : "Camera Read"}
                </span>
              </button>

              <button
                type="button"
                disabled={isScanningPhoto}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-blue-50 text-slate-800 hover:text-blue-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {isScanningPhoto ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5 text-blue-700" />
                )}
                <span>
                  {isScanningPhoto ? "Scanning Page..." : "Scan Book Photo"}
                </span>
              </button>

              <button
                type="button"
                disabled={isTranscribing}
                onClick={() => void handleToggleDictation()}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                  isRecording
                    ? "bg-red-600 text-white hover:bg-red-700"
                    : "bg-slate-100 hover:bg-slate-200 text-slate-800"
                }`}
              >
                {isTranscribing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isRecording ? (
                  <Square className="h-3.5 w-3.5 fill-white" />
                ) : (
                  <Mic className="h-3.5 w-3.5 text-blue-700" />
                )}
                <span>
                  {isTranscribing
                    ? "Transcribing..."
                    : isRecording
                      ? "Stop Dictation"
                      : "Speak Text"}
                </span>
              </button>

              <StudyMediaQuickButtons
                compact
                onOpen={(targetMode) => {
                  const raw = (preparedText || sourceText).trim();
                  const firstLine = raw.split(/\n+/)[0] || "";
                  const snippet = firstLine
                    .replace(/[#*_`]/g, "")
                    .trim()
                    .slice(0, 120);
                  setMediaStudio({
                    isOpen: true,
                    mode: targetMode,
                    prompt: snippet,
                    autoRun: Boolean(snippet),
                  });
                }}
              />

              {notes.length > 0 && (
                <select
                  aria-label="Load saved study note"
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) {
                      handleLoadNote(e.target.value);
                      e.target.value = "";
                    }
                  }}
                  className="h-8 max-w-[190px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:border-blue-500"
                >
                  <option value="" disabled>
                    Load Study Note...
                  </option>
                  {notes.slice(0, 20).map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title} ({n.profileName})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-800">
              {errorMsg}
            </div>
          )}

          {statusMsg && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-medium text-emerald-900 flex items-center justify-between gap-2">
              <span>{statusMsg}</span>
              {savedNoteId && (
                <button
                  type="button"
                  onClick={() => onOpenNote(savedNoteId)}
                  className="font-semibold underline text-emerald-800 hover:text-emerald-950 whitespace-nowrap"
                >
                  Open Study Note
                </button>
              )}
            </div>
          )}

          {/* Text Input Area */}
          <div className="space-y-2">
            <textarea
              rows={5}
              value={sourceText}
              onChange={(e) => {
                setSourceText(e.target.value);
                setPreparedText("");
                setSavedNoteId(null);
              }}
              placeholder="Paste or type any paragraph, chapter, question, or story in English, Odia, Hindi, or any language — or tap 'Scan Book Photo' above..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-blue-500 focus:outline-none p-4 text-sm sm:text-base text-slate-900 leading-relaxed resize-y"
            />

            {!sourceText.trim() && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-xs font-medium text-slate-500">
                  Quick practice samples:
                </span>
                {SAMPLE_PASSAGES.map((sample) => (
                  <button
                    key={sample.label}
                    type="button"
                    onClick={() => {
                      setSourceText(sample.text);
                      setReadLanguage(sample.language);
                      setPreparedText("");
                    }}
                    className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-blue-50 text-xs font-medium text-slate-700 hover:text-blue-800 transition-colors"
                  >
                    {sample.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Primary Read Aloud Transport Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              {!isPlaying ? (
                <button
                  type="button"
                  disabled={
                    !sourceText.trim() || isPreparing || isScanningPhoto
                  }
                  onClick={() => void handleStartReading(0)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-40 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  {isPreparing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4 fill-white" />
                  )}
                  <span>
                    {isPreparing
                      ? "Preparing text..."
                      : mode === "exact"
                        ? "Read Aloud"
                        : mode === "translate"
                          ? "Translate & Read Aloud"
                          : "Explain & Read Aloud"}
                  </span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleTogglePause}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    {isLoadingAudio ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isPaused ? (
                      <Play className="h-4 w-4 fill-white" />
                    ) : (
                      <Pause className="h-4 w-4" />
                    )}
                    <span>
                      {isLoadingAudio
                        ? "Speaking..."
                        : isPaused
                          ? "Resume"
                          : "Pause"}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={
                      activeSentenceIdx === null || activeSentenceIdx <= 0
                    }
                    onClick={() =>
                      handleJumpSentence((activeSentenceIdx ?? 1) - 1)
                    }
                    aria-label="Previous sentence"
                    className="h-10 w-10 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-700"
                  >
                    <SkipBack className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    disabled={
                      activeSentenceIdx === null ||
                      activeSentenceIdx >= sentences.length - 1
                    }
                    onClick={() =>
                      handleJumpSentence((activeSentenceIdx ?? 0) + 1)
                    }
                    aria-label="Next sentence"
                    className="h-10 w-10 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-700"
                  >
                    <SkipForward className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    onClick={stopReading}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    <Square className="h-3.5 w-3.5 fill-red-700" />
                    <span>Stop</span>
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              {activeText.trim() && (
                <button
                  type="button"
                  disabled={isSavingNote}
                  onClick={() => void handleSaveAsStudyNote()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {isSavingNote ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                  ) : savedNoteId ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <BookMarked className="h-3.5 w-3.5 text-blue-700" />
                  )}
                  <span>
                    {savedNoteId ? "Saved to Notes" : "Save Study Note"}
                  </span>
                </button>
              )}

              {sourceText.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    stopReading();
                    setSourceText("");
                    setPreparedText("");
                    setSavedNoteId(null);
                    setStatusMsg(null);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg text-xs font-medium text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Interactive Follow-Along Highlighted Reader */}
        {sentences.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-blue-700" />
                <h2 className="text-sm font-semibold text-slate-900">
                  Follow-Along Reader
                </h2>
              </div>
              <span className="text-xs text-slate-500">
                Tap any sentence to hear it spoken
              </span>
            </div>

            <div className="space-y-1.5 text-base sm:text-lg leading-relaxed text-slate-800">
              {sentences.map((sentence, idx) => {
                const isCurrent = activeSentenceIdx === idx;
                return (
                  <button
                    key={`${idx}-${sentence.slice(0, 18)}`}
                    type="button"
                    onClick={() => handleJumpSentence(idx)}
                    className={`block w-full text-left px-3 py-2 rounded-xl transition-colors ${
                      isCurrent
                        ? "bg-blue-50 text-blue-950 font-medium ring-1 ring-blue-300"
                        : "hover:bg-slate-50 text-slate-800"
                    }`}
                  >
                    <span className="inline-block w-6 text-xs font-mono text-slate-400 mr-1 select-none">
                      {idx + 1}.
                    </span>
                    {sentence}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Live Open Camera Direct Read, Translate & Speak Mode */}
      {cameraOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Live Camera Direct Read and Translate"
          className="fixed inset-0 z-50 bg-slate-950/92 backdrop-blur-xs flex items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full h-dvh sm:h-[90dvh] sm:max-h-[840px] sm:max-w-5xl sm:rounded-2xl bg-slate-950 border-0 sm:border sm:border-slate-800 overflow-hidden flex flex-col shadow-2xl">
            {/* Camera Header with Language Selection, Speed, Flip & Close */}
            <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Camera className="h-4 w-4 text-blue-400 shrink-0" />
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-white truncate">
                    Live Camera Read &amp; Translate
                  </h2>
                  <p className="hidden sm:block text-[11px] text-slate-400 truncate">
                    Camera stays open — point, select language, read &amp; hear
                    directly
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <LanguagePicker
                  compact
                  value={readLanguage}
                  onChange={(lang) => {
                    void handleCameraLanguageChange(lang);
                  }}
                />

                <div className="hidden md:inline-flex items-center rounded-lg border border-slate-700 bg-slate-800 p-0.5 text-[11px] font-semibold">
                  {[
                    { label: "0.75x", val: 0.75 },
                    { label: "1.0x", val: 1.0 },
                    { label: "1.25x", val: 1.25 },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => {
                        setSpeed(opt.val);
                        if (audioRef.current) {
                          audioRef.current.playbackRate = opt.val;
                        }
                      }}
                      className={`px-2 py-1 rounded transition-colors ${
                        Math.abs(speed - opt.val) < 0.1
                          ? "bg-blue-600 text-white"
                          : "text-slate-300 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setCameraFacing((prev) =>
                      prev === "environment" ? "user" : "environment"
                    )
                  }
                  title="Switch front or back camera"
                  aria-label="Switch camera"
                  className="h-9 w-9 inline-flex items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={closeCamera}
                  aria-label="Close camera"
                  className="h-9 w-9 inline-flex items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Split Open-Camera Body: Live Viewfinder + Live Shown & Spoken Result Panel */}
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
              {/* Left / Top: Live Camera Viewfinder + Direct Action Buttons */}
              <div className="flex flex-col lg:w-[54%] bg-black min-h-0 shrink-0 lg:shrink">
                <div className="relative h-[34dvh] sm:h-[38dvh] lg:h-auto lg:flex-1 bg-black flex items-center justify-center overflow-hidden">
                  <video
                    ref={cameraVideoRef}
                    autoPlay
                    playsInline
                    muted
                    style={
                      !cameraZoomRange.hardware && cameraZoom > 1
                        ? { transform: `scale(${cameraZoom})` }
                        : undefined
                    }
                    className="w-full h-full object-cover origin-center transition-transform duration-100"
                  />

                  {/* Subtle page framing corners */}
                  {!cameraError && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-4 sm:inset-7 border border-white/25 rounded-2xl"
                    >
                      <span className="absolute -top-0.5 -left-0.5 h-5 w-5 sm:h-6 sm:w-6 border-t-2 border-l-2 border-blue-400 rounded-tl-xl" />
                      <span className="absolute -top-0.5 -right-0.5 h-5 w-5 sm:h-6 sm:w-6 border-t-2 border-r-2 border-blue-400 rounded-tr-xl" />
                      <span className="absolute -bottom-0.5 -left-0.5 h-5 w-5 sm:h-6 sm:w-6 border-b-2 border-l-2 border-blue-400 rounded-bl-xl" />
                      <span className="absolute -bottom-0.5 -right-0.5 h-5 w-5 sm:h-6 sm:w-6 border-b-2 border-r-2 border-blue-400 rounded-br-xl" />
                    </div>
                  )}

                  {!cameraError &&
                    !cameraStarting &&
                    cameraZoom > cameraZoomRange.min + 0.01 && (
                      <div className="pointer-events-none absolute top-3 right-3 px-2 py-0.5 rounded-md bg-slate-950/80 border border-slate-700/80 text-[11px] font-mono font-semibold text-blue-300 shadow">
                        {cameraZoom.toFixed(1)}x
                      </div>
                    )}

                  {(isScanningPhoto || isPreparing) && !cameraError && (
                    <div className="absolute top-3 left-3 right-3 flex justify-center pointer-events-none">
                      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-950/85 border border-blue-400/50 text-xs font-semibold text-white shadow-lg">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
                        <span className="truncate">
                          {statusMsg || "Reading camera view..."}
                        </span>
                      </div>
                    </div>
                  )}

                  {cameraStarting && (
                    <div className="absolute inset-0 bg-slate-950/75 flex flex-col items-center justify-center gap-2 text-slate-200 text-xs font-medium">
                      <Loader2 className="h-6 w-6 animate-spin text-blue-400" />
                      <span>Starting live camera...</span>
                    </div>
                  )}

                  {cameraError && (
                    <div className="absolute inset-0 bg-slate-950/90 p-5 flex flex-col items-center justify-center text-center gap-3">
                      <p className="text-xs sm:text-sm text-slate-200 max-w-sm leading-relaxed">
                        {cameraError}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => void startCameraStream(cameraFacing)}
                          className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold min-h-[40px]"
                        >
                          Retry Live Camera
                        </button>
                        <button
                          type="button"
                          onClick={() => cameraCaptureInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-600 text-white text-xs font-semibold min-h-[40px]"
                        >
                          <Camera className="h-4 w-4" />
                          <span>Use Device Camera</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Direct On-Camera Action Dock */}
                <div className="p-2.5 sm:p-3.5 bg-slate-900 border-t border-slate-800 space-y-2 shrink-0">
                  {!cameraError && (
                    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-950/75 border border-slate-800">
                      <button
                        type="button"
                        disabled={
                          cameraStarting || cameraZoom <= cameraZoomRange.min
                        }
                        onClick={() =>
                          void handleCameraZoomChange(cameraZoom - 0.25)
                        }
                        aria-label="Zoom out camera"
                        title="Zoom out"
                        className="h-7 w-7 inline-flex items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 transition-colors shrink-0"
                      >
                        <ZoomOut className="h-3.5 w-3.5" />
                      </button>

                      <input
                        type="range"
                        aria-label="Camera zoom level"
                        min={cameraZoomRange.min}
                        max={cameraZoomRange.max}
                        step={cameraZoomRange.step}
                        value={cameraZoom}
                        disabled={cameraStarting}
                        onChange={(e) =>
                          void handleCameraZoomChange(
                            parseFloat(e.target.value)
                          )
                        }
                        className="flex-1 h-1.5 rounded-lg appearance-none bg-slate-700 accent-blue-500 cursor-pointer disabled:opacity-40"
                      />

                      <button
                        type="button"
                        disabled={
                          cameraStarting || cameraZoom >= cameraZoomRange.max
                        }
                        onClick={() =>
                          void handleCameraZoomChange(cameraZoom + 0.25)
                        }
                        aria-label="Zoom in camera"
                        title="Zoom in"
                        className="h-7 w-7 inline-flex items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 transition-colors shrink-0"
                      >
                        <ZoomIn className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={
                          cameraStarting ||
                          cameraZoom <= cameraZoomRange.min + 0.01
                        }
                        onClick={() =>
                          void handleCameraZoomChange(cameraZoomRange.min)
                        }
                        title="Reset zoom to 1.0x"
                        className="min-w-[42px] px-1.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-[11px] font-mono font-semibold text-blue-300 text-center transition-colors shrink-0"
                      >
                        {cameraZoom.toFixed(1)}x
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                    <button
                      type="button"
                      disabled={
                        cameraStarting ||
                        isScanningPhoto ||
                        Boolean(cameraError)
                      }
                      onClick={() => void handleCaptureCameraFrame("exact")}
                      className={`inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2.5 rounded-xl disabled:opacity-40 text-xs sm:text-sm font-semibold min-h-[44px] transition-colors ${
                        mode === "exact" && sentences.length > 0
                          ? "bg-white text-slate-950 ring-2 ring-blue-400"
                          : "bg-white hover:bg-slate-100 text-slate-950"
                      }`}
                    >
                      <Volume2 className="h-4 w-4 text-blue-700 shrink-0" />
                      <span className="truncate">Read Direct</span>
                    </button>

                    <button
                      type="button"
                      disabled={
                        cameraStarting ||
                        isScanningPhoto ||
                        Boolean(cameraError)
                      }
                      onClick={() => void handleCaptureCameraFrame("translate")}
                      className={`inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2.5 rounded-xl disabled:opacity-40 text-white text-xs sm:text-sm font-semibold min-h-[44px] transition-colors ${
                        mode === "translate" && sentences.length > 0
                          ? "bg-blue-600 ring-2 ring-blue-300"
                          : "bg-blue-600 hover:bg-blue-500"
                      }`}
                    >
                      <Languages className="h-4 w-4 shrink-0" />
                      <span className="truncate">
                        {readLanguage === "Auto-Detect"
                          ? `Translate (${
                              profile.preferredLanguage &&
                              profile.preferredLanguage !== "Auto-Detect"
                                ? profile.preferredLanguage
                                : "English"
                            })`
                          : `To ${readLanguage}`}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={
                        cameraStarting ||
                        isScanningPhoto ||
                        Boolean(cameraError)
                      }
                      onClick={() => void handleCaptureCameraFrame("explain")}
                      title="Read camera text, translate into your chosen language, and explain fast"
                      className={`inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2.5 rounded-xl disabled:opacity-40 text-white text-xs sm:text-sm font-semibold min-h-[44px] transition-colors ${
                        mode === "explain" && sentences.length > 0
                          ? "bg-emerald-600 ring-2 ring-emerald-300"
                          : "bg-emerald-600 hover:bg-emerald-500"
                      }`}
                    >
                      <Sparkles className="h-4 w-4 shrink-0" />
                      <span className="truncate">Fast Explain</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="truncate">
                      Point &amp; tap anytime — camera stays open while reading
                      aloud.
                    </span>
                    <button
                      type="button"
                      onClick={() => cameraCaptureInputRef.current?.click()}
                      className="text-blue-400 hover:text-blue-300 font-semibold whitespace-nowrap shrink-0"
                    >
                      Device Camera
                    </button>
                  </div>
                </div>
              </div>

              {/* Right / Bottom: Live Shown & Spoken Result Panel right inside Open Camera Mode */}
              <div className="flex-1 lg:w-[46%] min-h-0 bg-slate-950 border-t lg:border-t-0 lg:border-l border-slate-800 flex flex-col">
                {/* On-Camera Playback & Status Bar */}
                <div className="px-3.5 py-2.5 bg-slate-900/80 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-white truncate">
                      {mode === "exact"
                        ? "Camera Direct Read"
                        : mode === "translate"
                          ? `Camera Translation · ${
                              readLanguage === "Auto-Detect"
                                ? profile.preferredLanguage &&
                                  profile.preferredLanguage !== "Auto-Detect"
                                  ? profile.preferredLanguage
                                  : "English"
                                : readLanguage
                            }`
                          : `Translate & Understand · ${
                              readLanguage === "Auto-Detect"
                                ? profile.preferredLanguage &&
                                  profile.preferredLanguage !== "Auto-Detect"
                                  ? profile.preferredLanguage
                                  : "English"
                                : readLanguage
                            }`}
                    </p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {errorMsg
                        ? errorMsg
                        : statusMsg ||
                          "Tap any sentence below to hear it again"}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {sentences.length > 0 && !isPlaying && (
                      <button
                        type="button"
                        disabled={isScanningPhoto || isPreparing}
                        onClick={() =>
                          void playSentenceSequence(
                            sentences,
                            0,
                            readLanguage === "Auto-Detect" && mode !== "exact"
                              ? profile.preferredLanguage &&
                                profile.preferredLanguage !== "Auto-Detect"
                                ? profile.preferredLanguage
                                : "English"
                              : readLanguage,
                            voiceName,
                            speed,
                            mode
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold min-h-[34px]"
                      >
                        <Play className="h-3.5 w-3.5 fill-white" />
                        <span>Speak</span>
                      </button>
                    )}

                    {isPlaying && (
                      <>
                        <button
                          type="button"
                          onClick={handleTogglePause}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold min-h-[34px]"
                        >
                          {isLoadingAudio ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : isPaused ? (
                            <Play className="h-3.5 w-3.5 fill-white" />
                          ) : (
                            <Pause className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {isLoadingAudio
                              ? "Speaking"
                              : isPaused
                                ? "Resume"
                                : "Pause"}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={stopReading}
                          aria-label="Stop speaking"
                          className="h-[34px] w-[34px] inline-flex items-center justify-center rounded-lg bg-red-600/20 hover:bg-red-600/35 border border-red-500/40 text-red-300"
                        >
                          <Square className="h-3.5 w-3.5 fill-current" />
                        </button>
                      </>
                    )}

                    {activeText.trim() && (
                      <button
                        type="button"
                        disabled={isSavingNote}
                        onClick={() => void handleSaveAsStudyNote()}
                        title="Save to Study Notes"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold min-h-[34px] disabled:opacity-50"
                      >
                        {isSavingNote ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : savedNoteId ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <BookMarked className="h-3.5 w-3.5 text-blue-400" />
                        )}
                        <span className="hidden sm:inline">
                          {savedNoteId ? "Saved" : "Save"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Live Highlighted Sentences & Original Text right inside Open Camera */}
                <div className="flex-1 overflow-y-auto p-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-2.5">
                  {errorMsg && (
                    <div className="rounded-xl bg-red-950/60 border border-red-500/40 px-3 py-2 text-xs text-red-200">
                      {errorMsg}
                    </div>
                  )}

                  {sentences.length === 0 ? (
                    <div className="h-full min-h-[120px] flex flex-col items-center justify-center text-center px-4 py-6 space-y-2">
                      <BookOpen className="h-6 w-6 text-blue-400/80" />
                      <p className="text-sm font-semibold text-slate-200">
                        Ready to read directly on camera
                      </p>
                      <p className="text-xs text-slate-400 max-w-xs leading-relaxed">
                        Choose your language at the top, point at any book,
                        sign, or page, and tap{" "}
                        <strong className="text-slate-200">Read Direct</strong>,{" "}
                        <strong className="text-slate-200">Translate</strong>,
                        or{" "}
                        <strong className="text-slate-200">Understand</strong>.
                        Text appears and speaks live right here.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="space-y-1.5">
                        {sentences.map((sentence, idx) => {
                          const isCurrent = activeSentenceIdx === idx;
                          return (
                            <button
                              key={`cam-${idx}-${sentence.slice(0, 18)}`}
                              type="button"
                              onClick={() => handleJumpSentence(idx)}
                              className={`block w-full text-left px-3 py-2 rounded-xl text-sm sm:text-base leading-relaxed transition-colors ${
                                isCurrent
                                  ? "bg-blue-600/25 text-white font-medium ring-1 ring-blue-400"
                                  : "bg-slate-900/70 hover:bg-slate-800/90 text-slate-200"
                              }`}
                            >
                              <span className="inline-block w-5 text-[11px] font-mono text-slate-400 mr-1 select-none">
                                {idx + 1}.
                              </span>
                              {sentence}
                            </button>
                          );
                        })}
                      </div>

                      {mode !== "exact" &&
                        sourceText.trim() &&
                        preparedText.trim() &&
                        sourceText.trim() !== preparedText.trim() && (
                          <details className="rounded-xl bg-slate-900/80 border border-slate-800 px-3 py-2 text-xs text-slate-300">
                            <summary className="cursor-pointer font-semibold text-slate-400 hover:text-slate-200 select-none">
                              Original text seen by camera
                            </summary>
                            <p className="mt-2 text-slate-300 leading-relaxed whitespace-pre-wrap">
                              {sourceText}
                            </p>
                          </details>
                        )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <StudyMediaStudioModal
        isOpen={mediaStudio.isOpen}
        initialMode={mediaStudio.mode}
        initialPrompt={mediaStudio.prompt}
        autoRun={mediaStudio.autoRun}
        profile={profile}
        language={readLanguage}
        contextLabel="Read Aloud Studio"
        onClose={() =>
          setMediaStudio((prev) => ({ ...prev, isOpen: false }))
        }
      />
    </div>
  );
}

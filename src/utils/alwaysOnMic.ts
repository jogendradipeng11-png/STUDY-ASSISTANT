export interface AlwaysOnUtterance {
  audioBase64: string;
  mimeType: "audio/wav";
  durationMs: number;
}

export interface AlwaysOnMicOptions {
  /** Milliseconds of silence after speech before firing onUtterance (default: 720ms) */
  silenceMs?: number;
  /** Maximum length of a single utterance before auto-flushing (default: 16000ms) */
  maxUtteranceMs?: number;
  /** Minimum speech duration required to avoid sending tiny clicks/coughs (default: 240ms) */
  minSpeechMs?: number;
  /** Rolling pre-roll buffer duration in ms so the first syllable is never clipped (default: 550ms) */
  preRollMs?: number;
  /** Base RMS threshold for speech onset (default: 0.017) */
  baseThreshold?: number;
  /** Enable extra sensitivity + automatic gain normalization for quiet/soft voices ("slow sound") */
  softVoiceBoost?: boolean;
  /** Optional already-open MediaStream to adopt seamlessly without toggling hardware mic */
  existingStream?: MediaStream | null;
  /** Called smoothly with normalized 0..1 audio level for waveform visualization */
  onLevel?: (level: number) => void;
  /** Called when speech starts being captured */
  onSpeechStart?: () => void;
  /** Called immediately when the user speaks over Jarvis during barge-in mode so playback stops mid-sentence */
  onBargeIn?: () => void;
  /** Called when a complete spoken utterance is ready */
  onUtterance: (utterance: AlwaysOnUtterance) => void;
  /** Called if microphone cannot be acquired */
  onError?: (message: string) => void;
}

const TARGET_SAMPLE_RATE = 16000;

function downsampleFloat32ToInt16(
  input: Float32Array,
  inputRate: number,
  outputRate: number
): Int16Array {
  if (inputRate === outputRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = inputRate / outputRate;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;

  while (offsetResult < newLength) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i += 1) {
      accum += input[i];
      count += 1;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }

  return out;
}

export interface FarFieldBoostState {
  smoothedGain: number;
  noiseFloor: number;
}

export function createFarFieldBoostState(): FarFieldBoostState {
  return {
    smoothedGain: 1.6,
    noiseFloor: 0.0018,
  };
}

/**
 * Real-time far-field & low-voice adaptive pre-amp for live WebSocket streams.
 * Cleanly lifts distant (3-5m) and whispered voices (rms as low as 0.0012)
 * up to 6.2x toward clear speech level while soft-limiting loud close speech
 * so fast/loud speakers never clip or distort.
 */
export function boostFarFieldFrame(
  channel: Float32Array,
  state: FarFieldBoostState
): { boosted: Float32Array; rms: number; level: number } {
  let sum = 0;
  for (let i = 0; i < channel.length; i += 1) {
    sum += channel[i] * channel[i];
  }
  const rms = Math.sqrt(sum / channel.length);

  // Slowly track ambient room noise floor when quiet
  if (rms < 0.014) {
    state.noiseFloor = Math.max(
      0.0008,
      Math.min(0.012, state.noiseFloor * 0.96 + rms * 0.04)
    );
  }

  // Amplify distant/soft speech up to 6.2x when above room floor, tame very loud close speech
  let targetGain = 1.0;
  const speechFloor = Math.max(0.0012, state.noiseFloor * 1.45);
  if (rms > speechFloor && rms < 0.095) {
    targetGain = Math.min(6.2, 0.115 / rms);
  } else if (rms >= 0.24) {
    targetGain = Math.max(0.65, 0.22 / rms);
  } else if (rms <= speechFloor) {
    // Keep moderate gentle gain in quiet rooms so soft syllable onset is never missed
    targetGain = 1.6;
  }

  // Fast attack for quiet voices, smooth release to avoid pumping
  const alpha = targetGain > state.smoothedGain ? 0.35 : 0.22;
  state.smoothedGain = state.smoothedGain * (1 - alpha) + targetGain * alpha;

  const boosted = new Float32Array(channel.length);
  for (let i = 0; i < channel.length; i += 1) {
    const v = channel[i] * state.smoothedGain;
    // Soft-knee limiter above 0.90 prevents harsh digital clipping
    boosted[i] =
      v > 0.9
        ? 0.9 + (v - 0.9) * 0.12
        : v < -0.9
          ? -0.9 + (v + 0.9) * 0.12
          : v;
  }

  return {
    boosted,
    rms,
    level: Math.min(1, rms * state.smoothedGain * 4.2),
  };
}

/**
 * Routes a raw microphone MediaStream through an 85Hz room-hum high-pass filter,
 * far-field vocal gain boost, and smooth dynamics compressor so MediaRecorder captures
 * distant and whispered speech clearly without clipping close speech.
 */
export function createFarFieldRecorderStream(rawStream: MediaStream): {
  stream: MediaStream;
  analyser: AnalyserNode;
  cleanup: () => void;
} | null {
  try {
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new AudioCtxCtor();
    const source = ctx.createMediaStreamSource(rawStream);

    // Cut low-frequency AC / fan / room rumble below 85Hz so distant voices stand out
    const highPass = ctx.createBiquadFilter();
    highPass.type = "highpass";
    highPass.frequency.value = 85;
    highPass.Q.value = 0.7;

    // Gentle vocal presence lift around 2.8kHz helps distant consonants stay intelligible
    const presence = ctx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 2800;
    presence.Q.value = 1.0;
    presence.gain.value = 3.5;

    // Pre-gain lifts low/far voices into the compressor's sweet spot
    const preGain = ctx.createGain();
    preGain.gain.value = 2.6;

    // Smooth compressor tames loud close speech while keeping quiet distant speech loud & clear
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -26;
    compressor.knee.value = 18;
    compressor.ratio.value = 4.5;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.12;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;

    const dest = ctx.createMediaStreamDestination();

    source.connect(highPass);
    highPass.connect(presence);
    presence.connect(preGain);
    preGain.connect(compressor);
    compressor.connect(analyser);
    compressor.connect(dest);

    return {
      stream: dest.stream,
      analyser,
      cleanup: () => {
        try {
          source.disconnect();
          highPass.disconnect();
          presence.disconnect();
          preGain.disconnect();
          compressor.disconnect();
          analyser.disconnect();
        } catch {
          // ignore
        }
        void ctx.close().catch(() => {});
      },
    };
  } catch {
    return null;
  }
}

function encodePcm16ChunksToWavBase64(
  chunks: Int16Array[],
  sampleRate: number,
  normalizeQuietVoice = true
): string {
  let totalSamples = 0;
  let maxAbs = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i];
    totalSamples += ch.length;
    if (normalizeQuietVoice) {
      for (let j = 0; j < ch.length; j += 1) {
        const a = Math.abs(ch[j]);
        if (a > maxAbs) maxAbs = a;
      }
    }
  }

  // Lift distant/whispered voices up to 6.8x without clipping loud/fast speech
  let gain = 1;
  if (normalizeQuietVoice && maxAbs > 65 && maxAbs < 22000) {
    gain = Math.min(6.8, 25000 / maxAbs);
  }

  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate = sampleRate * channels * bytesPerSample
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, "data");
  view.setUint32(40, dataByteLength, true);

  let byteOffset = 44;
  for (let c = 0; c < chunks.length; c += 1) {
    const chunk = chunks[c];
    for (let i = 0; i < chunk.length; i += 1) {
      const scaled = gain === 1 ? chunk[i] : Math.round(chunk[i] * gain);
      const clamped = Math.max(-32768, Math.min(32767, scaled));
      view.setInt16(byteOffset, clamped, true);
      byteOffset += 2;
    }
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Persistent, 100% silent always-on microphone listener with real human mid-speech barge-in.
 *
 * Keeps ONE single getUserMedia MediaStream open for the entire session so the
 * browser/OS microphone indicator stays solidly ON and completely SILENT (no
 * Android/iOS SpeechRecognition start/stop chimes and zero ON/OFF toggling).
 *
 * Supports `setBargeInMode(true)` while Jarvis is speaking so if the user speaks
 * mid-sentence, Jarvis immediately stops speaking and captures the user's words
 * cleanly from the very first syllable using the rolling PCM pre-roll buffer.
 */
export class AlwaysOnSilentMic {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highPassNode: BiquadFilterNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;

  private running = false;
  private paused = false;
  private bargeInMode = false;
  private suppressUntil = 0;

  private preRollChunks: Int16Array[] = [];
  private preRollSamples = 0;
  private maxPreRollSamples = Math.round((TARGET_SAMPLE_RATE * 550) / 1000);

  private utteranceChunks: Int16Array[] = [];
  private utteranceSamples = 0;
  private inSpeech = false;
  private consecutiveVoiceFrames = 0;
  private speechStartedAt = 0;
  private lastVoiceAt = 0;
  private peakRms = 0;
  private noiseFloor = 0.0025;
  private smoothedLevel = 0;

  private options: Required<
    Pick<
      AlwaysOnMicOptions,
      | "silenceMs"
      | "maxUtteranceMs"
      | "minSpeechMs"
      | "preRollMs"
      | "baseThreshold"
      | "softVoiceBoost"
    >
  > &
    Pick<
      AlwaysOnMicOptions,
      "onLevel" | "onSpeechStart" | "onBargeIn" | "onUtterance" | "onError"
    >;

  constructor(options: AlwaysOnMicOptions) {
    const softBoost = options.softVoiceBoost ?? true;
    this.options = {
      silenceMs: options.silenceMs ?? 720,
      maxUtteranceMs: options.maxUtteranceMs ?? 16000,
      minSpeechMs: options.minSpeechMs ?? 200,
      preRollMs: options.preRollMs ?? 600,
      baseThreshold: options.baseThreshold ?? (softBoost ? 0.0075 : 0.015),
      softVoiceBoost: softBoost,
      onLevel: options.onLevel,
      onSpeechStart: options.onSpeechStart,
      onBargeIn: options.onBargeIn,
      onUtterance: options.onUtterance,
      onError: options.onError,
    };
    this.maxPreRollSamples = Math.round(
      (TARGET_SAMPLE_RATE * this.options.preRollMs) / 1000
    );
  }

  async start(existingStream?: MediaStream | null): Promise<MediaStream | null> {
    if (this.running && this.stream) {
      return this.stream;
    }

    let stream: MediaStream | null =
      existingStream && existingStream.getAudioTracks().some((t) => t.readyState === "live")
        ? existingStream
        : null;

    if (!stream) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
      } catch {
        this.options.onError?.(
          "Microphone permission is needed to listen. Please allow microphone access."
        );
        return null;
      }
    }

    this.stream = stream;
    this.running = true;
    this.resetBuffers();

    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    const ctx = new AudioCtxCtor();
    this.audioCtx = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }

    const source = ctx.createMediaStreamSource(stream);
    // 85Hz high-pass cuts low-frequency fan/AC/room rumble so distant/soft speech triggers cleanly
    const highPass = ctx.createBiquadFilter();
    highPass.type = "highpass";
    highPass.frequency.value = 85;
    highPass.Q.value = 0.7;

    const processor = ctx.createScriptProcessor(2048, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    this.sourceNode = source;
    this.highPassNode = highPass;
    this.processorNode = processor;
    this.silentGainNode = silentGain;

    processor.onaudioprocess = (ev) => {
      if (!this.running) return;
      const input = ev.inputBuffer.getChannelData(0);
      this.handleAudioFrame(input, ctx.sampleRate);
    };

    source.connect(highPass);
    highPass.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    return stream;
  }

  /**
   * Pauses/resumes speech detection WITHOUT stopping or toggling the hardware microphone.
   * The OS/browser mic indicator stays solidly ON and silent the entire time.
   */
  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) {
      this.bargeInMode = false;
      this.resetBuffers();
      this.smoothedLevel = 0;
      this.options.onLevel?.(0);
    } else if (this.audioCtx && this.audioCtx.state === "suspended") {
      void this.audioCtx.resume().catch(() => {});
    }
  }

  /**
   * Enables real human mid-speech barge-in listening while Jarvis is speaking.
   * Uses a slightly higher speech threshold paired with hardware echo cancellation so
   * speaker echo does not false-trigger, while the user speaking immediately cuts off
   * Jarvis and captures their interrupting words from the very first syllable.
   */
  setBargeInMode(active: boolean) {
    this.bargeInMode = active;
    if (active) {
      this.paused = false;
      this.resetBuffers();
      // Brief 180ms guard right as speaker playback begins to ignore initial speaker click
      this.suppressUntil = Math.max(this.suppressUntil, Date.now() + 180);
      if (this.audioCtx && this.audioCtx.state === "suspended") {
        void this.audioCtx.resume().catch(() => {});
      }
    }
  }

  /**
   * Briefly ignores audio (e.g. speaker echo tail right after TTS finishes) without toggling mic.
   */
  suppressForMs(ms: number) {
    this.suppressUntil = Math.max(this.suppressUntil, Date.now() + ms);
    this.resetBuffers();
  }

  /**
   * Immediately flushes the currently captured speech utterance (e.g. when user taps "Send Now").
   */
  flushNow(): boolean {
    if (!this.running || !this.inSpeech || this.utteranceSamples === 0) {
      return false;
    }
    this.emitUtterance(true);
    return true;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  isActive(): boolean {
    return this.running;
  }

  stop(stopStreamTracks = true) {
    this.running = false;
    this.paused = false;
    this.bargeInMode = false;
    this.resetBuffers();

    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      try {
        this.processorNode.disconnect();
      } catch {
        // ignore
      }
      this.processorNode = null;
    }
    if (this.highPassNode) {
      try {
        this.highPassNode.disconnect();
      } catch {
        // ignore
      }
      this.highPassNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // ignore
      }
      this.silentGainNode = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.stream && stopStreamTracks) {
      this.stream.getTracks().forEach((t) => t.stop());
    }
    this.stream = null;
  }

  private resetBuffers() {
    this.preRollChunks = [];
    this.preRollSamples = 0;
    this.utteranceChunks = [];
    this.utteranceSamples = 0;
    this.inSpeech = false;
    this.consecutiveVoiceFrames = 0;
    this.speechStartedAt = 0;
    this.lastVoiceAt = 0;
    this.peakRms = 0;
  }

  private handleAudioFrame(samples: Float32Array, sampleRate: number) {
    const now = Date.now();
    if (this.paused || now < this.suppressUntil) {
      if (this.inSpeech) {
        this.resetBuffers();
      }
      return;
    }

    let sumSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      sumSq += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sumSq / samples.length);

    this.smoothedLevel = this.smoothedLevel * 0.58 + Math.min(1, rms * 5.8) * 0.42;
    this.options.onLevel?.(this.smoothedLevel);

    const pcm16 = downsampleFloat32ToInt16(samples, sampleRate, TARGET_SAMPLE_RATE);

    // Adaptive ambient noise floor when not currently speaking and not in barge-in playback
    if (!this.inSpeech && !this.bargeInMode) {
      const clampedRms = Math.min(0.025, rms);
      const minFloor = this.options.softVoiceBoost ? 0.0012 : 0.0035;
      this.noiseFloor = Math.max(
        minFloor,
        Math.min(0.022, this.noiseFloor * 0.96 + clampedRms * 0.04)
      );
    }

    const onsetMultiplier = this.options.softVoiceBoost ? 1.75 : 2.3;
    const sustainMultiplier = this.options.softVoiceBoost ? 1.3 : 1.7;
    const onsetThreshold = this.bargeInMode
      ? Math.max(this.options.baseThreshold * 2.2, this.noiseFloor * 3.2, 0.026)
      : Math.max(this.options.baseThreshold, this.noiseFloor * onsetMultiplier);
    const requiredFrames = this.bargeInMode ? 3 : 2;
    const sustainThreshold = Math.max(
      this.options.baseThreshold * 0.6,
      this.noiseFloor * sustainMultiplier
    );

    if (!this.inSpeech) {
      // Keep rolling pre-roll buffer so the very first interrupting word is never cut off
      this.preRollChunks.push(pcm16);
      this.preRollSamples += pcm16.length;
      while (this.preRollSamples > this.maxPreRollSamples && this.preRollChunks.length > 1) {
        const dropped = this.preRollChunks.shift();
        if (dropped) {
          this.preRollSamples -= dropped.length;
        }
      }

      if (rms >= onsetThreshold) {
        this.consecutiveVoiceFrames += 1;
        this.peakRms = Math.max(this.peakRms, rms);
        if (this.consecutiveVoiceFrames >= requiredFrames) {
          const wasBargeIn = this.bargeInMode;
          this.bargeInMode = false;
          this.inSpeech = true;
          this.speechStartedAt = now;
          this.lastVoiceAt = now;
          // Move pre-roll into utterance so first syllable is preserved cleanly
          this.utteranceChunks = this.preRollChunks.slice();
          this.utteranceSamples = this.preRollSamples;
          this.preRollChunks = [];
          this.preRollSamples = 0;
          if (wasBargeIn) {
            this.options.onBargeIn?.();
          }
          this.options.onSpeechStart?.();
        }
      } else {
        this.consecutiveVoiceFrames = 0;
        this.peakRms = 0;
      }
      return;
    }

    // Currently capturing speech
    this.utteranceChunks.push(pcm16);
    this.utteranceSamples += pcm16.length;

    if (rms >= sustainThreshold) {
      this.lastVoiceAt = now;
      this.peakRms = Math.max(this.peakRms, rms);
    }

    const silenceElapsed = now - this.lastVoiceAt;
    const totalElapsed = now - this.speechStartedAt;

    if (
      silenceElapsed >= this.options.silenceMs ||
      totalElapsed >= this.options.maxUtteranceMs
    ) {
      this.emitUtterance(false);
    }
  }

  private emitUtterance(forced: boolean) {
    const chunks = this.utteranceChunks;
    const totalSamples = this.utteranceSamples;
    const speechDurationMs = Math.max(0, this.lastVoiceAt - this.speechStartedAt);
    const peak = this.peakRms;

    this.resetBuffers();

    if (chunks.length === 0 || totalSamples < 1600) {
      return;
    }

    // Filter out ultra-short accidental clicks/taps unless explicitly forced by user
    if (!forced && (speechDurationMs < this.options.minSpeechMs || peak < this.options.baseThreshold * 1.1)) {
      return;
    }

    const audioBase64 = encodePcm16ChunksToWavBase64(
      chunks,
      TARGET_SAMPLE_RATE,
      this.options.softVoiceBoost
    );
    const durationMs = Math.round((totalSamples / TARGET_SAMPLE_RATE) * 1000);
    this.options.onUtterance({
      audioBase64,
      mimeType: "audio/wav",
      durationMs,
    });
  }
}

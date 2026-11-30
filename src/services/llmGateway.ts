import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import type express from "express";

/**
 * Unified Server-Side LLM API Gateway (`src/services/llmGateway.ts`)
 *
 * Centralizes all configured AI providers (Gemini, NVIDIA NIM, Groq, Mistral AI,
 * OpenAI, OpenRouter, Cerebras, Local LLM Server, plus zero-key Free Cloud AI)
 * behind a single load-balanced, auto-failover client:
 *
 *  - Rotating round-robin + least-busy load balancing across healthy providers
 *  - Automatic 429 (quota/rate-limit) detection with Retry-After + escalating cooldowns
 *  - Immediate retry with the next available model on a different provider
 *  - Provider-level auth/billing circuit breaker (401 / 402 / 403)
 *  - Unified non-streaming (`generateText`) and streaming (`streamText`) APIs
 *
 * IMPORTANT: Strictly server-side only (imported by `server.ts`). Never import in browser code.
 */

export type LlmProviderId =
  | "gemini"
  | "nvidia"
  | "groq"
  | "mistral"
  | "openai"
  | "openrouter"
  | "cerebras"
  | "free-cloud"
  | "local";

export type FallbackProviderId = Exclude<LlmProviderId, "gemini">;

export type GatewayEngineChoice = "auto" | LlmProviderId | "local-server";

export interface GatewayMessage {
  role: "system" | "user" | "assistant";
  content: string;
  imageBase64?: string;
  imageMimeType?: string;
}

export interface GatewaySource {
  uri: string;
  title: string;
}

export interface ModelCandidate {
  provider: FallbackProviderId;
  providerLabel: string;
  apiUrl: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
}

export interface GatewayChatRequest {
  messages: GatewayMessage[];
  systemInstruction?: string;
  speedMode?: "fast" | "detailed";
  engine?: GatewayEngineChoice;
  useSearch?: boolean;
  temperature?: number;
  maxTokens?: number;
  allowFailoverFromPreferred?: boolean;
}

export interface GatewayStreamRequest extends GatewayChatRequest {
  onDelta: (delta: string) => void;
}

export interface GatewayChatResult {
  text: string;
  provider: LlmProviderId;
  model: string;
  sources: GatewaySource[];
  attempts: number;
}

interface ModelHealthState {
  cooldownUntil: number;
  consecutiveFailures: number;
  activeInFlight: number;
  lastLatencyMs: number;
  totalSuccess: number;
  total429s: number;
  lastUsedAt: number;
}

interface UnifiedCandidate {
  provider: LlmProviderId;
  providerLabel: string;
  model: string;
  openAi?: ModelCandidate;
}

export const GEMINI_TEXT_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
] as const;

const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

const NVIDIA_FAST_FALLBACKS = [
  "nvidia/nemotron-3.5-lightning-30b-a3b",
  "minimaxai/minimax-m3.1-flash",
  "z-ai/glm-5.3-flash",
  "google/gemma-3-12b-it",
  "google/gemma-3-4b-it",
  "nvidia/nemotron-3.5-bolt-e4b",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "moonshotai/kimi-k3.1-pro",
  "mistralai/mistral-large-4-1t-a52b",
  "stepfun-ai/step-5-preview",
  "poolside/laguna-xs-2.1",
  "nvidia/nemotron-3-ultra-550b-a55b",
  "bigcode/starcoder2-15b",
  "meta/llama-3.3-70b-instruct",
  "qwen/qwen2.5-72b-instruct",
  "meta/llama-3.1-70b-instruct",
  "meta/llama-3.1-8b-instruct",
  "google/gemma-3-27b-it",
  "mistralai/mistral-large-2-instruct",
  "nvidia/llama-3.3-nemotron-super-49b-v1",
  "mistralai/mixtral-8x22b-instruct-v0.1",
];

const NVIDIA_MATH_FALLBACKS = [
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  "nvidia/nemotron-3-ultra-550b-a55b",
  "moonshotai/kimi-k3.1-pro",
  "mistralai/mistral-large-4-1t-a52b",
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "nvidia/nemotron-3.5-lightning-30b-a3b",
  "stepfun-ai/step-5-preview",
  "minimaxai/minimax-m3.1-flash",
  "z-ai/glm-5.3-flash",
  "meta/llama-3.3-70b-instruct",
  "qwen/qwen2.5-72b-instruct",
  "nvidia/llama-3.3-nemotron-super-49b-v1",
  "google/gemma-3-27b-it",
  "qwen/qwen2.5-coder-32b-instruct",
  "mistralai/mistral-large-2-instruct",
  "google/gemma-3-12b-it",
  "google/gemma-3-4b-it",
  "meta/llama-3.1-70b-instruct",
  "deepseek-ai/deepseek-r1-distill-llama-8b",
  "poolside/laguna-xs-2.1",
  "bigcode/starcoder2-15b",
  "nvidia/nemotron-3.5-bolt-e4b",
];

const GROQ_MODELS = [
  "llama-3.1-8b-instant",
  "llama-3.3-70b-versatile",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "qwen/qwen3-32b",
  "gemma2-9b-it",
  "mixtral-8x7b-32768",
];

const OPENROUTER_MODELS = [
  "openrouter/free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "google/gemma-3-27b-it:free",
  "google/gemma-3-12b-it:free",
  "mistralai/mistral-small-3.1-24b-instruct:free",
  "qwen/qwen3-next-80b-a3b-instruct:free",
  "deepseek/deepseek-r1:free",
  "qwen/qwen-2.5-72b-instruct:free",
  "meta-llama/llama-3.1-8b-instruct:free",
  "nvidia/llama-3.1-nemotron-70b-instruct:free",
];

const CEREBRAS_MODELS = ["llama-3.3-70b", "llama3.1-8b", "qwen-3-32b"];

const MISTRAL_MODELS = [
  "mistral-small-latest",
  "open-mistral-nemo",
  "mistral-medium-latest",
  "codestral-latest",
];

const OPENAI_MODELS = ["gpt-4o-mini", "gpt-4.1-mini"];

const FREE_CLOUD_API_URL = "https://text.pollinations.ai/openai";
const FREE_CLOUD_MODELS = [
  "openai-fast",
  "openai",
  "gpt-oss",
  "gpt-oss-20b",
  "ovh-reasoning",
  "mistral",
  "llama",
  "deepseek",
  "qwen-coder",
  "gemini",
  "claude-hybridspace",
];

const LOCAL_LLM_DEFAULT_MODELS = [
  "llama3.2",
  "llama3.3",
  "qwen2.5",
  "mistral",
  "gemma3",
  "phi4-mini",
  "deepseek-r1",
];

export function stripThinkingTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export function normalizePromptText(text: string): string {
  return text.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, " ");
}

function isNonChatModelId(modelId: string): boolean {
  return /embed|rerank|nvclip|whisper|parakeet|riva|flux|stable-diffusion|ocr|parse|guard|safety|detector/i.test(
    modelId
  );
}

function parseEnvModelList(raw?: string): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split(",")
    .map((m) => m.trim())
    .filter((m) => Boolean(m && !isNonChatModelId(m)));
}

export function hasGeminiKey(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function hasNvidiaKey(): boolean {
  return Boolean(process.env.NVIDIA_API_KEY?.trim());
}

export function hasGroqKey(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim());
}

export function hasOpenRouterKey(): boolean {
  return Boolean(process.env.OPENROUTER_API_KEY?.trim());
}

export function hasCerebrasKey(): boolean {
  return Boolean(process.env.CEREBRAS_API_KEY?.trim());
}

export function hasMistralKey(): boolean {
  return Boolean(process.env.MISTRAL_API_KEY?.trim());
}

export function hasOpenAiKey(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

export function getLocalLlmChatUrl(): string | null {
  const raw = process.env.LOCAL_LLM_URL?.trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return null;
  const trimmed = raw.replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  if (/\/v1$/i.test(trimmed)) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

export function hasLocalLlmServer(): boolean {
  return Boolean(getLocalLlmChatUrl());
}

export function getLocalLlmModels(): string[] {
  const custom = parseEnvModelList(process.env.LOCAL_LLM_MODELS);
  return custom.length > 0 ? custom : LOCAL_LLM_DEFAULT_MODELS;
}

export function getNvidiaCandidateModels(
  speedMode: "fast" | "detailed" = "fast"
): string[] {
  const customList = parseEnvModelList(process.env.NVIDIA_MODELS);
  const envCustom =
    speedMode === "detailed"
      ? [
          process.env.NVIDIA_MATH_MODEL?.trim(),
          process.env.NVIDIA_MODEL?.trim(),
          ...customList,
        ]
      : [process.env.NVIDIA_MODEL?.trim(), ...customList];

  const validEnvModels = envCustom.filter(
    (m): m is string => Boolean(m && m.includes("/") && !isNonChatModelId(m))
  );

  const defaults =
    speedMode === "detailed" ? NVIDIA_MATH_FALLBACKS : NVIDIA_FAST_FALLBACKS;

  return Array.from(new Set([...validEnvModels, ...defaults]));
}

export function getNvidiaModel(
  speedMode: "fast" | "detailed" = "fast"
): string {
  return getNvidiaCandidateModels(speedMode)[0];
}

export function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is missing. Please check your API key in Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      apiVersion: "v1beta",
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export function hasAnyFallbackProvider(): boolean {
  // Always true thanks to the built-in zero-key Unlimited Free Cloud AI safety net
  return true;
}

export function isQuotaOrRateLimitError(err: unknown, status?: number): boolean {
  if (status === 429) return true;
  const msg = err instanceof Error ? err.message : String(err || "");
  return /\b429\b|resource_exhausted|quota|rate.?limit|too many requests|\(1011\)/i.test(
    msg
  );
}

export function isAuthOrBillingError(err: unknown, status?: number): boolean {
  if (status === 401 || status === 402 || status === 403) return true;
  const msg = err instanceof Error ? err.message : String(err || "");
  return /\b401\b|\b402\b|\b403\b|api_key_invalid|invalid api key|permission_denied|unauthorized|unauthenticated|insufficient_quota|billing/i.test(
    msg
  );
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const sec = Number(headerVal.trim());
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(10 * 60 * 1000, Math.max(15 * 1000, Math.round(sec * 1000)));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) {
      return Math.min(10 * 60 * 1000, Math.max(15 * 1000, diff));
    }
  }
  return null;
}

function extractGroundingSources(groundingChunks: unknown[]): GatewaySource[] {
  const sources = groundingChunks
    .map((chunk) => {
      const web = (chunk as { web?: { uri?: string; title?: string } }).web;
      if (web?.uri) {
        return { uri: web.uri, title: web.title || web.uri };
      }
      return null;
    })
    .filter((s): s is GatewaySource => s !== null);
  return Array.from(new Map(sources.map((s) => [s.uri, s])).values()).slice(
    0,
    6
  );
}

function formatOpenAiMessagesForModel(
  model: string,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>
): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const systemParts: string[] = [];
  const dialogue: Array<{ role: "user" | "assistant"; content: string }> = [];

  for (const m of messages) {
    const content = normalizePromptText(m.content || "").trim();
    if (!content) continue;
    if (m.role === "system") {
      systemParts.push(content);
      continue;
    }
    const role: "user" | "assistant" =
      m.role === "assistant" ? "assistant" : "user";
    if (dialogue.length === 0 && role === "assistant") {
      continue;
    }
    const prev = dialogue[dialogue.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${content}`;
    } else {
      dialogue.push({ role, content });
    }
  }

  if (dialogue.length === 0) {
    dialogue.push({ role: "user", content: "Hello" });
  }

  const combinedSystem = systemParts.join("\n\n").trim();

  // Gemma chat templates work most reliably when system instructions are folded into the first user turn
  if (/gemma/i.test(model)) {
    if (combinedSystem) {
      dialogue[0] = {
        role: "user",
        content: `Instructions:\n${combinedSystem}\n\nUser Request:\n${dialogue[0].content}`,
      };
    }
    return dialogue;
  }

  return combinedSystem
    ? [{ role: "system", content: combinedSystem }, ...dialogue]
    : dialogue;
}

function buildOpenAiRequestBody(
  candidate: ModelCandidate,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  speedMode: "fast" | "detailed",
  stream: boolean,
  options?: { temperature?: number; maxTokens?: number }
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: candidate.model,
    messages: formatOpenAiMessagesForModel(candidate.model, messages),
    temperature: options?.temperature ?? 0.35,
    max_tokens: options?.maxTokens ?? 4096,
    stream,
  };

  if (
    candidate.provider === "nvidia" &&
    speedMode === "fast" &&
    /nemotron|qwen3/i.test(candidate.model)
  ) {
    body.chat_template_kwargs = { enable_thinking: false };
  }

  return body;
}

async function fetchOpenAiCandidate(
  candidate: ModelCandidate,
  body: Record<string, unknown>,
  acceptHeader?: string
): Promise<globalThis.Response> {
  const sendAuth =
    Boolean(candidate.apiKey) &&
    candidate.provider !== "free-cloud" &&
    !(candidate.provider === "local" && candidate.apiKey === "local");

  const timeoutMs =
    candidate.provider === "local"
      ? 45000
      : candidate.provider === "free-cloud"
        ? 22000
        : 14000;

  return fetch(candidate.apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(acceptHeader ? { Accept: acceptHeader } : {}),
      ...(sendAuth ? { Authorization: `Bearer ${candidate.apiKey}` } : {}),
      ...(candidate.extraHeaders || {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export class LlmGateway {
  private readonly modelHealth = new Map<string, ModelHealthState>();
  private readonly providerAuthCooldownUntil = new Map<string, number>();
  private roundRobinCursor = 0;

  private getKey(provider: string, model: string): string {
    return `${provider}:${model}`;
  }

  private getOrCreateHealth(provider: string, model: string): ModelHealthState {
    const key = this.getKey(provider, model);
    let state = this.modelHealth.get(key);
    if (!state) {
      state = {
        cooldownUntil: 0,
        consecutiveFailures: 0,
        activeInFlight: 0,
        lastLatencyMs: 0,
        totalSuccess: 0,
        total429s: 0,
        lastUsedAt: 0,
      };
      this.modelHealth.set(key, state);
    }
    return state;
  }

  public isProviderAuthCoolingDown(provider: string): boolean {
    const until = this.providerAuthCooldownUntil.get(provider);
    if (!until) return false;
    if (Date.now() >= until) {
      this.providerAuthCooldownUntil.delete(provider);
      return false;
    }
    return true;
  }

  public markProviderAuthCooldown(
    provider: string,
    ms = 15 * 60 * 1000
  ): void {
    this.providerAuthCooldownUntil.set(provider, Date.now() + ms);
  }

  public isModelCoolingDown(provider: string, model: string): boolean {
    const state = this.modelHealth.get(this.getKey(provider, model));
    if (!state || !state.cooldownUntil) return false;
    if (Date.now() >= state.cooldownUntil) {
      state.cooldownUntil = 0;
      return false;
    }
    return true;
  }

  public markModelCooldown(
    provider: string,
    model: string,
    ms: number,
    is429 = false
  ): void {
    const state = this.getOrCreateHealth(provider, model);
    state.consecutiveFailures += 1;
    if (is429) {
      state.total429s += 1;
    }
    // Escalate 429 cooldown gracefully (1x -> 2x -> 4x, capped at 10m) while preventing permanent lockout
    const multiplier = is429
      ? Math.min(4, Math.pow(2, Math.max(0, state.consecutiveFailures - 1)))
      : 1;
    const effectiveMs = Math.min(10 * 60 * 1000, Math.round(ms * multiplier));
    state.cooldownUntil = Date.now() + effectiveMs;
  }

  public recordSuccess(
    provider: string,
    model: string,
    latencyMs: number
  ): void {
    const state = this.getOrCreateHealth(provider, model);
    state.cooldownUntil = 0;
    state.consecutiveFailures = 0;
    state.lastLatencyMs = latencyMs;
    state.totalSuccess += 1;
    state.lastUsedAt = Date.now();
  }

  public getCooldownMsForError(
    err: unknown,
    status?: number,
    retryAfterHeader?: string | null
  ): number {
    const retryAfter = parseRetryAfterMs(retryAfterHeader ?? null);
    if (retryAfter !== null) return retryAfter;

    const msg = err instanceof Error ? err.message : String(err || "");
    if (
      status === 404 ||
      status === 410 ||
      status === 422 ||
      msg.includes("NOT_FOUND") ||
      msg.includes("(404)") ||
      msg.includes("(410)")
    ) {
      return 20 * 60 * 1000;
    }
    if (isQuotaOrRateLimitError(err, status)) {
      return 90 * 1000;
    }
    return 45 * 1000;
  }

  /**
   * Orders candidate items by health first, then least in-flight load, then least recently used.
   * Cooling-down items are kept at the tail sorted by earliest recovery so a last-resort retry is still possible.
   */
  public orderByCooldown<T>(
    items: T[],
    getKey: (item: T) => { provider: string; model: string }
  ): T[] {
    const now = Date.now();
    const ready: Array<{ item: T; inFlight: number; lastUsed: number; idx: number }> = [];
    const cooling: Array<{ item: T; until: number }> = [];

    items.forEach((item, idx) => {
      const { provider, model } = getKey(item);
      const state = this.modelHealth.get(this.getKey(provider, model));
      const until = state?.cooldownUntil || 0;
      if (until > now) {
        cooling.push({ item, until });
      } else {
        ready.push({
          item,
          inFlight: state?.activeInFlight || 0,
          lastUsed: state?.lastUsedAt || 0,
          idx,
        });
      }
    });

    // Prefer least in-flight concurrency, preserving priority order when ties occur
    ready.sort((a, b) => {
      if (a.inFlight !== b.inFlight) return a.inFlight - b.inFlight;
      return a.idx - b.idx;
    });
    cooling.sort((a, b) => a.until - b.until);

    return [...ready.map((r) => r.item), ...cooling.map((c) => c.item)];
  }

  /**
   * Builds load-balanced, round-robin interleaved OpenAI-compatible fallback pool candidates.
   */
  public getFallbackPoolCandidates(
    speedMode: "fast" | "detailed" = "fast",
    providerFilter?: FallbackProviderId
  ): ModelCandidate[] {
    const buckets: ModelCandidate[][] = [];

    const addProviderBucket = (
      provider: FallbackProviderId,
      providerLabel: string,
      apiUrl: string,
      apiKey: string | undefined,
      models: string[],
      extraHeaders?: Record<string, string>,
      allowKeyless = false
    ) => {
      if (providerFilter && providerFilter !== provider) return;
      if (!providerFilter && this.isProviderAuthCoolingDown(provider)) return;
      const key = apiKey?.trim() || "";
      if (!allowKeyless && !key) return;
      const uniqueModels = Array.from(new Set(models.filter(Boolean)));
      if (uniqueModels.length === 0) return;
      const orderedModels = this.orderByCooldown(uniqueModels, (model) => ({
        provider,
        model,
      }));
      buckets.push(
        orderedModels.map((model) => ({
          provider,
          providerLabel,
          apiUrl,
          apiKey: key,
          model,
          extraHeaders,
        }))
      );
    };

    addProviderBucket(
      "groq",
      "Groq",
      "https://api.groq.com/openai/v1/chat/completions",
      process.env.GROQ_API_KEY,
      [...parseEnvModelList(process.env.GROQ_MODELS), ...GROQ_MODELS]
    );
    addProviderBucket(
      "nvidia",
      "NVIDIA NIM",
      NVIDIA_API_URL,
      process.env.NVIDIA_API_KEY,
      getNvidiaCandidateModels(speedMode)
    );
    addProviderBucket(
      "mistral",
      "Mistral AI",
      "https://api.mistral.ai/v1/chat/completions",
      process.env.MISTRAL_API_KEY,
      [...parseEnvModelList(process.env.MISTRAL_MODELS), ...MISTRAL_MODELS]
    );
    addProviderBucket(
      "openrouter",
      "OpenRouter",
      "https://openrouter.ai/api/v1/chat/completions",
      process.env.OPENROUTER_API_KEY,
      [
        ...parseEnvModelList(process.env.OPENROUTER_MODELS),
        ...OPENROUTER_MODELS,
      ],
      {
        "HTTP-Referer":
          process.env.APP_URL?.trim() ||
          "https://study-assistant-0fvk.onrender.com",
        "X-Title": "Jogi Jarvis",
      }
    );
    addProviderBucket(
      "cerebras",
      "Cerebras",
      "https://api.cerebras.ai/v1/chat/completions",
      process.env.CEREBRAS_API_KEY,
      [...parseEnvModelList(process.env.CEREBRAS_MODELS), ...CEREBRAS_MODELS]
    );
    addProviderBucket(
      "openai",
      "OpenAI",
      "https://api.openai.com/v1/chat/completions",
      process.env.OPENAI_API_KEY,
      [...parseEnvModelList(process.env.OPENAI_MODELS), ...OPENAI_MODELS]
    );

    const localChatUrl = getLocalLlmChatUrl();
    if (localChatUrl) {
      addProviderBucket(
        "local",
        "Local LLM Server",
        localChatUrl,
        process.env.LOCAL_LLM_API_KEY?.trim() || "local",
        getLocalLlmModels(),
        undefined,
        true
      );
    }

    // Rotate starting bucket across requests for active load balancing across all configured API keys
    let rotatedBuckets = buckets;
    if (!providerFilter && buckets.length > 1) {
      const startIdx = this.roundRobinCursor % buckets.length;
      this.roundRobinCursor = (this.roundRobinCursor + 1) % 100000;
      rotatedBuckets = [
        ...buckets.slice(startIdx),
        ...buckets.slice(0, startIdx),
      ];
    }

    // Round-robin interleave so every consecutive retry hits a DIFFERENT provider
    const interleaved: ModelCandidate[] = [];
    const maxLen = rotatedBuckets.reduce((max, b) => Math.max(max, b.length), 0);
    for (let i = 0; i < maxLen; i += 1) {
      for (const bucket of rotatedBuckets) {
        if (i < bucket.length) {
          interleaved.push(bucket[i]);
        }
      }
    }

    const freeCloudModels = this.orderByCooldown(
      FREE_CLOUD_MODELS,
      (model) => ({ provider: "free-cloud", model })
    ).map<ModelCandidate>((model) => ({
      provider: "free-cloud",
      providerLabel: "Free Cloud AI",
      apiUrl: FREE_CLOUD_API_URL,
      apiKey: "",
      model,
    }));

    if (providerFilter === "free-cloud") {
      return freeCloudModels;
    }

    const combined = providerFilter
      ? interleaved
      : [...interleaved, ...freeCloudModels];
    const unique = Array.from(
      new Map(combined.map((c) => [`${c.provider}:${c.model}`, c])).values()
    );
    return this.orderByCooldown(unique, (c) => ({
      provider: c.provider,
      model: c.model,
    }));
  }

  /**
   * Builds the full unified failover plan across Gemini + ALL configured OpenAI-compatible providers + Free Cloud AI.
   */
  private buildUnifiedPlan(request: GatewayChatRequest): UnifiedCandidate[] {
    const speedMode = request.speedMode ?? "fast";
    const engine = request.engine ?? "auto";
    const hasImage = request.messages.some((m) =>
      Boolean(m.imageBase64 && m.imageMimeType)
    );
    const allowFailover = request.allowFailoverFromPreferred !== false;

    const buildGeminiCandidates = (): UnifiedCandidate[] => {
      if (!hasGeminiKey() || this.isProviderAuthCoolingDown("gemini")) {
        return [];
      }
      const ordered = this.orderByCooldown(
        [...GEMINI_TEXT_MODELS],
        (model) => ({ provider: "gemini", model })
      );
      return ordered.map((model) => ({
        provider: "gemini",
        providerLabel: "Google Gemini",
        model,
      }));
    };

    const wrapOpenAi = (list: ModelCandidate[]): UnifiedCandidate[] =>
      list.map((c) => ({
        provider: c.provider,
        providerLabel: c.providerLabel,
        model: c.model,
        openAi: c,
      }));

    // Image/vision requests must use Gemini multimodal models
    if (hasImage) {
      return buildGeminiCandidates();
    }

    // Explicit local server
    if (engine === "local-server" || engine === "local") {
      return wrapOpenAi(this.getFallbackPoolCandidates(speedMode, "local"));
    }

    // Explicit Gemini (fails over to cloud pool on 429/quota if allowFailover is true)
    if (engine === "gemini") {
      const primary = buildGeminiCandidates();
      if (!allowFailover) return primary;
      return [...primary, ...wrapOpenAi(this.getFallbackPoolCandidates(speedMode))];
    }

    // Explicit non-Gemini cloud provider (fails over to remaining cloud pool on 429/error if allowFailover is true)
    if (engine !== "auto") {
      const providerId = engine as FallbackProviderId;
      const primary = wrapOpenAi(
        this.getFallbackPoolCandidates(speedMode, providerId)
      );
      if (!allowFailover || providerId === "free-cloud") {
        return primary;
      }
      const backupOpenAi = wrapOpenAi(
        this.getFallbackPoolCandidates(speedMode)
      ).filter((c) => c.provider !== providerId);
      const backupGemini = buildGeminiCandidates();
      return [...primary, ...backupOpenAi, ...backupGemini];
    }

    // Auto Mode:
    // - When live Google Search grounding is enabled, prioritize Gemini first (supports native googleSearch tool),
    //   then automatically load-balance across all other configured providers + Free Cloud AI on 429/error.
    // - Otherwise, load-balance cleanly across Gemini AND all configured keyed cloud providers using round-robin
    //   interleaving so 429 quota limits are naturally avoided and instant failover keeps service 100% continuous!
    const geminiList = buildGeminiCandidates();
    const openAiList = wrapOpenAi(this.getFallbackPoolCandidates(speedMode));

    if (request.useSearch && geminiList.length > 0) {
      return this.orderByCooldown([...geminiList, ...openAiList], (c) => ({
        provider: c.provider,
        model: c.model,
      }));
    }

    // Separate keyed providers from the final zero-key free-cloud safety net
    const keyedOpenAi = openAiList.filter((c) => c.provider !== "free-cloud");
    const freeCloud = openAiList.filter((c) => c.provider === "free-cloud");

    // True cross-provider round-robin load balancing across Gemini + all configured keyed providers
    // Group candidates by provider bucket, rotate starting provider on each request, and interleave
    const providerBuckets = new Map<LlmProviderId, UnifiedCandidate[]>();
    if (geminiList.length > 0) {
      providerBuckets.set("gemini", geminiList);
    }
    for (const candidate of keyedOpenAi) {
      const existing = providerBuckets.get(candidate.provider);
      if (existing) {
        existing.push(candidate);
      } else {
        providerBuckets.set(candidate.provider, [candidate]);
      }
    }

    const bucketList = Array.from(providerBuckets.values());
    let rotated = bucketList;
    if (bucketList.length > 1) {
      const startIdx = this.roundRobinCursor % bucketList.length;
      this.roundRobinCursor = (this.roundRobinCursor + 1) % 100000;
      rotated = [...bucketList.slice(startIdx), ...bucketList.slice(0, startIdx)];
    }

    const keyedPool: UnifiedCandidate[] = [];
    const maxLen = rotated.reduce((max, b) => Math.max(max, b.length), 0);
    for (let i = 0; i < maxLen; i += 1) {
      for (const bucket of rotated) {
        if (i < bucket.length) {
          keyedPool.push(bucket[i]);
        }
      }
    }

    return this.orderByCooldown([...keyedPool, ...freeCloud], (c) => ({
      provider: c.provider,
      model: c.model,
    }));
  }

  private buildGeminiContents(messages: GatewayMessage[]) {
    return messages
      .filter((m) => m.role !== "system")
      .map((msg) => {
        const parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];
        if (msg.imageBase64 && msg.imageMimeType) {
          parts.push({
            inlineData: {
              mimeType: msg.imageMimeType,
              data: msg.imageBase64,
            },
          });
        }
        parts.push({
          text:
            normalizePromptText(msg.content?.trim() || "") ||
            "Please examine this study request and explain it step-by-step.",
        });
        return {
          role: msg.role === "assistant" ? "model" : "user",
          parts,
        };
      });
  }

  private buildOpenAiMessages(
    messages: GatewayMessage[],
    systemInstruction?: string
  ): Array<{ role: "system" | "user" | "assistant"; content: string }> {
    const result: Array<{
      role: "system" | "user" | "assistant";
      content: string;
    }> = [];
    if (systemInstruction?.trim()) {
      result.push({ role: "system", content: systemInstruction.trim() });
    }
    for (const msg of messages) {
      if (msg.role === "system") {
        if (msg.content?.trim()) {
          result.push({ role: "system", content: msg.content.trim() });
        }
        continue;
      }
      result.push({
        role: msg.role === "assistant" ? "assistant" : "user",
        content:
          msg.content?.trim() ||
          "Please explain this study topic clearly step-by-step.",
      });
    }
    return result;
  }

  /**
   * Unified non-streaming chat completion across Gemini, NVIDIA, Groq, Mistral, OpenAI, OpenRouter, Cerebras, Local & Free Cloud.
   * Automatically retries with the next available model when a 429 quota error or transient failure occurs.
   */
  public async generateText(
    request: GatewayChatRequest
  ): Promise<GatewayChatResult> {
    const plan = this.buildUnifiedPlan(request);
    if (plan.length === 0) {
      throw new Error("No AI provider is configured for this request.");
    }

    const speedMode = request.speedMode ?? "fast";
    const thinkingLevel =
      speedMode === "detailed" ? ThinkingLevel.HIGH : ThinkingLevel.LOW;
    const openAiMessages = this.buildOpenAiMessages(
      request.messages,
      request.systemInstruction
    );
    const geminiContents = this.buildGeminiContents(request.messages);

    let lastError: Error | null = null;
    let attempts = 0;
    const authFailedProviders = new Set<LlmProviderId>();

    for (const candidate of plan) {
      if (authFailedProviders.has(candidate.provider)) continue;

      const health = this.getOrCreateHealth(candidate.provider, candidate.model);
      health.activeInFlight += 1;
      attempts += 1;
      const startedAt = Date.now();

      try {
        if (candidate.provider === "gemini") {
          const ai = getAiClient();
          const geminiTimeoutMs =
            speedMode === "fast" && plan.length > attempts ? 4800 : 18000;
          const config: Record<string, unknown> = {
            ...(request.systemInstruction
              ? { systemInstruction: request.systemInstruction }
              : {}),
            ...(candidate.model === "gemini-4-hydrogen"
              ? { thinkingConfig: { thinkingLevel } }
              : {}),
            ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}),
            ...(request.useSearch ? { tools: [{ googleSearch: {} }] } : {}),
            abortSignal: AbortSignal.timeout(geminiTimeoutMs),
          };

          const response = await ai.models.generateContent({
            model: candidate.model,
            contents: geminiContents,
            config,
          });

          const text = stripThinkingTags(response.text?.trim() || "");
          if (text) {
            this.recordSuccess("gemini", candidate.model, Date.now() - startedAt);
            const sources = extractGroundingSources(
              response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? []
            );
            return {
              text,
              provider: "gemini",
              model: candidate.model,
              sources,
              attempts,
            };
          }

          this.markModelCooldown("gemini", candidate.model, 45 * 1000, false);
          lastError = new Error(
            `Google Gemini (${candidate.model}) returned an empty response.`
          );
          continue;
        }

        // OpenAI-compatible provider (NVIDIA, Groq, Mistral, OpenAI, OpenRouter, Cerebras, Local, Free Cloud)
        const oaCandidate = candidate.openAi!;
        const response = await fetchOpenAiCandidate(
          oaCandidate,
          buildOpenAiRequestBody(oaCandidate, openAiMessages, speedMode, false, {
            temperature: request.temperature,
            maxTokens: request.maxTokens,
          })
        );

        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          const retryAfterHeader = response.headers.get("retry-after");
          const err = new Error(
            `${oaCandidate.providerLabel} (${oaCandidate.model}) error (${response.status}): ${errText.slice(0, 220) || response.statusText}`
          );
          lastError = err;

          if (
            response.status === 401 ||
            response.status === 402 ||
            response.status === 403
          ) {
            authFailedProviders.add(oaCandidate.provider);
            if (oaCandidate.provider !== "free-cloud") {
              this.markProviderAuthCooldown(oaCandidate.provider, 15 * 60 * 1000);
            }
            continue;
          }

          const is429 = isQuotaOrRateLimitError(err, response.status);
          this.markModelCooldown(
            oaCandidate.provider,
            oaCandidate.model,
            this.getCooldownMsForError(err, response.status, retryAfterHeader),
            is429
          );
          continue;
        }

        const data = (await response.json()) as {
          choices?: Array<{
            message?: {
              content?: string | null;
              reasoning_content?: string | null;
            };
          }>;
        };
        const text = stripThinkingTags(data.choices?.[0]?.message?.content || "");
        if (text) {
          this.recordSuccess(
            oaCandidate.provider,
            oaCandidate.model,
            Date.now() - startedAt
          );
          return {
            text,
            provider: oaCandidate.provider,
            model: oaCandidate.model,
            sources: [],
            attempts,
          };
        }

        this.markModelCooldown(
          oaCandidate.provider,
          oaCandidate.model,
          45 * 1000,
          false
        );
        lastError = new Error(
          `${oaCandidate.providerLabel} (${oaCandidate.model}) returned an empty response.`
        );
      } catch (err) {
        const errorObj = err instanceof Error ? err : new Error(String(err));
        lastError = errorObj;

        if (isAuthOrBillingError(errorObj) && candidate.provider !== "free-cloud") {
          authFailedProviders.add(candidate.provider);
          this.markProviderAuthCooldown(candidate.provider, 15 * 60 * 1000);
        } else {
          const is429 = isQuotaOrRateLimitError(errorObj);
          this.markModelCooldown(
            candidate.provider,
            candidate.model,
            this.getCooldownMsForError(errorObj),
            is429
          );
        }
      } finally {
        health.activeInFlight = Math.max(0, health.activeInFlight - 1);
      }
    }

    throw (
      lastError ||
      new Error("All configured AI models are temporarily busy. Please retry shortly.")
    );
  }

  /**
   * Unified streaming chat completion across Gemini + all configured OpenAI-compatible providers + Free Cloud AI.
   * Automatically fails over to the next healthy model on 429 quota/auth/upstream errors before any chunk is emitted.
   */
  public async streamText(
    request: GatewayStreamRequest
  ): Promise<GatewayChatResult> {
    const plan = this.buildUnifiedPlan(request);
    if (plan.length === 0) {
      throw new Error("No AI provider is configured for this request.");
    }

    const speedMode = request.speedMode ?? "fast";
    const thinkingLevel =
      speedMode === "detailed" ? ThinkingLevel.HIGH : ThinkingLevel.LOW;
    const openAiMessages = this.buildOpenAiMessages(
      request.messages,
      request.systemInstruction
    );
    const geminiContents = this.buildGeminiContents(request.messages);

    let lastError: Error | null = null;
    let attempts = 0;
    const authFailedProviders = new Set<LlmProviderId>();

    for (const candidate of plan) {
      if (authFailedProviders.has(candidate.provider)) continue;

      const health = this.getOrCreateHealth(candidate.provider, candidate.model);
      health.activeInFlight += 1;
      attempts += 1;
      const startedAt = Date.now();
      let emittedAnyText = false;
      let fullText = "";

      try {
        if (candidate.provider === "gemini") {
          const ai = getAiClient();
          const geminiStreamTimeoutMs =
            speedMode === "fast" && plan.length > attempts ? 5500 : 20000;
          const config: Record<string, unknown> = {
            ...(request.systemInstruction
              ? { systemInstruction: request.systemInstruction }
              : {}),
            ...(candidate.model === "gemini-4-hydrogen"
              ? { thinkingConfig: { thinkingLevel } }
              : {}),
            ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}),
            ...(request.useSearch ? { tools: [{ googleSearch: {} }] } : {}),
            abortSignal: AbortSignal.timeout(geminiStreamTimeoutMs),
          };

          const streamResponse = await ai.models.generateContentStream({
            model: candidate.model,
            contents: geminiContents,
            config,
          });

          const allChunks: unknown[] = [];
          for await (const chunk of streamResponse) {
            if (chunk.text) {
              emittedAnyText = true;
              fullText += chunk.text;
              request.onDelta(chunk.text);
            }
            const gChunks =
              chunk.candidates?.[0]?.groundingMetadata?.groundingChunks;
            if (Array.isArray(gChunks) && gChunks.length > 0) {
              allChunks.push(...gChunks);
            }
          }

          if (emittedAnyText) {
            this.recordSuccess("gemini", candidate.model, Date.now() - startedAt);
            return {
              text: fullText,
              provider: "gemini",
              model: candidate.model,
              sources: extractGroundingSources(allChunks),
              attempts,
            };
          }

          this.markModelCooldown("gemini", candidate.model, 45 * 1000, false);
          lastError = new Error(
            `Google Gemini (${candidate.model}) returned an empty stream.`
          );
          continue;
        }

        // OpenAI-compatible streaming (NVIDIA, Groq, Mistral, OpenAI, OpenRouter, Cerebras, Local, Free Cloud)
        const oaCandidate = candidate.openAi!;
        const useStreamingRequest = oaCandidate.provider !== "free-cloud";
        const upstream = await fetchOpenAiCandidate(
          oaCandidate,
          buildOpenAiRequestBody(
            oaCandidate,
            openAiMessages,
            speedMode,
            useStreamingRequest,
            {
              temperature: request.temperature,
              maxTokens: request.maxTokens,
            }
          ),
          useStreamingRequest ? "text/event-stream" : "application/json"
        );

        if (!upstream.ok || !upstream.body) {
          const errText = await upstream.text().catch(() => "");
          const retryAfterHeader = upstream.headers.get("retry-after");
          const err = new Error(
            `${oaCandidate.providerLabel} (${oaCandidate.model}) error (${upstream.status}): ${errText.slice(0, 220) || upstream.statusText}`
          );
          lastError = err;

          if (
            upstream.status === 401 ||
            upstream.status === 402 ||
            upstream.status === 403
          ) {
            authFailedProviders.add(oaCandidate.provider);
            if (oaCandidate.provider !== "free-cloud") {
              this.markProviderAuthCooldown(oaCandidate.provider, 15 * 60 * 1000);
            }
            continue;
          }

          const is429 = isQuotaOrRateLimitError(err, upstream.status);
          this.markModelCooldown(
            oaCandidate.provider,
            oaCandidate.model,
            this.getCooldownMsForError(err, upstream.status, retryAfterHeader),
            is429
          );
          continue;
        }

        const contentType = upstream.headers.get("content-type") || "";
        if (!useStreamingRequest || contentType.includes("application/json")) {
          const data = (await upstream.json()) as {
            choices?: Array<{ message?: { content?: string | null } }>;
          };
          const reply = stripThinkingTags(
            data.choices?.[0]?.message?.content || ""
          );
          if (reply) {
            emittedAnyText = true;
            fullText = reply;
            request.onDelta(reply);
            this.recordSuccess(
              oaCandidate.provider,
              oaCandidate.model,
              Date.now() - startedAt
            );
            return {
              text: fullText,
              provider: oaCandidate.provider,
              model: oaCandidate.model,
              sources: [],
              attempts,
            };
          }

          this.markModelCooldown(
            oaCandidate.provider,
            oaCandidate.model,
            45 * 1000,
            false
          );
          lastError = new Error(
            `${oaCandidate.providerLabel} (${oaCandidate.model}) returned an empty response.`
          );
          continue;
        }

        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let insideThink = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const payloadStr = line.slice(5).trim();
            if (!payloadStr || payloadStr === "[DONE]") continue;
            try {
              const parsed = JSON.parse(payloadStr) as {
                choices?: Array<{ delta?: { content?: string | null } }>;
              };
              let delta = parsed.choices?.[0]?.delta?.content || "";
              if (!delta) continue;

              if (delta.includes("<think>")) {
                insideThink = true;
                delta = delta.split("<think>")[0] || "";
              }
              if (insideThink) {
                if (delta.includes("</think>")) {
                  insideThink = false;
                  delta = delta.split("</think>").slice(1).join("");
                } else {
                  delta = "";
                }
              }

              if (delta) {
                emittedAnyText = true;
                fullText += delta;
                request.onDelta(delta);
              }
            } catch {
              // Ignore partial or non-JSON SSE metadata frames
            }
          }
        }

        if (emittedAnyText) {
          this.recordSuccess(
            oaCandidate.provider,
            oaCandidate.model,
            Date.now() - startedAt
          );
          return {
            text: fullText,
            provider: oaCandidate.provider,
            model: oaCandidate.model,
            sources: [],
            attempts,
          };
        }

        this.markModelCooldown(
          oaCandidate.provider,
          oaCandidate.model,
          45 * 1000,
          false
        );
        lastError = new Error(
          `${oaCandidate.providerLabel} (${oaCandidate.model}) returned an empty stream.`
        );
      } catch (err) {
        if (emittedAnyText) {
          throw err;
        }
        const errorObj = err instanceof Error ? err : new Error(String(err));
        lastError = errorObj;

        if (isAuthOrBillingError(errorObj) && candidate.provider !== "free-cloud") {
          authFailedProviders.add(candidate.provider);
          this.markProviderAuthCooldown(candidate.provider, 15 * 60 * 1000);
        } else {
          const is429 = isQuotaOrRateLimitError(errorObj);
          this.markModelCooldown(
            candidate.provider,
            candidate.model,
            this.getCooldownMsForError(errorObj),
            is429
          );
        }
      } finally {
        health.activeInFlight = Math.max(0, health.activeInFlight - 1);
      }
    }

    throw (
      lastError ||
      new Error("All configured AI models are temporarily busy. Please retry shortly.")
    );
  }

  /**
   * Express SSE streaming convenience helper backed by the unified load-balanced failover pool.
   */
  public async streamToExpressSse(
    request: GatewayChatRequest,
    res: express.Response
  ): Promise<void> {
    let headersFlushed = false;
    const result = await this.streamText({
      ...request,
      onDelta: (delta) => {
        if (!headersFlushed) {
          headersFlushed = true;
          res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
          res.setHeader("Cache-Control", "no-cache, no-transform");
          res.setHeader("Connection", "keep-alive");
          res.flushHeaders?.();
        }
        res.write(`data: ${JSON.stringify({ delta })}\n\n`);
      },
    });

    if (!headersFlushed) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();
    }

    res.write(
      `data: ${JSON.stringify({
        done: true,
        sources: result.sources,
        provider: result.provider,
        model: result.model,
        attempts: result.attempts,
      })}\n\n`
    );
    res.end();
  }

  /**
   * Returns safe, key-free status summary for `/api/providers` including active model counts and load-balancer stats.
   */
  public getProviderSummary() {
    const groqCount = hasGroqKey()
      ? Array.from(
          new Set([...parseEnvModelList(process.env.GROQ_MODELS), ...GROQ_MODELS])
        ).length
      : 0;
    const nvidiaCount = hasNvidiaKey()
      ? Array.from(
          new Set([
            ...getNvidiaCandidateModels("fast"),
            ...getNvidiaCandidateModels("detailed"),
          ])
        ).length
      : 0;
    const mistralCount = hasMistralKey()
      ? Array.from(
          new Set([
            ...parseEnvModelList(process.env.MISTRAL_MODELS),
            ...MISTRAL_MODELS,
          ])
        ).length
      : 0;
    const openRouterCount = hasOpenRouterKey()
      ? Array.from(
          new Set([
            ...parseEnvModelList(process.env.OPENROUTER_MODELS),
            ...OPENROUTER_MODELS,
          ])
        ).length
      : 0;
    const cerebrasCount = hasCerebrasKey()
      ? Array.from(
          new Set([
            ...parseEnvModelList(process.env.CEREBRAS_MODELS),
            ...CEREBRAS_MODELS,
          ])
        ).length
      : 0;
    const openAiCount = hasOpenAiKey()
      ? Array.from(
          new Set([
            ...parseEnvModelList(process.env.OPENAI_MODELS),
            ...OPENAI_MODELS,
          ])
        ).length
      : 0;
    const freeCloudCount = FREE_CLOUD_MODELS.length;

    const extraProviders: string[] = [];
    if (hasGroqKey()) extraProviders.push("Groq");
    if (hasNvidiaKey()) extraProviders.push("NVIDIA NIM");
    if (hasMistralKey()) extraProviders.push("Mistral AI");
    if (hasOpenRouterKey()) extraProviders.push("OpenRouter");
    if (hasCerebrasKey()) extraProviders.push("Cerebras");
    if (hasOpenAiKey()) extraProviders.push("OpenAI");
    extraProviders.push("Free Cloud AI (Unlimited)");
    if (hasLocalLlmServer()) extraProviders.push("Local LLM Server");

    const geminiCount = hasGeminiKey() ? GEMINI_TEXT_MODELS.length : 0;
    const fallbackCount =
      groqCount +
      nvidiaCount +
      mistralCount +
      openRouterCount +
      cerebrasCount +
      openAiCount +
      freeCloudCount +
      (hasLocalLlmServer() ? getLocalLlmModels().length : 0);

    return {
      geminiConfigured: hasGeminiKey(),
      groqConfigured: hasGroqKey(),
      groqModelCount: groqCount,
      nvidiaConfigured: hasNvidiaKey(),
      nvidiaModelCount: nvidiaCount,
      mistralConfigured: hasMistralKey(),
      mistralModelCount: mistralCount,
      openRouterConfigured: hasOpenRouterKey(),
      openRouterModelCount: openRouterCount,
      cerebrasConfigured: hasCerebrasKey(),
      cerebrasModelCount: cerebrasCount,
      openAiConfigured: hasOpenAiKey(),
      openAiModelCount: openAiCount,
      freeCloudConfigured: true,
      freeCloudModelCount: freeCloudCount,
      localServerConfigured: hasLocalLlmServer(),
      fallbackPoolConfigured: true,
      extraProviders,
      totalActiveModels: geminiCount + fallbackCount,
      nvidiaModel: getNvidiaModel("fast"),
      nvidiaMathModel: getNvidiaModel("detailed"),
      loadBalancing: "round-robin-failover",
    };
  }
}

/** Singleton server-side unified LLM gateway instance */
export const llmGateway = new LlmGateway();

// Convenience wrappers delegating directly to the unified `llmGateway` singleton
export function isModelCoolingDown(provider: string, model: string): boolean {
  return llmGateway.isModelCoolingDown(provider, model);
}

export function markModelCooldown(
  provider: string,
  model: string,
  ms: number,
  is429 = false
): void {
  llmGateway.markModelCooldown(provider, model, ms, is429);
}

export function orderByCooldown<T>(
  items: T[],
  getKey: (item: T) => { provider: string; model: string }
): T[] {
  return llmGateway.orderByCooldown(items, getKey);
}

export function getCooldownMsForError(
  err: unknown,
  status?: number,
  retryAfterHeader?: string | null
): number {
  return llmGateway.getCooldownMsForError(err, status, retryAfterHeader);
}

export function getFallbackPoolCandidates(
  speedMode: "fast" | "detailed" = "fast",
  providerFilter?: FallbackProviderId
): ModelCandidate[] {
  return llmGateway.getFallbackPoolCandidates(speedMode, providerFilter);
}

export function getProviderSummary() {
  return llmGateway.getProviderSummary();
}

export function parseJsonFromText<T = Record<string, unknown>>(raw: string): T {
  const cleaned = stripThinkingTags(raw)
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    }
    throw new Error("Could not parse structured JSON response from AI model.");
  }
}

export async function callFallbackPoolChat(
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  speedMode: "fast" | "detailed" = "fast",
  options?: {
    temperature?: number;
    maxTokens?: number;
    providerFilter?: FallbackProviderId;
  }
): Promise<{ text: string; provider: LlmProviderId; model: string }> {
  const result = await llmGateway.generateText({
    messages,
    speedMode,
    engine: options?.providerFilter ?? "auto",
    temperature: options?.temperature,
    maxTokens: options?.maxTokens,
    allowFailoverFromPreferred: !options?.providerFilter,
  });
  return {
    text: result.text,
    provider: result.provider,
    model: result.model,
  };
}

export async function streamFallbackPoolChat(
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  speedMode: "fast" | "detailed",
  res: express.Response,
  providerFilter?: FallbackProviderId
): Promise<void> {
  await llmGateway.streamToExpressSse(
    {
      messages,
      speedMode,
      engine: providerFilter ?? "auto",
      allowFailoverFromPreferred: !providerFilter,
    },
    res
  );
}

export async function callFallbackPoolJson<T>(
  systemInstruction: string,
  userPrompt: string,
  schemaDescription: string
): Promise<T> {
  const candidates = llmGateway.getFallbackPoolCandidates("fast");
  if (candidates.length === 0) {
    throw new Error(
      "No fallback AI provider key is configured for structured generation."
    );
  }

  let lastError: Error | null = null;
  const authFailedProviders = new Set<FallbackProviderId>();
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    {
      role: "system",
      content: `${systemInstruction} Return ONLY valid JSON matching this schema with no markdown fences or commentary:\n${schemaDescription}`,
    },
    { role: "user", content: userPrompt },
  ];

  for (const candidate of candidates) {
    if (authFailedProviders.has(candidate.provider)) continue;

    const startedAt = Date.now();
    try {
      const response = await fetchOpenAiCandidate(
        candidate,
        buildOpenAiRequestBody(candidate, messages, "fast", false, {
          temperature: 0.2,
          maxTokens: 2048,
        })
      );

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const retryAfterHeader = response.headers.get("retry-after");
        lastError = new Error(
          `${candidate.providerLabel} (${candidate.model}) error (${response.status}): ${errText.slice(0, 220) || response.statusText}`
        );
        if (response.status === 401 || response.status === 402 || response.status === 403) {
          authFailedProviders.add(candidate.provider);
          if (candidate.provider !== "free-cloud") {
            llmGateway.markProviderAuthCooldown(candidate.provider, 15 * 60 * 1000);
          }
          continue;
        }
        const is429 = isQuotaOrRateLimitError(lastError, response.status);
        llmGateway.markModelCooldown(
          candidate.provider,
          candidate.model,
          llmGateway.getCooldownMsForError(lastError, response.status, retryAfterHeader),
          is429
        );
        continue;
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const rawContent = data.choices?.[0]?.message?.content || "";
      if (!rawContent.trim()) {
        llmGateway.markModelCooldown(candidate.provider, candidate.model, 45 * 1000, false);
        continue;
      }
      const parsed = parseJsonFromText<T>(rawContent);
      llmGateway.recordSuccess(candidate.provider, candidate.model, Date.now() - startedAt);
      return parsed;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const is429 = isQuotaOrRateLimitError(lastError);
      llmGateway.markModelCooldown(
        candidate.provider,
        candidate.model,
        llmGateway.getCooldownMsForError(lastError),
        is429
      );
    }
  }

  throw lastError || new Error("No AI model returned valid structured JSON.");
}

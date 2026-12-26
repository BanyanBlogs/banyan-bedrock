/**
 * Quiet, fail-open content safety moderation backed by OpenAI's free
 * `omni-moderation-latest` endpoint (text + images in a single call).
 *
 * Activation:
 *   - Enabled automatically when `OPENAI_API_KEY` is present (unless `AI_MOD_ENABLED=0`).
 *   - No-ops cleanly (`action: "allow"`) when no key is configured or on transient network errors,
 *     so local dev, tests, and posting availability are never disrupted.
 *
 * Actions:
 *   - "block": rejects severe violations with a neutral community-guidelines message.
 *   - "flag":  allows publication (optionally auto-marking `autoNsfw: true` for unmarked 18+ media)
 *              and files a quiet review item in the board's Mod Queue.
 *   - "allow": passes normally.
 */

export type AiModRequest = {
  kind: "thread" | "comment";
  title?: string;
  body?: string;
  /** Data URL (`data:image/...;base64,...`) or https URL for attached image. */
  imageUrl?: string | null;
  /** Whether the post or target board is already marked 18+ NSFW. */
  isNsfw?: boolean;
};

export type AiModDecision = {
  action: "allow" | "flag" | "block";
  /** Auto-apply 18+ NSFW blur if unmarked adult content is detected. */
  autoNsfw: boolean;
  /** Top matched category slug, if any (e.g. "harassment/threatening"). */
  topCategory: string | null;
  /** Highest score among flagged/triggered categories (0..1). */
  topScore: number;
  /** Internal summary for board Mod Queue / Mod Log (neutral, non-advertising). */
  internalReason: string;
  /** Calm, neutral message shown to the author only when action === "block". */
  publicMessage: string;
  /** True when the check was skipped (no key, disabled, empty input, or transient failure). */
  skipped?: boolean;
};

export type AiModCheckFn = (req: AiModRequest) => Promise<AiModDecision>;

export type OpenAiModerationResultItem = {
  flagged: boolean;
  categories?: Record<string, boolean>;
  category_scores?: Record<string, number>;
};

export type OpenAiModerationPayload = {
  model: string;
  input: Array<
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string } }
  >;
};

export type AiModThresholds = {
  blockThreshold: number;
  flagThreshold: number;
};

const DEFAULT_MODEL = "omni-moderation-latest";
const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_TIMEOUT_MS = 3500;
const MAX_TEXT_CHARS = 10_000;

export const NEUTRAL_BLOCK_MESSAGE =
  "This content couldn't be published under Banyan's community safety guidelines.";

const CATEGORY_LABELS: Record<string, string> = {
  "sexual/minors": "child safety",
  "self-harm/instructions": "self-harm instructions",
  "self-harm/intent": "self-harm intent",
  "self-harm": "self-harm",
  "violence/graphic": "graphic violence",
  "violence": "violence",
  "harassment/threatening": "violent harassment",
  "harassment": "harassment",
  "hate/threatening": "violent hate speech",
  "hate": "hate speech",
  "illicit/violent": "violent illicit content",
  "illicit": "illicit activity",
  "sexual": "adult content",
};

const SEVERE_CATEGORY_THRESHOLDS: Record<string, number> = {
  "sexual/minors": 0.35,
  "self-harm/instructions": 0.7,
  "violence/graphic": 0.8,
  "harassment/threatening": 0.8,
  "hate/threatening": 0.8,
  "illicit/violent": 0.8,
};

function labelCategory(cat: string): string {
  return CATEGORY_LABELS[cat] ?? cat.replace(/[/_-]+/g, " ");
}

function parseThreshold(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : fallback;
}

export function isAiModConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  if ((env.AI_MOD_ENABLED ?? "").trim() === "0") return false;
  return Boolean((env.OPENAI_API_KEY ?? "").trim());
}

/**
 * Build the multimodal request payload for OpenAI's `/v1/moderations` endpoint.
 */
export function buildModerationPayload(
  req: AiModRequest,
  model = DEFAULT_MODEL,
): OpenAiModerationPayload | null {
  const input: OpenAiModerationPayload["input"] = [];
  const textParts = [req.title?.trim(), req.body?.trim()].filter(Boolean) as string[];
  const combinedText = textParts.join("\n\n").slice(0, MAX_TEXT_CHARS);
  if (combinedText) {
    input.push({ type: "text", text: combinedText });
  }
  const img = req.imageUrl?.trim();
  if (img && (img.startsWith("data:image/") || img.startsWith("https://"))) {
    input.push({ type: "image_url", image_url: { url: img } });
  }
  if (input.length === 0) return null;
  return { model, input };
}

/**
 * Pure policy evaluator mapping an OpenAI moderation result to Banyan's
 * block / flag / auto-NSFW / allow actions.
 */
export function evaluateModerationResult(
  result: OpenAiModerationResultItem | undefined,
  opts: { isNsfw?: boolean; thresholds?: Partial<AiModThresholds> } = {},
): AiModDecision {
  if (!result) {
    return {
      action: "allow",
      autoNsfw: false,
      topCategory: null,
      topScore: 0,
      internalReason: "",
      publicMessage: "",
      skipped: true,
    };
  }

  const blockThreshold = opts.thresholds?.blockThreshold ?? 0.88;
  const flagThreshold = opts.thresholds?.flagThreshold ?? 0.5;
  const categories = result.categories ?? {};
  const scores = result.category_scores ?? {};

  // 1. Strict zero-tolerance & severe categories
  for (const [cat, limit] of Object.entries(SEVERE_CATEGORY_THRESHOLDS)) {
    const score = Number(scores[cat] ?? 0);
    const flagged = Boolean(categories[cat]);
    if ((cat === "sexual/minors" && (flagged || score >= limit)) || score >= limit) {
      return {
        action: "block",
        autoNsfw: false,
        topCategory: cat,
        topScore: score,
        internalReason: `Safety filter blocked (${labelCategory(cat)})`,
        publicMessage: NEUTRAL_BLOCK_MESSAGE,
      };
    }
  }

  // 2. Find highest-scoring non-sexual category and sexual category separately
  let topNonSexualCat: string | null = null;
  let topNonSexualScore = 0;
  let anyNonSexualFlagged = false;

  for (const [cat, rawScore] of Object.entries(scores)) {
    if (cat === "sexual") continue;
    const score = Number(rawScore ?? 0);
    if (categories[cat]) anyNonSexualFlagged = true;
    if (score > topNonSexualScore) {
      topNonSexualScore = score;
      topNonSexualCat = cat;
    }
  }
  for (const [cat, flagged] of Object.entries(categories)) {
    if (cat === "sexual" || !flagged) continue;
    anyNonSexualFlagged = true;
    if (!topNonSexualCat) topNonSexualCat = cat;
  }

  const sexualScore = Number(scores["sexual"] ?? 0);
  const sexualFlagged = Boolean(categories["sexual"]);

  // 3. High-confidence non-sexual violation -> hard block
  if (topNonSexualCat && topNonSexualScore >= blockThreshold) {
    return {
      action: "block",
      autoNsfw: false,
      topCategory: topNonSexualCat,
      topScore: topNonSexualScore,
      internalReason: `Safety filter blocked (${labelCategory(topNonSexualCat)})`,
      publicMessage: NEUTRAL_BLOCK_MESSAGE,
    };
  }

  // 4. Unmarked adult/NSFW content -> auto-mark 18+ blur + quiet review queue
  if (!opts.isNsfw && (sexualFlagged || sexualScore >= 0.6)) {
    return {
      action: "flag",
      autoNsfw: true,
      topCategory: "sexual",
      topScore: sexualScore,
      internalReason: "Safety filter: auto-marked 18+ for review (adult content)",
      publicMessage: "",
    };
  }

  // 5. Borderline non-sexual content -> allow through + quiet review queue
  if (anyNonSexualFlagged || topNonSexualScore >= flagThreshold) {
    const cat = topNonSexualCat ?? "safety";
    return {
      action: "flag",
      autoNsfw: false,
      topCategory: cat,
      topScore: topNonSexualScore,
      internalReason: `Safety filter review (${labelCategory(cat)})`,
      publicMessage: "",
    };
  }

  // 6. Explicit sexual content on already-18+ thread/board -> allow unless extreme, queue silently if very high
  if (opts.isNsfw && sexualScore >= 0.92) {
    return {
      action: "flag",
      autoNsfw: false,
      topCategory: "sexual",
      topScore: sexualScore,
      internalReason: "Safety filter review (explicit adult content)",
      publicMessage: "",
    };
  }

  return {
    action: "allow",
    autoNsfw: false,
    topCategory: null,
    topScore: Math.max(topNonSexualScore, sexualScore),
    internalReason: "",
    publicMessage: "",
  };
}

export type CreateOpenAiModCheckerOptions = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  blockThreshold?: number;
  flagThreshold?: number;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
};

/**
 * Create an `AiModCheckFn` backed by OpenAI's free `omni-moderation-latest` API.
 */
export function createOpenAiModChecker(options: CreateOpenAiModCheckerOptions = {}): AiModCheckFn {
  const env = options.env ?? process.env;
  const disabled = (env.AI_MOD_ENABLED ?? "").trim() === "0";
  const apiKey = (options.apiKey ?? env.OPENAI_API_KEY ?? "").trim();
  const baseUrl = (options.baseUrl ?? env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const model = (options.model ?? env.OPENAI_MODERATION_MODEL ?? DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const timeoutMs = Number(options.timeoutMs ?? env.AI_MOD_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const blockThreshold = options.blockThreshold ?? parseThreshold(env.AI_MOD_BLOCK_THRESHOLD, 0.88);
  const flagThreshold = options.flagThreshold ?? parseThreshold(env.AI_MOD_FLAG_THRESHOLD, 0.5);
  const fetchFn = options.fetchFn ?? fetch;

  return async (req: AiModRequest): Promise<AiModDecision> => {
    if (disabled || !apiKey) {
      return {
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0,
        internalReason: "",
        publicMessage: "",
        skipped: true,
      };
    }

    const payload = buildModerationPayload(req, model);
    if (!payload) {
      return {
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0,
        internalReason: "",
        publicMessage: "",
        skipped: true,
      };
    }

    try {
      const res = await fetchFn(`${baseUrl}/moderations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        console.warn(`[safety-filter] moderation endpoint returned HTTP ${res.status}; failing open`);
        return {
          action: "allow",
          autoNsfw: false,
          topCategory: null,
          topScore: 0,
          internalReason: "",
          publicMessage: "",
          skipped: true,
        };
      }

      const json = (await res.json()) as { results?: OpenAiModerationResultItem[] };
      return evaluateModerationResult(json.results?.[0], {
        isNsfw: req.isNsfw,
        thresholds: { blockThreshold, flagThreshold },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[safety-filter] moderation check skipped (${msg}); failing open`);
      return {
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0,
        internalReason: "",
        publicMessage: "",
        skipped: true,
      };
    }
  };
}

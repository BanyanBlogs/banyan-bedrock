export type AutoModRule =
  | { type: "block_word"; values: string[]; raw: string }
  | { type: "flag_word"; values: string[]; raw: string }
  | { type: "block_domain"; values: string[]; raw: string }
  | { type: "allow_domain"; values: string[]; raw: string }
  | { type: "min_account_age_hours"; value: number; raw: string }
  | { type: "min_title_length"; value: number; raw: string }
  | { type: "max_links"; value: number; raw: string }
  | { type: "block_ai"; value: boolean; raw: string }
  | { type: "flag_ai"; value: boolean; raw: string };

export type AutoModParseResult = {
  rules: AutoModRule[];
  errors: Array<{ line: number; text: string; message: string }>;
};

export type AutoModInput = {
  kind: "thread" | "comment";
  title?: string;
  body?: string;
  linkUrl?: string | null;
  aiLabeled?: boolean;
  accountAgeHours: number;
  isMod?: boolean;
};

export type AutoModDecision = {
  action: "allow" | "flag" | "block";
  reason: string | null;
  matchedRule: string | null;
};

export const AUTOMOD_TEMPLATE = `# Plain-text AutoMod rules (one directive per line, # for comments)
# Supported directives:
#   block_word: term1, term2
#   flag_word: term1, term2
#   block_domain: spam.example, bit.ly
#   allow_domain: arxiv.org, github.com
#   min_account_age_hours: 24
#   min_title_length: 10
#   max_links: 3
#   block_ai: true
#   flag_ai: true`;

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function parseBool(raw: string): boolean | null {
  const v = raw.trim().toLowerCase();
  if (v === "true" || v === "yes" || v === "1" || v === "on") return true;
  if (v === "false" || v === "no" || v === "0" || v === "off") return false;
  return null;
}

export function parseAutoModRules(source: string | null | undefined): AutoModParseResult {
  const rules: AutoModRule[] = [];
  const errors: AutoModParseResult["errors"] = [];
  if (!source) return { rules, errors };

  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? "").trim();
    if (!raw || raw.startsWith("#")) continue;
    const colon = raw.indexOf(":");
    if (colon <= 0) {
      errors.push({ line: i + 1, text: raw, message: "Expected `directive: value` format." });
      continue;
    }
    const key = raw.slice(0, colon).trim().toLowerCase();
    const val = raw.slice(colon + 1).trim();
    if (!val) {
      errors.push({ line: i + 1, text: raw, message: `Missing value for \`${key}\`.` });
      continue;
    }

    if (key === "block_word" || key === "flag_word" || key === "block_domain" || key === "allow_domain") {
      const values = splitCsv(val).map((v) => (key.endsWith("domain") ? v.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") : v));
      if (values.length === 0) {
        errors.push({ line: i + 1, text: raw, message: `Provide at least one item for \`${key}\`.` });
        continue;
      }
      rules.push({ type: key, values, raw });
    } else if (key === "min_account_age_hours" || key === "min_title_length" || key === "max_links") {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || n > 100000) {
        errors.push({ line: i + 1, text: raw, message: `\`${key}\` must be a non-negative number.` });
        continue;
      }
      rules.push({ type: key, value: n, raw });
    } else if (key === "block_ai" || key === "flag_ai") {
      const b = parseBool(val);
      if (b === null) {
        errors.push({ line: i + 1, text: raw, message: `\`${key}\` must be true or false.` });
        continue;
      }
      rules.push({ type: key, value: b, raw });
    } else {
      errors.push({ line: i + 1, text: raw, message: `Unknown directive \`${key}\`.` });
    }
  }
  return { rules, errors };
}

function extractUrls(text: string, linkUrl?: string | null): string[] {
  const urls = new Set<string>();
  if (linkUrl && /^https?:\/\//i.test(linkUrl.trim())) {
    urls.add(linkUrl.trim());
  }
  const matches = text.match(/https?:\/\/[^\s<>()[\]"']+/gi) ?? [];
  for (const m of matches) urls.add(m);
  return [...urls];
}

function hostnameOf(urlStr: string): string | null {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function domainMatches(host: string, pattern: string): boolean {
  return host === pattern || host.endsWith(`.${pattern}`);
}

function containsTerm(haystack: string, term: string): boolean {
  if (!term) return false;
  if (/^[a-z0-9_]+$/i.test(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(haystack);
  }
  return haystack.toLowerCase().includes(term.toLowerCase());
}

export function evaluateAutoMod(source: string | null | undefined, input: AutoModInput): AutoModDecision {
  const { rules } = parseAutoModRules(source);
  if (rules.length === 0) return { action: "allow", reason: null, matchedRule: null };

  const title = (input.title ?? "").trim();
  const body = (input.body ?? "").trim();
  const combined = `${title}\n${body}`.trim();
  const urls = extractUrls(combined, input.linkUrl);
  const hosts = urls.map(hostnameOf).filter((h): h is string => Boolean(h));

  // Pass 1: hard blocks (never bypass word/domain/AI blocks; only mods bypass account age)
  for (const rule of rules) {
    if (rule.type === "min_account_age_hours" && !input.isMod && input.accountAgeHours < rule.value) {
      return {
        action: "block",
        reason: `Account must be at least ${rule.value}h old to post here.`,
        matchedRule: rule.raw,
      };
    }
    if (rule.type === "min_title_length" && input.kind === "thread" && title.length < rule.value) {
      return {
        action: "block",
        reason: `Post title must be at least ${rule.value} characters.`,
        matchedRule: rule.raw,
      };
    }
    if (rule.type === "max_links" && urls.length > rule.value) {
      return {
        action: "block",
        reason: `Too many links (${urls.length}; max ${rule.value} allowed).`,
        matchedRule: rule.raw,
      };
    }
    if (rule.type === "block_ai" && rule.value && input.aiLabeled) {
      return {
        action: "block",
        reason: "AI-generated or AI-assisted content is not allowed on this board.",
        matchedRule: rule.raw,
      };
    }
    if (rule.type === "block_word") {
      const hit = rule.values.find((term) => containsTerm(combined, term));
      if (hit) {
        return {
          action: "block",
          reason: `Matched blocked term "${hit}".`,
          matchedRule: rule.raw,
        };
      }
    }
    if (rule.type === "block_domain") {
      const hit = hosts.find((h) => rule.values.some((p) => domainMatches(h, p)));
      if (hit) {
        return {
          action: "block",
          reason: `Links to "${hit}" are blocked on this board.`,
          matchedRule: rule.raw,
        };
      }
    }
    if (rule.type === "allow_domain" && hosts.length > 0) {
      const disallowed = hosts.find((h) => !rule.values.some((p) => domainMatches(h, p)));
      if (disallowed) {
        return {
          action: "block",
          reason: `External domain "${disallowed}" is not in this board's allowed domains.`,
          matchedRule: rule.raw,
        };
      }
    }
  }

  // Pass 2: soft flags (publish post/comment and route to mod queue)
  for (const rule of rules) {
    if (rule.type === "flag_ai" && rule.value && input.aiLabeled) {
      return {
        action: "flag",
        reason: "Marked as AI-assisted (queued for mod review).",
        matchedRule: rule.raw,
      };
    }
    if (rule.type === "flag_word") {
      const hit = rule.values.find((term) => containsTerm(combined, term));
      if (hit) {
        return {
          action: "flag",
          reason: `Matched watched term "${hit}".`,
          matchedRule: rule.raw,
        };
      }
    }
  }

  return { action: "allow", reason: null, matchedRule: null };
}

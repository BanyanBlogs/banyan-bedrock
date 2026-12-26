import type { BranchFlair } from "../api/types.js";

export const MAX_BRANCH_FLAIRS = 15;
export const MAX_FLAIR_LABEL_LEN = 32;

export const FLAIR_COLOR_PRESETS = [
  "#1e5c3a",
  "#2563eb",
  "#7c3aed",
  "#be123c",
  "#b45309",
  "#0f766e",
  "#475569",
  "#9333ea",
] as const;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function normalizeFlairColor(raw: unknown, fallback = "#1e5c3a"): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  return HEX_COLOR_RE.test(s) ? s.toLowerCase() : fallback;
}

export function slugifyFlairId(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base || "flair";
}

export function sanitizeBranchFlairs(input: unknown): BranchFlair[] {
  if (!Array.isArray(input)) return [];
  const out: BranchFlair[] = [];
  const usedIds = new Set<string>();
  for (const item of input) {
    if (out.length >= MAX_BRANCH_FLAIRS) break;
    if (!item || typeof item !== "object") continue;
    const raw = item as { id?: unknown; label?: unknown; color?: unknown };
    const label = typeof raw.label === "string" ? raw.label.trim().slice(0, MAX_FLAIR_LABEL_LEN) : "";
    if (!label) continue;
    const baseId =
      typeof raw.id === "string" && raw.id.trim()
        ? slugifyFlairId(raw.id.trim())
        : slugifyFlairId(label);
    let id = baseId;
    let n = 2;
    while (usedIds.has(id)) {
      id = `${baseId.slice(0, 28)}-${n++}`;
    }
    usedIds.add(id);
    out.push({
      id,
      label,
      color: normalizeFlairColor(raw.color),
    });
  }
  return out;
}

export function parseStoredFlairs(raw: unknown): BranchFlair[] {
  if (Array.isArray(raw)) return sanitizeBranchFlairs(raw);
  if (typeof raw === "string" && raw.trim()) {
    try {
      return sanitizeBranchFlairs(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  return [];
}

export function parseStoredFlair(raw: unknown): BranchFlair | null {
  if (!raw) return null;
  let obj: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return null;
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const sanitized = sanitizeBranchFlairs([obj]);
  return sanitized[0] ?? null;
}

export function resolveFlairById(
  flairs: readonly BranchFlair[],
  flairId: string | null | undefined,
): BranchFlair | null {
  if (!flairId || typeof flairId !== "string") return null;
  const clean = flairId.trim().toLowerCase();
  if (!clean) return null;
  return flairs.find((f) => f.id.toLowerCase() === clean) ?? null;
}

import { useEffect, type CSSProperties } from "react";
import type { api, ApiResponse } from "../api";

export const FIELDS = {
  appeal: { reason: { maxLength: 500 } },
  report: { reason: { maxLength: 500 } },
  updateBranch: { description: { maxLength: 400 }, rules: { maxLength: 1000 }, automodRules: { maxLength: 4000 } },
  resolveReport: { note: { maxLength: 500 } },
  createComment: { body: { maxLength: 5000 } },
  search: { q: { maxLength: 120 } },
  saveProfile: { name: { maxLength: 60 }, handle: { maxLength: 24 }, bio: { maxLength: 280 }, location: { maxLength: 60 } },
  createBranch: { name: { maxLength: 60 }, slug: { maxLength: 32 }, description: { maxLength: 400 }, rules: { maxLength: 1000 } },
  createThread: { title: { maxLength: 200 }, body: { maxLength: 10000 }, linkUrl: { maxLength: 500 } },
};

export type Bootstrap = ApiResponse<typeof api, "bootstrap">;
export type Branch = Bootstrap["branches"][number];
export type Profile = NonNullable<Bootstrap["me"]>;
export type Thread = ApiResponse<typeof api, "getFeed">["threads"][number];
export type Comment = ApiResponse<typeof api, "getThread">["comments"][number];

export type View =
  | { kind: "feed" }
  | { kind: "branches" }
  | { kind: "branch"; slug: string }
  | { kind: "thread"; id: number; branchSlug?: string }
  | { kind: "profile"; handle: string }
  | { kind: "search" }
  | { kind: "hashtag"; tag: string }
  | { kind: "saved" }
  | { kind: "drafts" }
  | { kind: "history" }
  | { kind: "inbox"; tab?: "replies" | "chat"; chatHandle?: string }
  | { kind: "mod" }
  | { kind: "settings" }
  | { kind: "about" };

export type Sort = "hot" | "new" | "top" | "active";

export type Draft = {
  id: string;
  handle: string;
  branchSlug: string;
  title: string;
  body: string;
  linkUrl: string;
  updatedAt: string;
};

const DRAFTS_KEY = "banyan-drafts-v1";
export function readAllDrafts(): Draft[] {
  try {
    const raw = localStorage.getItem(DRAFTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Draft[]) : [];
  } catch { return []; }
}
export function writeAllDrafts(list: Draft[]) {
  try { localStorage.setItem(DRAFTS_KEY, JSON.stringify(list)); } catch { /* quota/private */ }
}
export function loadDraftsFor(handle: string | null | undefined): Draft[] {
  if (!handle) return [];
  return readAllDrafts()
    .filter((d) => d.handle === handle)
    .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
}
export function upsertDraft(draft: Omit<Draft, "updatedAt">): Draft {
  const saved: Draft = { ...draft, updatedAt: new Date().toISOString() };
  const all = readAllDrafts().filter((d) => d.id !== saved.id);
  all.unshift(saved);
  writeAllDrafts(all);
  return saved;
}
export function removeDraftById(id: string) {
  writeAllDrafts(readAllDrafts().filter((d) => d.id !== id));
}

export const BANNER_PATTERNS: { id: "roots" | "canopy" | "rings" | "plain"; label: string }[] = [
  { id: "roots", label: "Roots" },
  { id: "canopy", label: "Canopy" },
  { id: "rings", label: "Rings" },
  { id: "plain", label: "Solid" },
];

export const COLOR_PRESETS: { id: string; label: string; accent: string }[] = [
  { id: "canopy", label: "Green", accent: "#1e5c3a" },
  { id: "bark", label: "Brown", accent: "#7a4a2b" },
  { id: "marigold", label: "Gold", accent: "#c47f12" },
  { id: "dusk", label: "Purple", accent: "#4a4a7a" },
  { id: "river", label: "River", accent: "#315c7a" },
  { id: "clay", label: "Clay", accent: "#b4552d" },
  { id: "moss", label: "Moss", accent: "#5c7a3a" },
];

export function errMsg(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^SpaceActionError:\s*/, "");
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - +new Date(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function bannerStyle(accent: string, pattern: string): CSSProperties {
  if (pattern === "plain") return { background: accent };
  if (pattern === "rings") {
    return { background: `repeating-radial-gradient(circle at 85% 120%, ${accent} 0 14px, ${accent}cc 14px 28px, ${accent}99 28px 42px)` };
  }
  if (pattern === "canopy") {
    return { background: `radial-gradient(circle at 18% 0%, ${accent} 0 34%, transparent 35%), radial-gradient(circle at 55% -10%, ${accent}d9 0 40%, transparent 41%), radial-gradient(circle at 88% 0%, ${accent} 0 32%, transparent 33%), linear-gradient(${accent}66, ${accent}66)` };
  }
  // roots: vertical strands dropping from a canopy band
  return { background: `repeating-linear-gradient(90deg, ${accent} 0 3px, transparent 3px 26px), linear-gradient(${accent} 0 42%, ${accent}55 42% 100%)` };
}

export interface Ctx {
  me: Profile | null;
  branches: Branch[];
  go: (v: View) => void;
  invalidate: () => void;
  resetSessionCache: () => void;
  notify: (s: string) => void;
  needProfile: (then: () => void) => void;
  openThreadForm: (slug?: string, draft?: { id?: string; title?: string; body?: string; linkUrl?: string }) => void;
  openProfileForm: () => void;
  canWrite: boolean;
  compact: boolean;
  oled: boolean;
}

export const QUICK_REASONS = ["Spam", "Rude or unkind", "Off-topic", "Breaks board rules"];
export const QUICK_BAN_REASONS = ["Repeated spam", "Unkind or harassing", "Breaking board rules"];
export const QUICK_RESOLVE_NOTES = ["Removed the post", "Looks fine — no issue", "Spoke with the author"];

export function useRobotsMeta(noindex: boolean) {
  useEffect(() => {
    const existing = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (!noindex) {
      if (existing) existing.remove();
      return;
    }
    const meta = existing ?? document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    if (!existing) document.head.appendChild(meta);
    return () => {
      meta.remove();
    };
  }, [noindex]);
}

export const inputCls = "mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[16px] sm:text-sm focus:border-[var(--accent)] focus:outline-none";
export const labelCls = "text-sm font-semibold";

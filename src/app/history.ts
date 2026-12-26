import type { View } from "./shared";

export const HISTORY_STORAGE_KEY = "banyan-history-v1";
export const RECENT_SEARCHES_KEY = "banyan-recent-searches-v1";
export const MAX_HISTORY_ITEMS = 50;
export const MAX_RECENT_SEARCHES = 5;

export type HistoryEntry = {
  path: string;
  kind: View["kind"];
  title: string;
  subtitle?: string;
  visitedAt: string;
};

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readHistory(): HistoryEntry[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as HistoryEntry[])
      .filter((x) => x && typeof x.path === "string" && typeof x.title === "string")
      .slice(0, MAX_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

function writeHistory(entries: HistoryEntry[]): HistoryEntry[] {
  const trimmed = entries.slice(0, MAX_HISTORY_ITEMS);
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
      if (typeof window !== "undefined") window.dispatchEvent(new Event("banyan:history"));
    } catch {
      /* quota/private mode */
    }
  }
  return trimmed;
}

export function recordHistory(entry: Omit<HistoryEntry, "visitedAt">): HistoryEntry[] {
  if (entry.kind === "history") return readHistory();
  const existing = readHistory();
  const prev = existing.find((e) => e.path === entry.path);
  const next: HistoryEntry = {
    path: entry.path,
    kind: entry.kind,
    // Keep a richer previously-resolved title if the new one is generic
    title: entry.title || prev?.title || entry.path,
    subtitle: entry.subtitle ?? prev?.subtitle,
    visitedAt: new Date().toISOString(),
  };
  return writeHistory([next, ...existing.filter((e) => e.path !== entry.path)]);
}

export function updateHistoryTitle(path: string, title: string, subtitle?: string): HistoryEntry[] {
  const cleanTitle = title.trim();
  if (!cleanTitle) return readHistory();
  const existing = readHistory();
  const idx = existing.findIndex((e) => e.path === path);
  if (idx < 0) {
    return recordHistory({ path, kind: path.includes("/thread/") ? "thread" : "branch", title: cleanTitle, subtitle });
  }
  const current = existing[idx]!;
  existing[idx] = { ...current, title: cleanTitle, subtitle: subtitle ?? current.subtitle };
  return writeHistory(existing);
}

export function removeHistoryItem(path: string): HistoryEntry[] {
  return writeHistory(readHistory().filter((e) => e.path !== path));
}

export function clearHistory(): HistoryEntry[] {
  return writeHistory([]);
}

export type RecentBoardVisit = {
  slug: string;
  visitedAt: string;
  path: string;
};

export function extractBoardSlugFromPath(path: string): string | null {
  const m = path.match(/^\/b\/([^/?#]+)/i);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return m[1].toLowerCase();
  }
}

export function readRecentlyVisitedBoards(limit = 8): RecentBoardVisit[] {
  const seen = new Set<string>();
  const out: RecentBoardVisit[] = [];
  for (const item of readHistory()) {
    const slug = extractBoardSlugFromPath(item.path);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, visitedAt: item.visitedAt, path: `/b/${encodeURIComponent(slug)}` });
    if (out.length >= limit) break;
  }
  return out;
}

export function readRecentSearches(): string[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

function writeRecentSearches(list: string[]): string[] {
  const trimmed = list.slice(0, MAX_RECENT_SEARCHES);
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(trimmed));
    } catch {
      /* quota/private mode */
    }
  }
  return trimmed;
}

export function recordRecentSearch(query: string): string[] {
  const clean = query.trim();
  if (!clean) return readRecentSearches();
  const existing = readRecentSearches();
  const deduped = existing.filter((q) => q.toLowerCase() !== clean.toLowerCase());
  return writeRecentSearches([clean, ...deduped]);
}

export function removeRecentSearch(query: string): string[] {
  return writeRecentSearches(readRecentSearches().filter((q) => q.toLowerCase() !== query.toLowerCase()));
}

export function clearRecentSearches(): string[] {
  return writeRecentSearches([]);
}

export function readRecentInterestTags(limit = 8): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: string) => {
    const clean = raw.trim().replace(/^#/, "").toLowerCase();
    if (!clean || clean.length < 2 || clean.length > 32 || !/^[a-z0-9_-]+$/.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  for (const item of readHistory()) {
    const m = item.path.match(/^\/tag\/([^/?#]+)/i);
    if (m?.[1]) {
      try { add(decodeURIComponent(m[1])); } catch { add(m[1]); }
    }
    if (out.length >= limit) return out;
  }
  for (const q of readRecentSearches()) {
    for (const token of q.split(/\s+/)) {
      if (token.startsWith("#") || /^[a-z0-9_-]{3,24}$/i.test(token)) {
        add(token);
      }
      if (out.length >= limit) return out;
    }
  }
  return out;
}


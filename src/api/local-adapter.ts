/* Standalone data layer for Banyan.
 *
 * The hosted Muse build talks to typed server actions backed by SQLite
 * and blob storage (see server-reference/). This adapter implements the
 * same action surface in the browser so the UI runs with no private
 * runtime: all state lives in localStorage, photos are data URLs, and
 * accounts are LOCAL DEMO AUTH — a password is required to create or
 * sign back into a profile, stored only as a SHA-256 hash in this
 * browser. That is not real security; for a public deployment replace
 * each function here with a fetch() to your own API with server-side
 * auth. The request/response shapes are the contract.
 *
 * Seeded on first run: the eight starter communities, nothing else.
 * Clear the "banyan-standalone-v1" localStorage key for a clean slate.
 */

import { parseStoredFlair, parseStoredFlairs, resolveFlairById, sanitizeBranchFlairs } from "../lib/flairs";
import type { BranchFlair } from "./types";

export type ApiResponse<T, K extends keyof T> =
  T[K] extends (...args: never[]) => Promise<infer R> ? R : never;

// ---------- stored rows ----------
type ProfileRow = {
  id: number; handle: string; name: string; bio: string; location: string;
  contact?: string;
  theme: string; accent: string; pattern: string; avatarUrl: string | null;
  bannerUrl?: string | null;
  hideFromSearch?: boolean;
  activityVisibility?: "public" | "followers" | "private";
  dmPolicy?: "everyone" | "followers" | "none";
  showOnline?: boolean;
  isSpaceOwner: boolean; createdAt: string; passwordHash: string;
};
type BranchRow = {
  id: number; slug: string; name: string; description: string; rules: string; automodRules?: string;
  flairs?: BranchFlair[];
  accent: string; isStarter: boolean; ownerId: number | null; nsfw?: boolean; createdAt: string;
};
type ThreadRow = {
  id: number; branchId: number | null; authorId: number; title: string; body: string;
  linkUrl: string | null; imageUrl: string | null; flair?: BranchFlair | null; nsfw?: boolean; aiLabeled?: boolean;
  pinned?: boolean; locked?: boolean; lockedReason?: string | null;
  removedReason: string | null; removedById: number | null;
  createdAt: string; editedAt?: string | null; lastActivityAt: string;
};
type CommentRow = {
  id: number; threadId: number; parentId: number | null; authorId: number;
  body: string; aiLabeled?: boolean; removedReason: string | null; removedById: number | null;
  createdAt: string; editedAt?: string | null;
};
type ReportRow = {
  id: number; branchId: number; reporterId: number;
  targetType: "thread" | "comment"; targetId: number;
  kind: "report" | "appeal"; reason: string;
  status: "open" | "resolved" | "dismissed"; resolutionNote: string | null;
  createdAt: string;
};
type LogRow = {
  id: number; branchId: number; actorId: number | null; action: string;
  targetType: string; targetId: number | null; reason: string; createdAt: string;
};
type Db = {
  profiles: ProfileRow[]; branches: BranchRow[];
  members: { branchId: number; profileId: number }[];
  mods: { branchId: number; profileId: number }[];
  threads: ThreadRow[]; comments: CommentRow[];
  votes: { profileId: number; targetType: "thread" | "comment"; targetId: number; value: number }[];
  saves: { profileId: number; threadId: number; folderId?: number | null }[];
  saveFolders?: { id: number; profileId: number; name: string; createdAt: string }[];
  bans?: { id: number; branchId: number; profileId: number; bannedById: number; reason: string; createdAt: string }[];
  messages?: { id: number; fromId: number; toId: number; body: string; readAt: string | null; createdAt: string }[];
  blocks?: { blockerId: number; blockedId: number }[];
  follows?: { followerId: number; followeeId: number; createdAt: string }[];
  reports: ReportRow[]; modLog: LogRow[];
  sessionProfileId: number | null;
  nextId: number;
};

import { STARTER_BOARDS } from "./starter-boards";
import {
  rankForYouThreads,
  sanitizeSignalList,
  sortThreadsWithRanking,
  type ForYouContext,
  type RankOptions,
} from "../lib/ranking";

const STORAGE_KEY = "banyan-standalone-v1";
const PALETTE_ACCENTS: Record<string, string> = {
  canopy: "#1e5c3a", bark: "#7a4a2b", marigold: "#c47f12", dusk: "#4a4a7a",
  river: "#315c7a", clay: "#b4552d", moss: "#5c7a3a",
};
const STARTERS = STARTER_BOARDS;

function seed(): Db {
  const now = new Date().toISOString();
  return {
    profiles: [],
    branches: STARTERS.map((s, i) => ({ ...s, id: i + 1, isStarter: true, ownerId: null, createdAt: now })),
    members: [], mods: [], threads: [], comments: [], votes: [], saves: [], saveFolders: [], bans: [], messages: [], blocks: [], follows: [],
    reports: [], modLog: [], sessionProfileId: null, nextId: Math.max(1000, STARTERS.length + 100),
  };
}
function load(): Db {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const db = JSON.parse(raw) as Db;
      // Migrate legacy starter board b/meta -> b/banyanboards
      const legacy = db.branches?.find((b) => b.slug === "meta" && b.isStarter);
      if (legacy && !db.branches.some((b) => b.slug === "banyanboards")) {
        legacy.slug = "banyanboards";
        legacy.name = "Banyan Boards";
        save(db);
      }
      return db;
    }
  } catch { /* corrupted/blocked storage: reseed */ }
  const db = seed();
  save(db);
  return db;
}
function save(db: Db) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); } catch { /* quota/private mode */ }
}
const nowIso = () => new Date().toISOString();
async function hashPassword(handle: string, password: string): Promise<string> {
  const bytes = new TextEncoder().encode(`banyan:${handle}:${password}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- summaries (same shapes as server-reference/actions.ts) ----------
function meOf(db: Db): ProfileRow | null {
  return db.profiles.find((p) => p.id === db.sessionProfileId) ?? null;
}
function requireMe(db: Db): ProfileRow {
  const me = meOf(db);
  if (!me) throw new Error("Create a profile first.");
  return me;
}
function normalizeContact(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.includes("@")) return trimmed.toLowerCase();
  return trimmed.replace(/[^\d+]/g, "");
}
function isValidContact(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) return true;
  const digits = trimmed.replace(/\D/g, "");
  return /^[\d+\-().\s]{7,20}$/.test(trimmed) && digits.length >= 7 && digits.length <= 15;
}

function profileSummary(db: Db, p: ProfileRow, includePrivate = false) {
  return {
    id: p.id, handle: p.handle, name: p.name, bio: p.bio, location: p.location,
    contact: includePrivate ? (p.contact ?? "") : null,
    theme: p.theme, accent: p.accent, pattern: p.pattern, avatarUrl: p.avatarUrl,
    bannerUrl: p.bannerUrl ?? null,
    hideFromSearch: p.hideFromSearch ?? true,
    activityVisibility: (p.activityVisibility ?? "public") as "public" | "followers" | "private",
    dmPolicy: (p.dmPolicy ?? "everyone") as "everyone" | "followers" | "none",
    showOnline: p.showOnline ?? true,
    followerCount: (db.follows ?? []).filter((f) => f.followeeId === p.id).length,
    followingCount: (db.follows ?? []).filter((f) => f.followerId === p.id).length,
    isSpaceOwner: p.isSpaceOwner, createdAt: p.createdAt,
    threadCount: db.threads.filter((t) => t.authorId === p.id).length,
    commentCount: db.comments.filter((c) => c.authorId === p.id).length,
  };
}
type ProfileSummary = ReturnType<typeof profileSummary>;
function fallbackProfile(db: Db, id: number): ProfileSummary {
  return profileSummary(db, {
    id, handle: "former-member", name: "Former member", bio: "", location: "",
    theme: "canopy", accent: "#5f7263", pattern: "roots", avatarUrl: null,
    isSpaceOwner: false, createdAt: new Date(0).toISOString(), passwordHash: "",
  });
}
function authorSummary(db: Db, id: number): ProfileSummary {
  const p = db.profiles.find((x) => x.id === id);
  return p ? profileSummary(db, p) : fallbackProfile(db, id);
}
function isModOf(db: Db, me: ProfileRow | null, b: BranchRow): boolean {
  if (!me) return false;
  return me.isSpaceOwner || b.ownerId === me.id ||
    db.mods.some((m) => m.branchId === b.id && m.profileId === me.id);
}
function branchSummary(db: Db, me: ProfileRow | null, b: BranchRow) {
  const owner = b.ownerId ? db.profiles.find((p) => p.id === b.ownerId) : undefined;
  return {
    id: b.id, slug: b.slug, name: b.name, description: b.description, rules: b.rules,
    automodRules: b.automodRules ?? "",
    flairs: parseStoredFlairs(b.flairs),
    accent: b.accent, isStarter: b.isStarter, nsfw: !!b.nsfw,
    memberCount: db.members.filter((m) => m.branchId === b.id).length,
    threadCount: db.threads.filter((t) => t.branchId === b.id && !t.removedReason && !t.nsfw).length,
    joined: !!me && db.members.some((m) => m.branchId === b.id && m.profileId === me.id),
    isOwner: !!me && (b.ownerId === me.id || me.isSpaceOwner),
    isMod: isModOf(db, me, b),
    owner: owner ? profileSummary(db, owner) : null,
    mods: db.mods.filter((m) => m.branchId === b.id)
      .map((m) => db.profiles.find((p) => p.id === m.profileId))
      .filter((p): p is ProfileRow => !!p)
      .map((p) => profileSummary(db, p)),
    createdAt: b.createdAt,
  };
}
const scoreOf = (db: Db, type: "thread" | "comment", id: number) =>
  db.votes.filter((v) => v.targetType === type && v.targetId === id).reduce((s, v) => s + v.value, 0);
const myVoteOf = (db: Db, me: ProfileRow | null, type: "thread" | "comment", id: number) =>
  me ? db.votes.find((v) => v.profileId === me.id && v.targetType === type && v.targetId === id)?.value ?? 0 : 0;

const HASHTAG_RE = /(?:^|[\s([{"'“])#(?=[A-Za-z0-9_]*[A-Za-z_])([A-Za-z0-9_]{2,30})/g;
function extractHashtags(...texts: string[]): string[] {
  const tags = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(HASHTAG_RE)) {
      if (m[1]) tags.add(m[1].toLowerCase());
      if (tags.size >= 10) return [...tags];
    }
  }
  return [...tags];
}
const normalizeTag = (raw: string) => raw.trim().replace(/^#+/, "").toLowerCase();

function canViewAuthorActivity(db: Db, me: ProfileRow | null, authorId: number): boolean {
  if (me?.id === authorId) return true;
  const author = db.profiles.find((p) => p.id === authorId);
  if (!author) return true;
  const vis = author.activityVisibility ?? "public";
  if (vis === "public") return true;
  if (vis === "private") return false;
  return !!me && (db.follows ?? []).some((f) => f.followerId === me.id && f.followeeId === authorId);
}
function canViewThread(db: Db, me: ProfileRow | null, t: ThreadRow): boolean {
  if (t.branchId !== null) return true;
  return canViewAuthorActivity(db, me, t.authorId);
}

function threadSummary(db: Db, me: ProfileRow | null, t: ThreadRow) {
  const isProfilePost = t.branchId === null;
  const branch = t.branchId !== null ? db.branches.find((b) => b.id === t.branchId) : undefined;
  const author = authorSummary(db, t.authorId);
  const removed = !!t.removedReason;
  const hide = removed && !(branch && isModOf(db, me, branch)) && !(isProfilePost && me?.isSpaceOwner) && me?.id !== t.authorId;
  const remover = t.removedById ? db.profiles.find((p) => p.id === t.removedById) : undefined;
  return {
    id: t.id,
    title: hide ? "Removed by a moderator" : t.title,
    body: hide ? "" : t.body,
    linkUrl: hide ? null : t.linkUrl,
    imageUrl: hide ? null : t.imageUrl,
    flair: hide ? null : parseStoredFlair(t.flair),
    nsfw: !!(t.nsfw || branch?.nsfw),
    aiLabeled: !!t.aiLabeled,
    pinned: !!t.pinned,
    locked: !!t.locked,
    lockedReason: t.lockedReason ?? null,
    isProfilePost,
    score: scoreOf(db, "thread", t.id),
    myVote: myVoteOf(db, me, "thread", t.id),
    commentCount: db.comments.filter((c) => c.threadId === t.id).length,
    saved: !!me && db.saves.some((s) => s.profileId === me.id && s.threadId === t.id),
    savedFolderId: me ? (db.saves.find((s) => s.profileId === me.id && s.threadId === t.id)?.folderId ?? null) : null,
    removedReason: t.removedReason,
    removedBy: remover ? remover.handle : null,
    author,
    branchSlug: isProfilePost ? "" : (branch?.slug ?? "unknown"),
    branchName: isProfilePost ? `@${author.handle}` : (branch?.name ?? "Unknown board"),
    branchAccent: isProfilePost ? author.accent : (branch?.accent ?? "#1e5c3a"),
    hashtags: hide ? [] : extractHashtags(t.title, t.body),
    createdAt: t.createdAt, editedAt: t.editedAt ?? null, lastActivityAt: t.lastActivityAt,
  };
}
function commentSummary(db: Db, me: ProfileRow | null, c: CommentRow) {
  const thread = db.threads.find((t) => t.id === c.threadId);
  const branch = thread ? db.branches.find((b) => b.id === thread.branchId) : undefined;
  const hide = !!c.removedReason && !(branch && isModOf(db, me, branch)) && me?.id !== c.authorId;
  const remover = c.removedById ? db.profiles.find((p) => p.id === c.removedById) : undefined;
  return {
    id: c.id, threadId: c.threadId, parentId: c.parentId,
    body: hide ? "" : c.body,
    aiLabeled: !!c.aiLabeled,
    score: scoreOf(db, "comment", c.id),
    myVote: myVoteOf(db, me, "comment", c.id),
    removedReason: c.removedReason,
    removedBy: remover ? remover.handle : null,
    author: authorSummary(db, c.authorId),
    createdAt: c.createdAt,
    editedAt: c.editedAt ?? null,
  };
}
function reportSummary(db: Db, r: ReportRow) {
  return {
    id: r.id, kind: r.kind as string, targetType: r.targetType as string, targetId: r.targetId,
    reason: r.reason, status: r.status as string, resolutionNote: r.resolutionNote,
    reporter: authorSummary(db, r.reporterId), createdAt: r.createdAt,
  };
}
function logSummary(db: Db, l: LogRow) {
  return {
    id: l.id, action: l.action, targetType: l.targetType, targetId: l.targetId,
    reason: l.reason,
    actorHandle: l.actorId ? db.profiles.find((p) => p.id === l.actorId)?.handle ?? null : null,
    createdAt: l.createdAt,
  };
}
function logMod(db: Db, branchId: number, actorId: number | null, action: string, targetType: string, targetId: number | null, reason: string) {
  db.modLog.push({ id: db.nextId++, branchId, actorId, action, targetType, targetId, reason, createdAt: nowIso() });
}
function targetBranchId(db: Db, targetType: "thread" | "comment", targetId: number): number {
  if (targetType === "thread") {
    const t = db.threads.find((x) => x.id === targetId);
    if (!t) throw new Error("That post doesn't exist.");
    return t.branchId ?? 0;
  }
  const c = db.comments.find((x) => x.id === targetId);
  if (!c) throw new Error("That comment doesn't exist.");
  const t = db.threads.find((x) => x.id === c.threadId);
  if (!t) throw new Error("That comment's post doesn't exist.");
  return t.branchId ?? 0;
}
function buildUniqueCommenterCounts(comments: CommentRow[]): Map<number, number> {
  const byThread = new Map<number, Set<number>>();
  for (const c of comments) {
    if (c.removedReason) continue;
    let set = byThread.get(c.threadId);
    if (!set) {
      set = new Set<number>();
      byThread.set(c.threadId, set);
    }
    set.add(c.authorId);
  }
  const counts = new Map<number, number>();
  for (const [threadId, set] of byThread) counts.set(threadId, set.size);
  return counts;
}

function buildForYouContext(
  db: Db,
  me: ProfileRow | null,
  args: { recentBoards?: string[]; recentTags?: string[] },
): ForYouContext {
  const branchSlugById = new Map(db.branches.map((b) => [b.id, b.slug.toLowerCase()]));
  const joinedBranchSlugs = new Set<string>();
  const followingAuthorIds = new Set<number>();
  const affinityBranchSlugs = new Set<string>();
  const affinityTags = new Set<string>();

  if (me) {
    for (const m of db.members) {
      if (m.profileId === me.id) {
        const slug = branchSlugById.get(m.branchId);
        if (slug) joinedBranchSlugs.add(slug);
      }
    }
    for (const f of db.follows ?? []) {
      if (f.followerId === me.id) followingAuthorIds.add(f.followeeId);
    }
    const engagedThreadIds = new Set<number>();
    for (const v of db.votes) {
      if (v.profileId === me.id && v.targetType === "thread" && v.value > 0) engagedThreadIds.add(v.targetId);
    }
    for (const sv of db.saves) {
      if (sv.profileId === me.id) engagedThreadIds.add(sv.threadId);
    }
    for (const c of db.comments) {
      if (c.authorId === me.id && !c.removedReason) engagedThreadIds.add(c.threadId);
    }
    for (const t of db.threads) {
      if (!engagedThreadIds.has(t.id)) continue;
      if (t.branchId !== null) {
        const slug = branchSlugById.get(t.branchId);
        if (slug) affinityBranchSlugs.add(slug);
      }
      for (const tag of extractHashtags(t.title, t.body)) affinityTags.add(tag);
    }
  }

  return {
    viewerId: me?.id ?? null,
    joinedBranchSlugs,
    followingAuthorIds,
    recentBranchSlugs: sanitizeSignalList(args.recentBoards, 12),
    recentTags: sanitizeSignalList(args.recentTags, 12),
    affinityBranchSlugs,
    affinityTags,
  };
}

// ---------- the action surface ----------
export const api = {
  async bootstrap(_args: Record<string, never>) {
    const db = load();
    const me = meOf(db);
    return {
      me: me ? profileSummary(db, me, true) : null,
      canWrite: true,
      isSpaceOwner: me?.isSpaceOwner ?? false,
      branches: [...db.branches].sort((a, b) => a.name.localeCompare(b.name))
        .map((b) => branchSummary(db, me, b)),
      totalThreads: db.threads.length,
      totalProfiles: db.profiles.length,
    };
  },

  async ensureStarterBranches(_args: Record<string, never>) {
    const db = load();
    let created = 0;
    for (const s of STARTERS) {
      if (!db.branches.some((b) => b.slug === s.slug)) {
        db.branches.push({ ...s, id: db.nextId++, isStarter: true, ownerId: null, createdAt: nowIso() });
        created++;
      }
    }
    if (created) save(db);
    return { created };
  },

  async getFeed(args: {
    scope: "home" | "open" | "branch" | "following" | "for_you";
    sort?: "hot" | "new" | "top" | "active";
    branchSlug?: string;
    hashtag?: string;
    recentBoards?: string[];
    recentTags?: string[];
    limit?: number;
  }) {
    const db = load();
    const me = meOf(db);
    let rows = db.threads.filter((t) => canViewThread(db, me, t));
    if (args.scope === "branch") {
      const branch = db.branches.find((b) => b.slug === args.branchSlug);
      rows = branch ? rows.filter((t) => t.branchId === branch.id) : [];
    } else if (args.scope === "home") {
      const joined = new Set(me ? db.members.filter((m) => m.profileId === me.id).map((m) => m.branchId) : []);
      rows = rows.filter((t) => (t.branchId !== null && joined.has(t.branchId)) || (me && t.branchId === null && t.authorId === me.id));
    } else if (args.scope === "following") {
      const followingIds = new Set(me ? (db.follows ?? []).filter((f) => f.followerId === me.id).map((f) => f.followeeId) : []);
      rows = rows.filter((t) => followingIds.has(t.authorId) || (me && t.branchId === null && t.authorId === me.id));
    }
    if (args.hashtag) {
      const tag = normalizeTag(args.hashtag);
      rows = rows.filter((t) => !t.removedReason && extractHashtags(t.title, t.body).includes(tag));
    }
    const uniqueCommenterCounts = buildUniqueCommenterCounts(db.comments);
    const rankOpts: RankOptions = {
      uniqueCommenterCounts,
      diversifyAuthors: true,
      diversifyBoards: args.scope !== "branch",
    };
    const ranked =
      args.scope === "for_you"
        ? rankForYouThreads(
            rows.filter((t) => !t.removedReason).map((t) => threadSummary(db, me, t)),
            buildForYouContext(db, me, args),
            rankOpts,
          )
        : args.scope === "branch"
          ? [
              ...sortThreadsWithRanking(
                rows.filter((t) => t.pinned && !t.removedReason).map((t) => threadSummary(db, me, t)),
                args.sort ?? "new",
                { ...rankOpts, diversifyAuthors: false },
              ),
              ...sortThreadsWithRanking(
                rows.filter((t) => !(t.pinned && !t.removedReason)).map((t) => threadSummary(db, me, t)),
                args.sort ?? "new",
                rankOpts,
              ),
            ]
          : sortThreadsWithRanking(rows.map((t) => threadSummary(db, me, t)), args.sort ?? "new", rankOpts);
    return {
      threads: ranked.slice(0, args.limit ?? 60),
      joinedCount: me ? db.members.filter((m) => m.profileId === me.id).length : 0,
    };
  },

  async getBranch(args: { slug: string }) {
    const db = load();
    const me = meOf(db);
    const branch = db.branches.find((b) => b.slug === args.slug);
    if (!branch) return { branch: null, modLog: [] as ReturnType<typeof logSummary>[] };
    return {
      branch: branchSummary(db, me, branch),
      modLog: db.modLog.filter((l) => l.branchId === branch.id)
        .sort((a, b) => b.id - a.id).slice(0, 50).map((l) => logSummary(db, l)),
    };
  },

  async getThread(args: { id: number }) {
    const db = load();
    const me = meOf(db);
    const t = db.threads.find((x) => x.id === args.id);
    if (!t || !canViewThread(db, me, t)) return { thread: null, comments: [] as ReturnType<typeof commentSummary>[], branch: null };
    const branch = db.branches.find((b) => b.id === t.branchId);
    return {
      thread: threadSummary(db, me, t),
      comments: db.comments.filter((c) => c.threadId === t.id)
        .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))
        .map((c) => commentSummary(db, me, c)),
      branch: branch ? branchSummary(db, me, branch) : null,
    };
  },

  async getProfile(args: { handle: string }) {
    const db = load();
    const me = meOf(db);
    const p = db.profiles.find((x) => x.handle === args.handle.toLowerCase());
    if (!p) return { profile: null, isMe: false, isFollowing: false, canViewActivity: false, threads: [] as ReturnType<typeof threadSummary>[], comments: [] as ReturnType<typeof commentSummary>[], saved: [] as ReturnType<typeof threadSummary>[], saveFolders: [] as { id: number; name: string; count: number }[], joinedBranches: [] as ReturnType<typeof branchSummary>[] };
    const isMe = me?.id === p.id;
    const isFollowing = !!me && !isMe && (db.follows ?? []).some((f) => f.followerId === me.id && f.followeeId === p.id);
    const vis = p.activityVisibility ?? "public";
    const canViewActivity = isMe || vis === "public" || (vis === "followers" && isFollowing);
    const mySaves = isMe ? db.saves.filter((s) => s.profileId === p.id) : [];
    const savedRows = mySaves
      .map((s) => db.threads.find((t) => t.id === s.threadId))
      .filter((t): t is ThreadRow => !!t);
    const saveFolders = isMe
      ? (db.saveFolders ?? [])
          .filter((f) => f.profileId === p.id)
          .map((f) => ({
            id: f.id,
            name: f.name,
            count: mySaves.filter((s) => (s.folderId ?? null) === f.id && db.threads.some((t) => t.id === s.threadId)).length,
          }))
      : [];
    return {
      profile: profileSummary(db, p, isMe), isMe, isFollowing, canViewActivity,
      threads: canViewActivity ? db.threads.filter((t) => t.authorId === p.id).map((t) => threadSummary(db, me, t)) : [],
      comments: canViewActivity ? db.comments.filter((c) => c.authorId === p.id).map((c) => commentSummary(db, me, c)) : [],
      saved: savedRows.map((t) => threadSummary(db, me, t)),
      saveFolders,
      joinedBranches: canViewActivity
        ? db.branches
            .filter((b) => db.members.some((m) => m.branchId === b.id && m.profileId === p.id))
            .map((b) => branchSummary(db, me, b))
        : [],
    };
  },

  async getInbox(_args: Record<string, never>) {
    const db = load();
    const me = meOf(db);
    if (!me) return { hasProfile: false, replies: [] as { id: number; body: string; score: number; kind: "post" | "comment"; author: ProfileSummary; threadId: number; threadTitle: string; branchSlug: string; createdAt: string }[] };
    const myThreadIds = new Set(db.threads.filter((t) => t.authorId === me.id).map((t) => t.id));
    const myCommentIds = new Set(db.comments.filter((c) => c.authorId === me.id).map((c) => c.id));
    const replies = db.comments
      .filter((c) => c.authorId !== me.id && !c.removedReason &&
        (myThreadIds.has(c.threadId) || (c.parentId !== null && myCommentIds.has(c.parentId))))
      .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
      .slice(0, 100)
      .map((c) => {
        const thread = db.threads.find((t) => t.id === c.threadId);
        const branch = thread ? db.branches.find((b) => b.id === thread.branchId) : undefined;
        return {
          id: c.id, body: c.body, score: scoreOf(db, "comment", c.id),
          kind: (c.parentId !== null && myCommentIds.has(c.parentId) ? "comment" : "post") as "post" | "comment",
          author: authorSummary(db, c.authorId),
          threadId: c.threadId, threadTitle: thread?.title ?? "Post",
          branchSlug: branch?.slug ?? "unknown", createdAt: c.createdAt,
        };
      });
    return { hasProfile: true, replies };
  },

  async search(args: { q: string }) {
    const db = load();
    const me = meOf(db);
    const q = args.q.toLowerCase();
    const tagQuery = normalizeTag(args.q);
    const tagCounts = new Map<string, number>();
    const visibleThreads = db.threads.filter((t) => !t.removedReason && canViewThread(db, me, t));
    if (tagQuery.length >= 2) {
      for (const t of visibleThreads) {
        for (const tag of extractHashtags(t.title, t.body)) {
          if (tag.includes(tagQuery)) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }
      }
    }
    return {
      branches: db.branches
        .filter((b) => b.slug.includes(q) || b.name.toLowerCase().includes(q) || b.description.toLowerCase().includes(q))
        .map((b) => branchSummary(db, me, b)),
      threads: visibleThreads
        .filter((t) =>
          t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q) ||
            (tagQuery.length >= 2 && extractHashtags(t.title, t.body).includes(tagQuery)))
        .slice(0, 40).map((t) => threadSummary(db, me, t)),
      people: db.profiles
        .filter((p) => p.handle.includes(q) || p.name.toLowerCase().includes(q))
        .slice(0, 20).map((p) => profileSummary(db, p)),
      hashtags: [...tagCounts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
        .slice(0, 10),
    };
  },

  /* Local demo auth: creating a profile sets its password; entering an
     existing @username with its correct password signs back in (profile
     unchanged); a wrong password is rejected. First profile = owner. */
  async saveProfile(args: {
    handle: string; name: string; bio?: string; location?: string;
    contact?: string;
    theme?: string; pattern?: string; password?: string;
    hideFromSearch?: boolean;
    activityVisibility?: "public" | "followers" | "private";
    dmPolicy?: "everyone" | "followers" | "none";
    showOnline?: boolean;
    avatar?: { dataBase64: string; mimeType: string } | null;
    banner?: { dataBase64: string; mimeType: string } | null;
  }) {
    const db = load();
    const handle = args.handle.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(handle)) throw new Error("Usernames use lowercase letters, numbers, and underscores.");
    if (["admin", "banyan", "mod", "moderator", "root", "support"].includes(handle)) {
      throw new Error("That handle is reserved. Pick another.");
    }
    const me = meOf(db);
    const clash = db.profiles.find((p) => p.handle === handle);
    if (clash && clash.id !== me?.id) {
      if (args.password && (await hashPassword(handle, args.password)) === clash.passwordHash) {
        db.sessionProfileId = clash.id;
        save(db);
        return { profile: profileSummary(db, clash, true) };
      }
      throw new Error(`@${handle} is taken. If that's you, enter your password to sign in.`);
    }
    const rawContact = args.contact?.trim();
    if (rawContact !== undefined && rawContact.length > 0) {
      if (!isValidContact(rawContact)) {
        throw new Error("Enter a valid email address or phone number.");
      }
      const norm = normalizeContact(rawContact);
      const contactClash = db.profiles.find((p) => p.id !== me?.id && p.contact && normalizeContact(p.contact) === norm);
      if (contactClash) throw new Error("That email or phone number is already linked to another account.");
    }
    const theme = args.theme ?? "canopy";
    const avatarUrl = args.avatar === undefined ? me?.avatarUrl ?? null
      : args.avatar === null ? null
      : `data:${args.avatar.mimeType};base64,${args.avatar.dataBase64}`;
    const bannerUrl = args.banner === undefined ? me?.bannerUrl ?? null
      : args.banner === null ? null
      : `data:${args.banner.mimeType};base64,${args.banner.dataBase64}`;
    if (me) {
      if (args.password) {
        if (args.password.length < 8) throw new Error("New passwords need at least 8 characters.");
        me.passwordHash = await hashPassword(handle, args.password);
      }
      Object.assign(me, {
        handle, name: args.name, bio: args.bio ?? "", location: args.location ?? "",
        contact: rawContact !== undefined ? rawContact : (me.contact ?? ""),
        theme, accent: PALETTE_ACCENTS[theme] ?? "#1e5c3a",
        pattern: args.pattern ?? me.pattern, avatarUrl, bannerUrl,
        hideFromSearch: args.hideFromSearch ?? me.hideFromSearch ?? true,
        activityVisibility: args.activityVisibility ?? me.activityVisibility ?? "public",
        dmPolicy: args.dmPolicy ?? me.dmPolicy ?? "everyone",
        showOnline: args.showOnline ?? me.showOnline ?? true,
      });
      save(db);
      return { profile: profileSummary(db, me, true) };
    }
    if (!rawContact) {
      throw new Error("Enter an email address or phone number.");
    }
    if (!args.password || args.password.length < 8) {
      throw new Error("Pick a password of at least 8 characters.");
    }
    const profile: ProfileRow = {
      id: db.nextId++, handle, name: args.name, bio: args.bio ?? "",
      location: args.location ?? "", contact: rawContact, theme,
      accent: PALETTE_ACCENTS[theme] ?? "#1e5c3a",
      pattern: args.pattern ?? "roots", avatarUrl, bannerUrl,
      hideFromSearch: args.hideFromSearch ?? true,
      activityVisibility: args.activityVisibility ?? "public",
      dmPolicy: args.dmPolicy ?? "everyone",
      showOnline: args.showOnline ?? true,
      isSpaceOwner: db.profiles.length === 0,
      createdAt: nowIso(),
      passwordHash: await hashPassword(handle, args.password),
    };
    db.profiles.push(profile);
    db.sessionProfileId = profile.id;
    save(db);
    return { profile: profileSummary(db, profile, true) };
  },

  async signIn(args: { handle: string; password: string }) {
    const db = load();
    const raw = args.handle.trim();
    const asHandle = raw.toLowerCase().replace(/^@/, "");
    const asContact = normalizeContact(raw);
    const existing = db.profiles.find(
      (p) => p.handle === asHandle || (p.contact && normalizeContact(p.contact) === asContact),
    );
    if (!existing) throw new Error("No account found for that username, email, or phone. Switch to Sign up to create one.");
    if (!args.password || (await hashPassword(existing.handle, args.password)) !== existing.passwordHash) {
      throw new Error("Incorrect password.");
    }
    db.sessionProfileId = existing.id;
    save(db);
    return { profile: profileSummary(db, existing, true) };
  },

  async signInWithGoogle(_args: { idToken: string; handle?: string; name?: string; importAvatar?: boolean }) {
    throw new Error("Google Sign-In requires the backend server.");
  },

  async signOut(_args: Record<string, never>) {
    const db = load();
    db.sessionProfileId = null;
    save(db);
    return { ok: true as const };
  },

  async deleteAccount(args: { password: string; deletePosts?: boolean }) {
    const db = load();
    const me = requireMe(db);
    if (!args.password || (await hashPassword(me.handle, args.password)) !== me.passwordHash) {
      throw new Error("Incorrect password.");
    }
    const id = me.id;
    db.profiles = db.profiles.filter((p) => p.id !== id);
    db.members = db.members.filter((m) => m.profileId !== id);
    db.mods = db.mods.filter((m) => m.profileId !== id);
    db.votes = db.votes.filter((v) => v.profileId !== id);
    db.saves = db.saves.filter((s) => s.profileId !== id);
    if (db.saveFolders) db.saveFolders = db.saveFolders.filter((f) => f.profileId !== id);
    if (db.messages) db.messages = db.messages.filter((m) => m.fromId !== id && m.toId !== id);
    if (db.blocks) db.blocks = db.blocks.filter((b) => b.blockerId !== id && b.blockedId !== id);
    if (db.follows) db.follows = db.follows.filter((f) => f.followerId !== id && f.followeeId !== id);
    for (const b of db.branches) {
      if (b.ownerId === id) b.ownerId = null;
    }
    if (args.deletePosts) {
      const removedThreadIds = new Set(db.threads.filter((t) => t.authorId === id).map((t) => t.id));
      db.threads = db.threads.filter((t) => t.authorId !== id);
      db.comments = db.comments.filter((c) => c.authorId !== id && !removedThreadIds.has(c.threadId));
      db.saves = db.saves.filter((s) => !removedThreadIds.has(s.threadId));
    }
    db.sessionProfileId = null;
    save(db);
    return { ok: true as const };
  },

  async createBranch(args: { slug: string; name: string; description?: string; rules?: string; automodRules?: string; flairs?: BranchFlair[]; accent?: string; nsfw?: boolean }) {
    const db = load();
    const me = requireMe(db);
    const slug = args.slug.trim().toLowerCase();
    if (!/^[a-z0-9]{2,32}$/.test(slug)) throw new Error("Board slug must be 2–32 lowercase letters or numbers.");
    if (slug === "profile") throw new Error("That board address is reserved.");
    if (db.branches.some((b) => b.slug === slug)) throw new Error(`b/${slug} already exists.`);
    const branch: BranchRow = {
      id: db.nextId++, slug, name: args.name, description: args.description ?? "",
      rules: args.rules ?? "", automodRules: args.automodRules ?? "", flairs: sanitizeBranchFlairs(args.flairs),
      accent: args.accent ?? "#1e5c3a",
      isStarter: false, ownerId: me.id, nsfw: !!args.nsfw, createdAt: nowIso(),
    };
    db.branches.push(branch);
    db.members.push({ branchId: branch.id, profileId: me.id });
    logMod(db, branch.id, me.id, "created", "branch", branch.id, "Community created");
    save(db);
    return { branch: branchSummary(db, me, branch) };
  },

  async updateBranch(args: { slug: string; description: string; rules: string; automodRules?: string; flairs?: BranchFlair[]; accent: string; nsfw?: boolean }) {
    const db = load();
    const me = requireMe(db);
    const branch = db.branches.find((b) => b.slug === args.slug);
    if (!branch) throw new Error("That community doesn't exist.");
    if (!isModOf(db, me, branch)) throw new Error("Only this community's moderators can edit it.");
    Object.assign(branch, {
      description: args.description, rules: args.rules, accent: args.accent,
      ...(args.automodRules !== undefined ? { automodRules: args.automodRules } : {}),
      ...(args.flairs !== undefined ? { flairs: sanitizeBranchFlairs(args.flairs) } : {}),
      ...(args.nsfw !== undefined ? { nsfw: args.nsfw } : {}),
    });
    logMod(db, branch.id, me.id, "edited", "branch", branch.id, args.flairs !== undefined ? "Description, rules, or flairs updated" : "Description or rules updated");
    save(db);
    return { ok: true as const };
  },

  async toggleJoin(args: { slug: string }) {
    const db = load();
    const me = requireMe(db);
    const branch = db.branches.find((b) => b.slug === args.slug);
    if (!branch) throw new Error("That community doesn't exist.");
    const i = db.members.findIndex((m) => m.branchId === branch.id && m.profileId === me.id);
    if (i >= 0) {
      db.members.splice(i, 1);
      save(db);
      return { joined: false };
    }
    db.members.push({ branchId: branch.id, profileId: me.id });
    save(db);
    return { joined: true };
  },

  async createThread(args: {
    branchSlug: string; title: string; body?: string; linkUrl?: string; flairId?: string | null; nsfw?: boolean; aiLabeled?: boolean;
    image?: { dataBase64: string; mimeType: string };
  }) {
    const db = load();
    const me = requireMe(db);
    const isProfilePost = args.branchSlug === "@me" || args.branchSlug === "profile";
    const branch = isProfilePost ? null : db.branches.find((b) => b.slug === args.branchSlug) ?? null;
    if (!isProfilePost && !branch) throw new Error("Pick a board that exists.");
    if (!isProfilePost && args.title.trim().length < 3) {
      throw new Error("Add a title (at least 3 characters).");
    }
    if (isProfilePost && !args.title.trim() && !(args.body ?? "").trim()) {
      throw new Error("Write something to post.");
    }
    if (branch) {
      const ban = (db.bans ?? []).find((b) => b.branchId === branch.id && b.profileId === me.id);
      if (ban) throw new Error(`You are banned from b/${branch.slug}. Reason: ${ban.reason}`);
    }
    const hourAgo = Date.now() - 3_600_000;
    if (db.threads.filter((t) => t.authorId === me.id && +new Date(t.createdAt) > hourAgo).length >= 5) {
      throw new Error("Limit reached: 5 posts per hour.");
    }
    let linkUrl: string | null = null;
    if (args.linkUrl) {
      let parsed: URL;
      try { parsed = new URL(args.linkUrl); } catch { throw new Error("That link doesn't look like a valid URL."); }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Links must start with http:// or https://");
      linkUrl = parsed.toString();
    }
    let imageUrl: string | null = null;
    if (args.image) {
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(args.image.mimeType)) {
        throw new Error("Images must be JPEG, PNG, WebP, or GIF.");
      }
      if (args.image.dataBase64.length > 900_000) {
        throw new Error("Image is too large to save. Try a smaller photo.");
      }
      imageUrl = `data:${args.image.mimeType};base64,${args.image.dataBase64}`;
    }
    const resolvedFlair = branch ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId) : null;
    const thread: ThreadRow = {
      id: db.nextId++, branchId: branch ? branch.id : null, authorId: me.id, title: args.title,
      body: args.body ?? "", linkUrl, imageUrl, flair: resolvedFlair, nsfw: !!(args.nsfw || branch?.nsfw), aiLabeled: !!args.aiLabeled,
      removedReason: null, removedById: null,
      createdAt: nowIso(), editedAt: null, lastActivityAt: nowIso(),
    };
    db.threads.push(thread);
    save(db);
    return { id: thread.id };
  },

  async editThread(args: { threadId: number; title?: string; body?: string; linkUrl?: string; flairId?: string | null; aiLabeled?: boolean }) {
    const db = load();
    const me = requireMe(db);
    const t = db.threads.find((x) => x.id === args.threadId);
    if (!t) throw new Error("That post doesn't exist.");
    if (t.authorId !== me.id) throw new Error("You can only edit your own posts.");
    if (args.title !== undefined) t.title = args.title.trim();
    if (args.body !== undefined) t.body = args.body;
    if (args.linkUrl !== undefined) t.linkUrl = args.linkUrl.trim() || null;
    if (args.flairId !== undefined) {
      const branch = t.branchId !== null ? db.branches.find((b) => b.id === t.branchId) ?? null : null;
      t.flair = branch ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId) : null;
    }
    if (args.aiLabeled !== undefined) t.aiLabeled = args.aiLabeled;
    t.editedAt = nowIso();
    save(db);
    return { ok: true as const };
  },

  async openOrCreateRssThread(args: {
    branchSlug: string; title: string; summary?: string; linkUrl?: string; imageUrl?: string | null; feedLabel?: string;
  }) {
    const db = load();
    const branch = db.branches.find((b) => b.slug === args.branchSlug) ?? db.branches[0];
    if (!branch) throw new Error("Pick a board that exists.");
    const cleanLink = args.linkUrl?.trim() || null;
    const cleanTitle = args.title.trim().slice(0, 200);
    const existing = db.threads.find(
      (t) =>
        t.branchId === branch.id &&
        !t.removedReason &&
        ((cleanLink && t.linkUrl === cleanLink) || t.title.toLowerCase() === cleanTitle.toLowerCase()),
    );
    if (existing) return { id: existing.id, created: false };
    const me = requireMe(db);
    const body = [args.summary?.trim(), args.feedLabel ? `Via ${args.feedLabel}` : ""].filter(Boolean).join("\n\n");
    const thread: ThreadRow = {
      id: db.nextId++,
      branchId: branch.id,
      authorId: me.id,
      title: cleanTitle,
      body,
      linkUrl: cleanLink,
      imageUrl: args.imageUrl && /^https?:\/\//i.test(args.imageUrl) ? args.imageUrl : null,
      nsfw: !!branch.nsfw,
      removedReason: null,
      removedById: null,
      createdAt: nowIso(),
      lastActivityAt: nowIso(),
    };
    db.threads.push(thread);
    save(db);
    return { id: thread.id, created: true };
  },

  async deleteThread(args: { threadId: number }) {
    const db = load();
    const me = requireMe(db);
    const t = db.threads.find((x) => x.id === args.threadId);
    if (!t) throw new Error("That post doesn't exist.");
    if (t.authorId !== me.id) throw new Error("You can only delete your own posts.");
    const commentIds = new Set(db.comments.filter((c) => c.threadId === t.id).map((c) => c.id));
    db.threads = db.threads.filter((x) => x.id !== t.id);
    db.comments = db.comments.filter((c) => c.threadId !== t.id);
    db.saves = db.saves.filter((s) => s.threadId !== t.id);
    db.votes = db.votes.filter(
      (v) => !(v.targetType === "thread" && v.targetId === t.id) && !(v.targetType === "comment" && commentIds.has(v.targetId)),
    );
    save(db);
    return { ok: true as const };
  },

  async deleteComment(args: { commentId: number }) {
    const db = load();
    const me = requireMe(db);
    const c = db.comments.find((x) => x.id === args.commentId);
    if (!c) throw new Error("That comment doesn't exist.");
    if (c.authorId !== me.id) throw new Error("You can only delete your own comments.");
    const hasReplies = db.comments.some((x) => x.parentId === c.id);
    if (hasReplies) {
      c.body = "[deleted]";
    } else {
      db.comments = db.comments.filter((x) => x.id !== c.id);
      db.votes = db.votes.filter((v) => !(v.targetType === "comment" && v.targetId === c.id));
    }
    save(db);
    return { ok: true as const };
  },

  async createComment(args: { threadId: number; parentId?: number | null; body: string; aiLabeled?: boolean }) {
    const db = load();
    const me = requireMe(db);
    const thread = db.threads.find((t) => t.id === args.threadId);
    if (!thread || !canViewThread(db, me, thread)) throw new Error("That post doesn't exist.");
    if (thread.removedReason) throw new Error("This post was removed, so comments are closed.");
    if (thread.locked) throw new Error(thread.lockedReason ? `Comments are locked: ${thread.lockedReason}` : "Comments are locked on this post.");
    if (thread.branchId !== null) {
      const ban = (db.bans ?? []).find((b) => b.branchId === thread.branchId && b.profileId === me.id);
      if (ban) {
        const b = db.branches.find((x) => x.id === thread.branchId);
        throw new Error(`You are banned from b/${b?.slug ?? "this board"}. Reason: ${ban.reason}`);
      }
    }
    const parentId = args.parentId ?? null;
    if (parentId) {
      const parent = db.comments.find((c) => c.id === parentId);
      if (!parent || parent.threadId !== thread.id) throw new Error("That comment doesn't exist on this post.");
    }
    const hourAgo = Date.now() - 3_600_000;
    if (db.comments.filter((c) => c.authorId === me.id && +new Date(c.createdAt) > hourAgo).length >= 40) {
      throw new Error("Slow down a little: 40 comments an hour is the posted limit here.");
    }
    const comment: CommentRow = {
      id: db.nextId++, threadId: thread.id, parentId, authorId: me.id,
      body: args.body, aiLabeled: !!args.aiLabeled, removedReason: null, removedById: null, createdAt: nowIso(), editedAt: null,
    };
    db.comments.push(comment);
    thread.lastActivityAt = nowIso();
    save(db);
    return { id: comment.id };
  },

  async editComment(args: { commentId: number; body: string; aiLabeled?: boolean }) {
    const db = load();
    const me = requireMe(db);
    const c = db.comments.find((x) => x.id === args.commentId);
    if (!c) throw new Error("That comment doesn't exist.");
    if (c.authorId !== me.id) throw new Error("You can only edit your own comments.");
    c.body = args.body.trim();
    if (args.aiLabeled !== undefined) c.aiLabeled = args.aiLabeled;
    c.editedAt = nowIso();
    save(db);
    return { ok: true as const };
  },

  async vote(args: { targetType: "thread" | "comment"; targetId: number; value: 1 | -1 }) {
    const db = load();
    const me = requireMe(db);
    const target = args.targetType === "thread"
      ? db.threads.find((t) => t.id === args.targetId)
      : db.comments.find((c) => c.id === args.targetId);
    if (!target) throw new Error(args.targetType === "thread" ? "That post doesn't exist." : "That comment doesn't exist.");
    if (target.removedReason) throw new Error("Removed posts and comments can't be voted on.");
    const i = db.votes.findIndex((v) => v.profileId === me.id && v.targetType === args.targetType && v.targetId === args.targetId);
    let myVote: number = args.value;
    const existing = i >= 0 ? db.votes[i] : undefined;
    if (existing && existing.value === args.value) {
      db.votes.splice(i, 1);
      myVote = 0;
    } else if (existing) {
      existing.value = args.value;
    } else {
      db.votes.push({ profileId: me.id, targetType: args.targetType, targetId: args.targetId, value: args.value });
    }
    save(db);
    return { score: scoreOf(db, args.targetType, args.targetId), myVote };
  },

  async toggleSave(args: { threadId: number }) {
    const db = load();
    const me = requireMe(db);
    const i = db.saves.findIndex((s) => s.profileId === me.id && s.threadId === args.threadId);
    if (i >= 0) {
      db.saves.splice(i, 1);
      save(db);
      return { saved: false };
    }
    db.saves.push({ profileId: me.id, threadId: args.threadId, folderId: null });
    save(db);
    return { saved: true };
  },

  async createSaveFolder(args: { name: string }) {
    const db = load();
    const me = requireMe(db);
    const name = args.name.trim().slice(0, 40);
    if (!name) throw new Error("Give the folder a name.");
    if (!db.saveFolders) db.saveFolders = [];
    if (db.saveFolders.some((f) => f.profileId === me.id && f.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`You already have a folder named “${name}”.`);
    }
    const folder = { id: db.nextId++, profileId: me.id, name, createdAt: nowIso() };
    db.saveFolders.push(folder);
    save(db);
    return { folder: { id: folder.id, name: folder.name, count: 0 } };
  },

  async deleteSaveFolder(args: { folderId: number }) {
    const db = load();
    const me = requireMe(db);
    if (!db.saveFolders) return { ok: true as const };
    db.saveFolders = db.saveFolders.filter((f) => !(f.id === args.folderId && f.profileId === me.id));
    for (const s of db.saves) {
      if (s.profileId === me.id && s.folderId === args.folderId) s.folderId = null;
    }
    save(db);
    return { ok: true as const };
  },

  async moveSaveToFolder(args: { threadId: number; folderId: number | null }) {
    const db = load();
    const me = requireMe(db);
    if (args.folderId !== null) {
      const ok = (db.saveFolders ?? []).some((f) => f.id === args.folderId && f.profileId === me.id);
      if (!ok) throw new Error("That folder doesn't exist.");
    }
    const existing = db.saves.find((s) => s.profileId === me.id && s.threadId === args.threadId);
    if (existing) {
      existing.folderId = args.folderId;
    } else {
      db.saves.push({ profileId: me.id, threadId: args.threadId, folderId: args.folderId });
    }
    save(db);
    return { ok: true as const };
  },

  async report(args: { targetType: "thread" | "comment"; targetId: number; reason: string }) {
    const db = load();
    const me = requireMe(db);
    db.reports.push({
      id: db.nextId++, branchId: targetBranchId(db, args.targetType, args.targetId),
      reporterId: me.id, targetType: args.targetType, targetId: args.targetId,
      kind: "report", reason: args.reason, status: "open", resolutionNote: null,
      createdAt: nowIso(),
    });
    save(db);
    return { ok: true as const };
  },

  async appeal(args: { targetType: "thread" | "comment"; targetId: number; reason: string }) {
    const db = load();
    const me = requireMe(db);
    const target = args.targetType === "thread"
      ? db.threads.find((t) => t.id === args.targetId)
      : db.comments.find((c) => c.id === args.targetId);
    if (!target || target.authorId !== me.id) throw new Error("Only the author can appeal a removal.");
    if (!target.removedReason) throw new Error("That isn't removed, so there's nothing to appeal.");
    db.reports.push({
      id: db.nextId++, branchId: targetBranchId(db, args.targetType, args.targetId),
      reporterId: me.id, targetType: args.targetType, targetId: args.targetId,
      kind: "appeal", reason: args.reason, status: "open", resolutionNote: null,
      createdAt: nowIso(),
    });
    save(db);
    return { ok: true as const };
  },

  async moderate(args: { targetType: "thread" | "comment"; targetId: number; action: "remove" | "restore"; reason?: string }) {
    const db = load();
    const me = requireMe(db);
    const reason = args.reason ?? "";
    if (args.action === "remove" && reason.trim().length < 3) throw new Error("Add a reason for the removal.");
    const branchId = targetBranchId(db, args.targetType, args.targetId);
    const branch = db.branches.find((b) => b.id === branchId);
    if (!branch || !isModOf(db, me, branch)) throw new Error("Only this community's moderators can do that.");
    const target = args.targetType === "thread"
      ? db.threads.find((t) => t.id === args.targetId)
      : db.comments.find((c) => c.id === args.targetId);
    if (!target) throw new Error("That doesn't exist.");
    if (args.action === "remove") {
      target.removedReason = reason;
      target.removedById = me.id;
    } else {
      target.removedReason = null;
      target.removedById = null;
    }
    logMod(db, branchId, me.id, args.action === "remove" ? "removed" : "restored",
      args.targetType, args.targetId, reason || "Restored after review");
    save(db);
    return { ok: true as const };
  },

  async getModQueue(args: { slug: string }) {
    const db = load();
    const me = meOf(db);
    const branch = db.branches.find((b) => b.slug === args.slug);
    if (!branch || !isModOf(db, me, branch)) return { reports: [] as ReturnType<typeof reportSummary>[], isMod: false };
    return {
      isMod: true,
      reports: db.reports.filter((r) => r.branchId === branch.id)
        .sort((a, b) => b.id - a.id).slice(0, 100).map((r) => reportSummary(db, r)),
    };
  },

  async getModerationHistory(_args: Record<string, never>) {
    const db = load();
    return {
      entries: [...db.modLog].sort((a, b) => b.id - a.id).slice(0, 100).map((l) => {
        const branch = db.branches.find((b) => b.id === l.branchId);
        return {
          ...logSummary(db, l),
          branchSlug: branch?.slug ?? "unknown",
          branchName: branch?.name ?? "Unknown community",
        };
      }),
    };
  },

  async getReports(_args: Record<string, never>) {
    const db = load();
    const me = meOf(db);
    const modBranches = db.branches.filter((b) => isModOf(db, me, b));
    if (modBranches.length === 0) return { reports: [] as (ReturnType<typeof reportSummary> & { branchSlug: string })[], isMod: false };
    return {
      isMod: true,
      reports: [...db.reports].sort((a, b) => b.id - a.id).slice(0, 200)
        .filter((r) => modBranches.some((b) => b.id === r.branchId))
        .map((r) => ({
          ...reportSummary(db, r),
          branchSlug: db.branches.find((b) => b.id === r.branchId)?.slug ?? "unknown",
        })),
    };
  },

  async resolveReport(args: { reportId: number; status: "resolved" | "dismissed"; note: string }) {
    const db = load();
    const me = requireMe(db);
    const report = db.reports.find((r) => r.id === args.reportId);
    if (!report) throw new Error("That report doesn't exist.");
    const branch = db.branches.find((b) => b.id === report.branchId);
    if (!branch || !isModOf(db, me, branch)) throw new Error("Only this community's moderators can do that.");
    report.status = args.status;
    report.resolutionNote = args.note;
    logMod(db, report.branchId, me.id,
      report.kind === "appeal" ? `appeal ${args.status}` : `report ${args.status}`,
      report.targetType, report.targetId, args.note);
    save(db);
    return { ok: true as const };
  },

  async setMod(args: { slug: string; handle: string; add: boolean }) {
    const db = load();
    const me = requireMe(db);
    const branch = db.branches.find((b) => b.slug === args.slug);
    if (!branch) throw new Error("That community doesn't exist.");
    if (!(branch.ownerId === me.id || me.isSpaceOwner)) throw new Error("Only the community owner can change moderators.");
    const target = db.profiles.find((p) => p.handle === args.handle.toLowerCase());
    if (!target) throw new Error(`No one here goes by @${args.handle} yet.`);
    if (args.add) {
      if (!db.mods.some((m) => m.branchId === branch.id && m.profileId === target.id)) {
        db.mods.push({ branchId: branch.id, profileId: target.id });
      }
      logMod(db, branch.id, me.id, "moderator added", "profile", target.id, `@${target.handle} is now a moderator`);
    } else {
      db.mods = db.mods.filter((m) => !(m.branchId === branch.id && m.profileId === target.id));
      logMod(db, branch.id, me.id, "moderator removed", "profile", target.id, `@${target.handle} is no longer a moderator`);
    }
    save(db);
    return { ok: true as const };
  },

  async setThreadModFlags(args: {
    threadId: number;
    pinned?: boolean;
    locked?: boolean;
    lockedReason?: string;
    nsfw?: boolean;
    flairId?: string | null;
  }) {
    const db = load();
    const me = requireMe(db);
    const t = db.threads.find((x) => x.id === args.threadId);
    if (!t) throw new Error("That post doesn't exist.");
    const branch = t.branchId !== null ? db.branches.find((b) => b.id === t.branchId) : null;
    const allowed = branch ? isModOf(db, me, branch) : (me.isSpaceOwner || t.authorId === me.id);
    if (!allowed) throw new Error("Only moderators can change that.");
    const logBranchId = branch?.id ?? 0;

    if (args.pinned !== undefined) {
      if (args.pinned && branch) {
        const pinnedCount = db.threads.filter((x) => x.branchId === branch.id && x.pinned && !x.removedReason && x.id !== t.id).length;
        if (pinnedCount >= 3) throw new Error("Limit 3 pinned posts per board. Unpin one first.");
      }
      t.pinned = args.pinned;
      logMod(db, logBranchId, me.id, args.pinned ? "pinned" : "unpinned", "thread", t.id, args.pinned ? "Pinned to board" : "Unpinned");
    }
    if (args.locked !== undefined) {
      t.locked = args.locked;
      t.lockedReason = args.locked ? (args.lockedReason?.trim() || "Locked by a moderator") : null;
      logMod(db, logBranchId, me.id, args.locked ? "locked" : "unlocked", "thread", t.id, t.lockedReason || "Comments unlocked");
    }
    if (args.nsfw !== undefined) {
      t.nsfw = args.nsfw;
      logMod(db, logBranchId, me.id, args.nsfw ? "marked 18+" : "unmarked 18+", "thread", t.id, args.nsfw ? "Marked 18+ / NSFW" : "Removed 18+ tag");
    }
    if (args.flairId !== undefined) {
      const nextFlair = branch ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId) : null;
      t.flair = nextFlair;
      logMod(db, logBranchId, me.id, "flair updated", "thread", t.id, nextFlair ? `Flair set to "${nextFlair.label}"` : "Flair removed");
    }
    save(db);
    return { ok: true as const };
  },

  async banUser(args: { slug: string; handle: string; reason: string }) {
    const db = load();
    const me = requireMe(db);
    const branch = db.branches.find((b) => b.slug === args.slug);
    if (!branch || !isModOf(db, me, branch)) throw new Error("Only this board's moderators can ban users.");
    const cleanHandle = args.handle.trim().toLowerCase().replace(/^@/, "");
    const target = db.profiles.find((p) => p.handle === cleanHandle);
    if (!target) throw new Error(`No user @${cleanHandle} found.`);
    if (target.id === me.id) throw new Error("You can't ban yourself.");
    if (isModOf(db, target, branch)) throw new Error("Remove them as a moderator before banning.");
    const reason = args.reason.trim();
    if (reason.length < 3) throw new Error("Add a reason for the ban.");
    if (!db.bans) db.bans = [];
    const existing = db.bans.find((b) => b.branchId === branch.id && b.profileId === target.id);
    if (existing) {
      existing.reason = reason;
      existing.bannedById = me.id;
    } else {
      db.bans.push({
        id: db.nextId++,
        branchId: branch.id,
        profileId: target.id,
        bannedById: me.id,
        reason,
        createdAt: nowIso(),
      });
    }
    logMod(db, branch.id, me.id, "banned", "profile", target.id, `@${target.handle} — ${reason}`);
    save(db);
    return { ok: true as const };
  },

  async unbanUser(args: { slug: string; profileId: number }) {
    const db = load();
    const me = requireMe(db);
    const branch = db.branches.find((b) => b.slug === args.slug);
    if (!branch || !isModOf(db, me, branch)) throw new Error("Only this board's moderators can unban users.");
    if (!db.bans) return { ok: true as const };
    const target = db.profiles.find((p) => p.id === args.profileId);
    db.bans = db.bans.filter((b) => !(b.branchId === branch.id && b.profileId === args.profileId));
    logMod(db, branch.id, me.id, "unbanned", "profile", args.profileId, target ? `@${target.handle} unbanned` : "User unbanned");
    save(db);
    return { ok: true as const };
  },

  async getModDashboard(_args: Record<string, never>) {
    const db = load();
    const me = meOf(db);
    const modBranches = db.branches.filter((b) => isModOf(db, me, b));
    const modIds = new Set(modBranches.map((b) => b.id));
    if (modBranches.length === 0) {
      return {
        isMod: false,
        boards: [] as { id: number; slug: string; name: string; accent: string }[],
        reports: [] as (ReturnType<typeof reportSummary> & { branchSlug: string })[],
        bans: [] as { id: number; branchSlug: string; profile: ProfileSummary; bannedBy: string | null; reason: string; createdAt: string }[],
        pinned: [] as ReturnType<typeof threadSummary>[],
        modLog: [] as (ReturnType<typeof logSummary> & { branchSlug: string })[],
      };
    }
    const reports = [...db.reports]
      .filter((r) => modIds.has(r.branchId))
      .sort((a, b) => b.id - a.id)
      .slice(0, 150)
      .map((r) => ({
        ...reportSummary(db, r),
        branchSlug: db.branches.find((b) => b.id === r.branchId)?.slug ?? "unknown",
      }));
    const bans = [...(db.bans ?? [])]
      .filter((b) => modIds.has(b.branchId))
      .sort((a, b) => b.id - a.id)
      .map((b) => ({
        id: b.id,
        branchSlug: db.branches.find((x) => x.id === b.branchId)?.slug ?? "unknown",
        profile: authorSummary(db, b.profileId),
        bannedBy: db.profiles.find((p) => p.id === b.bannedById)?.handle ?? null,
        reason: b.reason,
        createdAt: b.createdAt,
      }));
    const pinned = db.threads
      .filter((t) => t.branchId !== null && modIds.has(t.branchId) && t.pinned && !t.removedReason)
      .map((t) => threadSummary(db, me, t));
    const modLog = [...db.modLog]
      .filter((l) => modIds.has(l.branchId) || (me?.isSpaceOwner && l.branchId === 0))
      .sort((a, b) => b.id - a.id)
      .slice(0, 120)
      .map((l) => ({
        ...logSummary(db, l),
        branchSlug: db.branches.find((b) => b.id === l.branchId)?.slug ?? "global",
      }));
    return {
      isMod: true,
      boards: modBranches.map((b) => ({ id: b.id, slug: b.slug, name: b.name, accent: b.accent })),
      reports,
      bans,
      pinned,
      modLog,
    };
  },

  async getChats(_args: Record<string, never>) {
    const db = load();
    const me = meOf(db);
    if (!me) {
      return {
        conversations: [] as {
          peer: ProfileSummary;
          lastMessage: { id: number; body: string; fromMe: boolean; createdAt: string };
          unreadCount: number;
          isBlocked: boolean;
        }[],
        totalUnread: 0,
        people: [] as ProfileSummary[],
      };
    }
    const msgs = (db.messages ?? []).filter((m) => m.fromId === me.id || m.toId === me.id);
    const byPeer = new Map<number, typeof msgs>();
    for (const m of msgs) {
      const peerId = m.fromId === me.id ? m.toId : m.fromId;
      const list = byPeer.get(peerId) ?? [];
      list.push(m);
      byPeer.set(peerId, list);
    }
    const conversations = [...byPeer.entries()]
      .map(([peerId, list]) => {
        list.sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
        const last = list[list.length - 1]!;
        const unreadCount = list.filter((m) => m.toId === me.id && !m.readAt).length;
        const isBlocked = (db.blocks ?? []).some((b) => b.blockerId === me.id && b.blockedId === peerId);
        return {
          peer: authorSummary(db, peerId),
          lastMessage: { id: last.id, body: last.body, fromMe: last.fromId === me.id, createdAt: last.createdAt },
          unreadCount,
          isBlocked,
        };
      })
      .sort((a, b) => +new Date(b.lastMessage.createdAt) - +new Date(a.lastMessage.createdAt));
    const totalUnread = conversations.reduce((s, c) => s + c.unreadCount, 0);
    const people = db.profiles.filter((p) => p.id !== me.id).map((p) => profileSummary(db, p));
    return { conversations, totalUnread, people };
  },

  async getChatMessages(args: { handle: string }) {
    const db = load();
    const me = requireMe(db);
    const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
    const peer = db.profiles.find((p) => p.handle === clean);
    if (!peer) throw new Error(`No user @${clean} found.`);
    if (peer.id === me.id) throw new Error("You can't start a chat with yourself.");
    let changed = false;
    const now = nowIso();
    const list = (db.messages ?? [])
      .filter((m) => (m.fromId === me.id && m.toId === peer.id) || (m.fromId === peer.id && m.toId === me.id))
      .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
    for (const m of list) {
      if (m.toId === me.id && !m.readAt) {
        m.readAt = now;
        changed = true;
      }
    }
    if (changed) save(db);
    const isBlocked = (db.blocks ?? []).some((b) => b.blockerId === me.id && b.blockedId === peer.id);
    const blockedByPeer = (db.blocks ?? []).some((b) => b.blockerId === peer.id && b.blockedId === me.id);
    return {
      peer: profileSummary(db, peer),
      isBlocked,
      blockedByPeer,
      messages: list.map((m) => ({
        id: m.id,
        body: m.body,
        fromMe: m.fromId === me.id,
        readAt: m.readAt,
        createdAt: m.createdAt,
      })),
    };
  },

  async sendMessage(args: { handle: string; body: string }) {
    const db = load();
    const me = requireMe(db);
    const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
    const peer = db.profiles.find((p) => p.handle === clean);
    if (!peer) throw new Error(`No user @${clean} found.`);
    if (peer.id === me.id) throw new Error("You can't message yourself.");
    if ((db.blocks ?? []).some((b) => b.blockerId === me.id && b.blockedId === peer.id)) {
      throw new Error(`You blocked @${peer.handle}. Unblock them to send a message.`);
    }
    if ((db.blocks ?? []).some((b) => b.blockerId === peer.id && b.blockedId === me.id)) {
      throw new Error(`@${peer.handle} isn't accepting messages from you.`);
    }
    const peerPolicy = peer.dmPolicy ?? "everyone";
    if (peerPolicy === "none") {
      throw new Error(`@${peer.handle} has direct messages turned off.`);
    }
    if (peerPolicy === "followers") {
      const followsPeer = (db.follows ?? []).some((f) => f.followerId === me.id && f.followeeId === peer.id);
      const peerFollowsMe = (db.follows ?? []).some((f) => f.followerId === peer.id && f.followeeId === me.id);
      if (!followsPeer && !peerFollowsMe) {
        throw new Error(`@${peer.handle} only accepts messages from followers.`);
      }
    }
    const minAgo = Date.now() - 60_000;
    const recentSent = (db.messages ?? []).filter((m) => m.fromId === me.id && +new Date(m.createdAt) > minAgo).length;
    if (recentSent >= 30) throw new Error("Slow down — too many messages sent in the last minute.");
    const body = args.body.trim().slice(0, 2000);
    if (!body) throw new Error("Write a message first.");
    if (!db.messages) db.messages = [];
    const msg = {
      id: db.nextId++,
      fromId: me.id,
      toId: peer.id,
      body,
      readAt: null,
      createdAt: nowIso(),
    };
    db.messages.push(msg);
    save(db);
    return { id: msg.id };
  },

  async toggleBlockUser(args: { handle: string }) {
    const db = load();
    const me = requireMe(db);
    const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
    const peer = db.profiles.find((p) => p.handle === clean);
    if (!peer) throw new Error(`No user @${clean} found.`);
    if (peer.id === me.id) throw new Error("You can't block yourself.");
    if (!db.blocks) db.blocks = [];
    const idx = db.blocks.findIndex((b) => b.blockerId === me.id && b.blockedId === peer.id);
    if (idx >= 0) {
      db.blocks.splice(idx, 1);
      save(db);
      return { blocked: false };
    }
    db.blocks.push({ blockerId: me.id, blockedId: peer.id });
    save(db);
    return { blocked: true };
  },

  async toggleFollow(args: { handle: string }) {
    const db = load();
    const me = requireMe(db);
    const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
    const target = db.profiles.find((p) => p.handle === clean);
    if (!target) throw new Error(`No user @${clean} found.`);
    if (target.id === me.id) throw new Error("You can't follow yourself.");
    if (!db.follows) db.follows = [];
    const idx = db.follows.findIndex((f) => f.followerId === me.id && f.followeeId === target.id);
    if (idx >= 0) {
      db.follows.splice(idx, 1);
      save(db);
      return { following: false };
    }
    db.follows.push({ followerId: me.id, followeeId: target.id, createdAt: nowIso() });
    save(db);
    return { following: true };
  },
};

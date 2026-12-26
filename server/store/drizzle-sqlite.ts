import fs from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "../db/schema.js";
import {
  generateAvailableHandle,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  isReservedOwnerEmail,
  SESSION_TTL_MS,
  shouldGrantSpaceOwner,
  verifyFirebaseIdToken,
  verifyPassword,
  type VerifyGoogleTokenFn,
} from "../auth.js";
import { createOpenAiModChecker, type AiModCheckFn } from "../ai-mod.js";
import { DEFAULT_FEEDS } from "../rss-lib.mjs";
import {
  HttpError,
  type ActivityPubActorKey,
  type ActivityPubFollower,
  type BanyanStore,
  type ExportedBoard,
  type RssFeedRecord,
  type SessionContext,
  type SessionUser,
} from "./types.js";
import { evaluateAutoMod, parseAutoModRules } from "../../src/lib/automod.js";
import { parseStoredFlair, parseStoredFlairs, resolveFlairById, sanitizeBranchFlairs } from "../../src/lib/flairs.js";
import {
  rankForYouThreads,
  sanitizeSignalList,
  sortThreadsWithRanking,
  type ForYouContext,
  type RankOptions,
} from "../../src/lib/ranking.js";
import type {
  ActivityVisibility,
  BranchSummary,
  CommentSummary,
  DmPolicy,
  LogSummary,
  ProfileSummary,
  ReportSummary,
  ThreadSummary,
} from "../../src/api/types.js";

import { STARTER_BOARDS } from "../../src/api/starter-boards.js";

const PALETTE_ACCENTS: Record<string, string> = {
  canopy: "#1e5c3a",
  bark: "#7a4a2b",
  marigold: "#c47f12",
  dusk: "#4a4a7a",
  river: "#315c7a",
  clay: "#b4552d",
  moss: "#5c7a3a",
};

const STARTERS = STARTER_BOARDS;

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    handle TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    theme TEXT NOT NULL DEFAULT 'canopy',
    accent TEXT NOT NULL DEFAULT '#1e5c3a',
    pattern TEXT NOT NULL DEFAULT 'roots',
    avatar_url TEXT,
    banner_url TEXT,
    hide_from_search INTEGER NOT NULL DEFAULT 1,
    activity_visibility TEXT NOT NULL DEFAULT 'public',
    dm_policy TEXT NOT NULL DEFAULT 'everyone',
    show_online INTEGER NOT NULL DEFAULT 1,
    is_space_owner INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT NOT NULL,
    google_uid TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    profile_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS branches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    rules TEXT NOT NULL DEFAULT '',
    automod_rules TEXT NOT NULL DEFAULT '',
    flairs TEXT NOT NULL DEFAULT '[]',
    accent TEXT NOT NULL DEFAULT '#1e5c3a',
    owner_profile_id INTEGER,
    is_starter INTEGER NOT NULL DEFAULT 0,
    nsfw INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS branch_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id INTEGER NOT NULL,
    profile_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS branch_members_unique ON branch_members (branch_id, profile_id)`,
  `CREATE TABLE IF NOT EXISTS branch_mods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id INTEGER NOT NULL,
    profile_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS branch_mods_unique ON branch_mods (branch_id, profile_id)`,
  `CREATE TABLE IF NOT EXISTS threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id INTEGER,
    author_profile_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    link_url TEXT,
    image_url TEXT,
    flair TEXT,
    nsfw INTEGER NOT NULL DEFAULT 0,
    ai_labeled INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0,
    locked_reason TEXT,
    removed_reason TEXT,
    removed_by_profile_id INTEGER,
    removed_at INTEGER,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    last_activity_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL,
    parent_id INTEGER,
    author_profile_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    ai_labeled INTEGER NOT NULL DEFAULT 0,
    removed_reason TEXT,
    removed_by_profile_id INTEGER,
    removed_at INTEGER,
    created_at INTEGER NOT NULL,
    edited_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS votes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL,
    target_type TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    value INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS votes_unique ON votes (profile_id, target_type, target_id)`,
  `CREATE TABLE IF NOT EXISTS save_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS save_folders_unique ON save_folders (profile_id, name)`,
  `CREATE TABLE IF NOT EXISTS saves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    folder_id INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS saves_unique ON saves (profile_id, thread_id)`,
  `CREATE TABLE IF NOT EXISTS bans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id INTEGER NOT NULL,
    profile_id INTEGER NOT NULL,
    banned_by_profile_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS bans_unique ON bans (branch_id, profile_id)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_profile_id INTEGER NOT NULL,
    to_profile_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    read_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    blocker_profile_id INTEGER NOT NULL,
    blocked_profile_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS blocks_unique ON blocks (blocker_profile_id, blocked_profile_id)`,
  `CREATE TABLE IF NOT EXISTS follows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    follower_profile_id INTEGER NOT NULL,
    followee_profile_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS follows_unique ON follows (follower_profile_id, followee_profile_id)`,
  `CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id INTEGER NOT NULL,
    reporter_profile_id INTEGER NOT NULL,
    target_type TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'report',
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    resolution_note TEXT,
    resolved_by_profile_id INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mod_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id INTEGER NOT NULL,
    actor_profile_id INTEGER,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id INTEGER,
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rss_feeds (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    branch_slug TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ap_keys (
    actor_key TEXT PRIMARY KEY,
    public_key_pem TEXT NOT NULL,
    private_key_pem TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ap_followers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_slug TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    inbox_url TEXT NOT NULL,
    shared_inbox_url TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ap_followers_unique ON ap_followers (board_slug, actor_id)`,
];

type ProfileRow = typeof schema.profiles.$inferSelect;
type BranchRow = typeof schema.branches.$inferSelect;
type ThreadRow = typeof schema.threads.$inferSelect;
type CommentRow = typeof schema.comments.$inferSelect;
type ReportRow = typeof schema.reports.$inferSelect;
type ModLogRow = typeof schema.modLog.$inferSelect;

type Snapshot = {
  profiles: ProfileRow[];
  branches: BranchRow[];
  members: (typeof schema.branchMembers.$inferSelect)[];
  mods: (typeof schema.branchMods.$inferSelect)[];
  threads: ThreadRow[];
  comments: CommentRow[];
  votes: (typeof schema.votes.$inferSelect)[];
  saves: (typeof schema.saves.$inferSelect)[];
  saveFolders: (typeof schema.saveFolders.$inferSelect)[];
  bans: (typeof schema.bans.$inferSelect)[];
  messages: (typeof schema.messages.$inferSelect)[];
  blocks: (typeof schema.blocks.$inferSelect)[];
  follows: (typeof schema.follows.$inferSelect)[];
  reports: ReportRow[];
  modLog: ModLogRow[];
};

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

const iso = (d: Date | number | null | undefined): string =>
  d instanceof Date ? d.toISOString() : typeof d === "number" ? new Date(d).toISOString() : new Date(0).toISOString();

function extractMentions(...texts: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const re = /(?:^|[\s([{"'“])@([A-Za-z0-9_]{3,24})/g;
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(re)) {
      const h = (m[1] ?? "").toLowerCase();
      if (h) seen.add(h);
    }
  }
  return [...seen];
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
    set.add(c.authorProfileId);
  }
  const counts = new Map<number, number>();
  for (const [threadId, set] of byThread) counts.set(threadId, set.size);
  return counts;
}

function buildForYouContext(
  s: Snapshot,
  me: ProfileRow | null,
  args: { recentBoards?: string[]; recentTags?: string[] },
): ForYouContext {
  const branchSlugById = new Map(s.branches.map((b) => [b.id, b.slug.toLowerCase()]));
  const joinedBranchSlugs = new Set<string>();
  const followingAuthorIds = new Set<number>();
  const affinityBranchSlugs = new Set<string>();
  const affinityTags = new Set<string>();

  if (me) {
    for (const m of s.members) {
      if (m.profileId === me.id) {
        const slug = branchSlugById.get(m.branchId);
        if (slug) joinedBranchSlugs.add(slug);
      }
    }
    for (const f of s.follows) {
      if (f.followerProfileId === me.id) followingAuthorIds.add(f.followeeProfileId);
    }
    const engagedThreadIds = new Set<number>();
    for (const v of s.votes) {
      if (v.profileId === me.id && v.targetType === "thread" && v.value > 0) engagedThreadIds.add(v.targetId);
    }
    for (const sv of s.saves) {
      if (sv.profileId === me.id) engagedThreadIds.add(sv.threadId);
    }
    for (const c of s.comments) {
      if (c.authorProfileId === me.id && !c.removedReason) engagedThreadIds.add(c.threadId);
    }
    for (const t of s.threads) {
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

export type DrizzleSqliteOptions = {
  url?: string;
  authToken?: string;
  verifyGoogleToken?: VerifyGoogleTokenFn;
  checkContentSafety?: AiModCheckFn;
};

export function createDrizzleSqliteStore(options: DrizzleSqliteOptions = {}): BanyanStore {
  const verifyGoogleToken: VerifyGoogleTokenFn = options.verifyGoogleToken ?? verifyFirebaseIdToken;
  const checkContentSafety: AiModCheckFn = options.checkContentSafety ?? createOpenAiModChecker();
  const url = options.url || process.env.DATABASE_URL || "file:./data/banyan.db";
  if (url.startsWith("file:") && url !== "file::memory:") {
    const filePath = url.slice("file:".length);
    const dir = path.dirname(path.resolve(filePath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const client: Client = createClient({
    url,
    authToken: options.authToken || process.env.DATABASE_AUTH_TOKEN || undefined,
  });
  const db: LibSQLDatabase<typeof schema> = drizzle(client, { schema });

  async function loadSnapshot(): Promise<Snapshot> {
    const [
      profiles,
      branches,
      members,
      mods,
      threads,
      comments,
      votes,
      saves,
      saveFolders,
      bans,
      messages,
      blocks,
      follows,
      reports,
      modLog,
    ] = await Promise.all([
      db.select().from(schema.profiles),
      db.select().from(schema.branches),
      db.select().from(schema.branchMembers),
      db.select().from(schema.branchMods),
      db.select().from(schema.threads),
      db.select().from(schema.comments),
      db.select().from(schema.votes),
      db.select().from(schema.saves),
      db.select().from(schema.saveFolders),
      db.select().from(schema.bans),
      db.select().from(schema.messages),
      db.select().from(schema.blocks),
      db.select().from(schema.follows),
      db.select().from(schema.reports),
      db.select().from(schema.modLog),
    ]);
    return {
      profiles,
      branches,
      members,
      mods,
      threads,
      comments,
      votes,
      saves,
      saveFolders,
      bans,
      messages,
      blocks,
      follows,
      reports,
      modLog,
    };
  }

  function profileSummary(s: Snapshot, p: ProfileRow, includePrivate = false): ProfileSummary {
    return {
      id: p.id,
      handle: p.handle,
      name: p.name,
      bio: p.bio,
      location: p.location,
      contact: includePrivate ? p.contact : null,
      theme: p.theme,
      accent: p.accent,
      pattern: p.pattern,
      avatarUrl: p.avatarUrl ?? null,
      bannerUrl: p.bannerUrl ?? null,
      hideFromSearch: Boolean(p.hideFromSearch),
      activityVisibility: (p.activityVisibility as ActivityVisibility) || "public",
      dmPolicy: (p.dmPolicy as DmPolicy) || "everyone",
      showOnline: Boolean(p.showOnline),
      followerCount: s.follows.filter((f) => f.followeeProfileId === p.id).length,
      followingCount: s.follows.filter((f) => f.followerProfileId === p.id).length,
      isSpaceOwner: Boolean(p.isSpaceOwner),
      createdAt: iso(p.createdAt),
      threadCount: s.threads.filter((t) => t.authorProfileId === p.id).length,
      commentCount: s.comments.filter((c) => c.authorProfileId === p.id).length,
    };
  }

  function fallbackProfile(s: Snapshot, id: number): ProfileSummary {
    return {
      id,
      handle: "former-member",
      name: "Former member",
      bio: "",
      location: "",
      contact: null,
      theme: "canopy",
      accent: "#5f7263",
      pattern: "roots",
      avatarUrl: null,
      bannerUrl: null,
      hideFromSearch: true,
      activityVisibility: "public",
      dmPolicy: "everyone",
      showOnline: false,
      followerCount: 0,
      followingCount: 0,
      isSpaceOwner: false,
      createdAt: new Date(0).toISOString(),
      threadCount: s.threads.filter((t) => t.authorProfileId === id).length,
      commentCount: s.comments.filter((c) => c.authorProfileId === id).length,
    };
  }

  function authorSummary(s: Snapshot, id: number): ProfileSummary {
    const p = s.profiles.find((x) => x.id === id);
    return p ? profileSummary(s, p) : fallbackProfile(s, id);
  }

  function isModOf(s: Snapshot, me: ProfileRow | null, b: BranchRow): boolean {
    if (!me) return false;
    return (
      Boolean(me.isSpaceOwner) ||
      b.ownerProfileId === me.id ||
      s.mods.some((m) => m.branchId === b.id && m.profileId === me.id)
    );
  }

  function branchSummary(s: Snapshot, me: ProfileRow | null, b: BranchRow): BranchSummary {
    const owner = b.ownerProfileId ? s.profiles.find((p) => p.id === b.ownerProfileId) : undefined;
    return {
      id: b.id,
      slug: b.slug,
      name: b.name,
      description: b.description,
      rules: b.rules,
      automodRules: b.automodRules ?? "",
      flairs: parseStoredFlairs(b.flairs),
      accent: b.accent,
      isStarter: Boolean(b.isStarter),
      nsfw: Boolean(b.nsfw),
      memberCount: s.members.filter((m) => m.branchId === b.id).length,
      threadCount: s.threads.filter((t) => t.branchId === b.id && !t.removedReason && !t.nsfw).length,
      joined: Boolean(me && s.members.some((m) => m.branchId === b.id && m.profileId === me.id)),
      isOwner: Boolean(me && (b.ownerProfileId === me.id || me.isSpaceOwner)),
      isMod: isModOf(s, me, b),
      owner: owner ? profileSummary(s, owner) : null,
      mods: s.mods
        .filter((m) => m.branchId === b.id)
        .map((m) => s.profiles.find((p) => p.id === m.profileId))
        .filter((p): p is ProfileRow => Boolean(p))
        .map((p) => profileSummary(s, p)),
      createdAt: iso(b.createdAt),
    };
  }

  const scoreOf = (s: Snapshot, type: "thread" | "comment", id: number) =>
    s.votes.filter((v) => v.targetType === type && v.targetId === id).reduce((acc, v) => acc + v.value, 0);

  const myVoteOf = (s: Snapshot, me: ProfileRow | null, type: "thread" | "comment", id: number) =>
    me ? s.votes.find((v) => v.profileId === me.id && v.targetType === type && v.targetId === id)?.value ?? 0 : 0;

  function canViewAuthorActivity(s: Snapshot, me: ProfileRow | null, authorId: number): boolean {
    if (me?.id === authorId) return true;
    const author = s.profiles.find((p) => p.id === authorId);
    if (!author) return true;
    const vis = author.activityVisibility ?? "public";
    if (vis === "public") return true;
    if (vis === "private") return false;
    return Boolean(me && s.follows.some((f) => f.followerProfileId === me.id && f.followeeProfileId === authorId));
  }

  function canViewThread(s: Snapshot, me: ProfileRow | null, t: ThreadRow): boolean {
    if (t.branchId !== null) return true;
    return canViewAuthorActivity(s, me, t.authorProfileId);
  }

  function threadSummary(s: Snapshot, me: ProfileRow | null, t: ThreadRow): ThreadSummary {
    const isProfilePost = t.branchId === null;
    const branch = t.branchId !== null ? s.branches.find((b) => b.id === t.branchId) : undefined;
    const author = authorSummary(s, t.authorProfileId);
    const removed = Boolean(t.removedReason);
    const hide =
      removed &&
      !(branch && isModOf(s, me, branch)) &&
      !(isProfilePost && me?.isSpaceOwner) &&
      me?.id !== t.authorProfileId;
    const remover = t.removedByProfileId ? s.profiles.find((p) => p.id === t.removedByProfileId) : undefined;
    const mySave = me ? s.saves.find((x) => x.profileId === me.id && x.threadId === t.id) : undefined;
    return {
      id: t.id,
      title: hide ? "Removed by a moderator" : t.title,
      body: hide ? "" : t.body,
      linkUrl: hide ? null : t.linkUrl,
      imageUrl: hide ? null : t.imageUrl,
      flair: hide ? null : parseStoredFlair(t.flair),
      nsfw: Boolean(t.nsfw || branch?.nsfw),
      aiLabeled: Boolean(t.aiLabeled),
      pinned: Boolean(t.pinned),
      locked: Boolean(t.locked),
      lockedReason: t.lockedReason ?? null,
      isProfilePost,
      score: scoreOf(s, "thread", t.id),
      myVote: myVoteOf(s, me, "thread", t.id),
      commentCount: s.comments.filter((c) => c.threadId === t.id).length,
      saved: Boolean(mySave),
      savedFolderId: mySave?.folderId ?? null,
      removedReason: t.removedReason ?? null,
      removedBy: remover ? remover.handle : null,
      author,
      branchSlug: isProfilePost ? "" : branch?.slug ?? "unknown",
      branchName: isProfilePost ? `@${author.handle}` : branch?.name ?? "Unknown board",
      branchAccent: isProfilePost ? author.accent : branch?.accent ?? "#1e5c3a",
      hashtags: hide ? [] : extractHashtags(t.title, t.body),
      createdAt: iso(t.createdAt),
      editedAt: t.editedAt ? iso(t.editedAt) : null,
      lastActivityAt: iso(t.lastActivityAt),
    };
  }

  function commentSummary(s: Snapshot, me: ProfileRow | null, c: CommentRow): CommentSummary {
    const thread = s.threads.find((t) => t.id === c.threadId);
    const branch = thread?.branchId ? s.branches.find((b) => b.id === thread.branchId) : undefined;
    const hide = Boolean(c.removedReason) && !(branch && isModOf(s, me, branch)) && me?.id !== c.authorProfileId;
    const remover = c.removedByProfileId ? s.profiles.find((p) => p.id === c.removedByProfileId) : undefined;
    return {
      id: c.id,
      threadId: c.threadId,
      parentId: c.parentId ?? null,
      body: hide ? "" : c.body,
      aiLabeled: Boolean(c.aiLabeled),
      score: scoreOf(s, "comment", c.id),
      myVote: myVoteOf(s, me, "comment", c.id),
      removedReason: c.removedReason ?? null,
      removedBy: remover ? remover.handle : null,
      author: authorSummary(s, c.authorProfileId),
      createdAt: iso(c.createdAt),
      editedAt: c.editedAt ? iso(c.editedAt) : null,
    };
  }

  function reportSummary(s: Snapshot, r: ReportRow): ReportSummary {
    return {
      id: r.id,
      kind: r.kind,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      status: r.status,
      resolutionNote: r.resolutionNote ?? null,
      reporter: authorSummary(s, r.reporterProfileId),
      createdAt: iso(r.createdAt),
    };
  }

  function logSummary(s: Snapshot, l: ModLogRow): LogSummary {
    return {
      id: l.id,
      action: l.action,
      targetType: l.targetType,
      targetId: l.targetId ?? null,
      reason: l.reason,
      actorHandle: l.actorProfileId ? s.profiles.find((p) => p.id === l.actorProfileId)?.handle ?? null : null,
      createdAt: iso(l.createdAt),
    };
  }

  async function logMod(
    branchId: number,
    actorProfileId: number | null,
    action: string,
    targetType: string,
    targetId: number | null,
    reason: string,
  ) {
    await db.insert(schema.modLog).values({
      branchId,
      actorProfileId,
      action,
      targetType,
      targetId,
      reason,
      createdAt: new Date(),
    });
  }

  async function issueSession(profileId: number, ctx: SessionContext) {
    const { rawToken, tokenHash } = generateSessionToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await db.insert(schema.sessions).values({
      id: tokenHash,
      profileId,
      expiresAt,
      createdAt: now,
    });
    ctx.setSessionToken?.(rawToken);
  }

  function meFromSnapshot(s: Snapshot, ctx: SessionContext): ProfileRow | null {
    if (!ctx.profileId) return null;
    return s.profiles.find((p) => p.id === ctx.profileId) ?? null;
  }

  function requireMeFromSnapshot(s: Snapshot, ctx: SessionContext): ProfileRow {
    const me = meFromSnapshot(s, ctx);
    if (!me) throw new HttpError(401, "Create a profile first.");
    return me;
  }

  async function ensureStartersInternal(): Promise<number> {
    const existing = await db.select().from(schema.branches);
    const existingSlugs = new Set(existing.map((b) => b.slug));
    let created = 0;
    for (const s of STARTERS) {
      if (!existingSlugs.has(s.slug)) {
        await db.insert(schema.branches).values({
          slug: s.slug,
          name: s.name,
          description: s.description,
          rules: s.rules,
          accent: s.accent,
          ownerProfileId: null,
          isStarter: 1,
          nsfw: 0,
          createdAt: new Date(),
        });
        created++;
      }
    }
    return created;
  }

  async function ensureDefaultRssFeeds() {
    const existing = await db.select().from(schema.rssFeeds);
    const legacyIds = new Set(["default-npr-news", "default-hn-front", "default-ars-tech"]);
    const isLegacyOnly = existing.length > 0 && existing.every((f) => legacyIds.has(f.id));
    if (existing.length > 0 && !isLegacyOnly) return;
    const now = new Date();
    for (const feed of DEFAULT_FEEDS) {
      await db
        .insert(schema.rssFeeds)
        .values({
          id: feed.id,
          label: feed.label,
          url: feed.url,
          branchSlug: feed.branchSlug,
          createdAt: now,
        })
        .onConflictDoNothing();
    }
  }

  return {
    driverName: url.startsWith("libsql://") ? "drizzle-libsql-remote" : "drizzle-sqlite",

    async init() {
      for (const stmt of SCHEMA_STATEMENTS) {
        await client.execute(stmt);
      }
      const migrations = [
        "ALTER TABLE profiles ADD COLUMN google_uid TEXT",
        "ALTER TABLE branches ADD COLUMN automod_rules TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE branches ADD COLUMN flairs TEXT NOT NULL DEFAULT '[]'",
        "ALTER TABLE threads ADD COLUMN flair TEXT",
        "ALTER TABLE threads ADD COLUMN ai_labeled INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE threads ADD COLUMN edited_at INTEGER",
        "ALTER TABLE comments ADD COLUMN ai_labeled INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE comments ADD COLUMN edited_at INTEGER",
      ];
      for (const stmt of migrations) {
        try {
          await client.execute(stmt);
        } catch {
          // Column already exists on fresh or migrated databases.
        }
      }
      await ensureStartersInternal();
      await ensureDefaultRssFeeds();
    },

    async close() {
      client.close();
    },

    async resolveSession(rawToken: string): Promise<SessionUser | null> {
      const tokenHash = hashSessionToken(rawToken);
      const now = new Date();
      const rows = await db
        .select()
        .from(schema.sessions)
        .where(and(eq(schema.sessions.id, tokenHash), gt(schema.sessions.expiresAt, now)))
        .limit(1);
      const sess = rows[0];
      if (!sess) return null;
      const profs = await db
        .select()
        .from(schema.profiles)
        .where(eq(schema.profiles.id, sess.profileId))
        .limit(1);
      const prof = profs[0];
      if (!prof) return null;
      return {
        id: prof.id,
        handle: prof.handle,
        isSpaceOwner: Boolean(prof.isSpaceOwner),
      };
    },

    rssFeeds: {
      async list(): Promise<RssFeedRecord[]> {
        const rows = await db.select().from(schema.rssFeeds);
        return rows.map((r) => ({
          id: r.id,
          label: r.label,
          url: r.url,
          branchSlug: r.branchSlug,
          createdAt: iso(r.createdAt),
        }));
      },
      async add(feed: RssFeedRecord): Promise<RssFeedRecord> {
        await db.insert(schema.rssFeeds).values({
          id: feed.id,
          label: feed.label,
          url: feed.url,
          branchSlug: feed.branchSlug,
          createdAt: new Date(feed.createdAt),
        });
        return feed;
      },
      async remove(id: string): Promise<boolean> {
        const existing = await db.select().from(schema.rssFeeds).where(eq(schema.rssFeeds.id, id)).limit(1);
        if (!existing[0]) return false;
        await db.delete(schema.rssFeeds).where(eq(schema.rssFeeds.id, id));
        return true;
      },
    },

    activityPub: {
      async getActorKey(actorKey: string): Promise<ActivityPubActorKey | null> {
        const rows = await db
          .select()
          .from(schema.apKeys)
          .where(eq(schema.apKeys.actorKey, actorKey))
          .limit(1);
        const r = rows[0];
        if (!r) return null;
        return {
          actorKey: r.actorKey,
          publicKeyPem: r.publicKeyPem,
          privateKeyPem: r.privateKeyPem,
          createdAt: iso(r.createdAt),
        };
      },
      async saveActorKey(key: ActivityPubActorKey): Promise<ActivityPubActorKey> {
        await db
          .insert(schema.apKeys)
          .values({
            actorKey: key.actorKey,
            publicKeyPem: key.publicKeyPem,
            privateKeyPem: key.privateKeyPem,
            createdAt: new Date(key.createdAt),
          })
          .onConflictDoNothing();
        return key;
      },
      async listFollowers(boardSlug: string): Promise<ActivityPubFollower[]> {
        const slug = boardSlug.toLowerCase();
        const rows = await db
          .select()
          .from(schema.apFollowers)
          .where(eq(schema.apFollowers.boardSlug, slug));
        return rows.map((r) => ({
          boardSlug: r.boardSlug,
          actorId: r.actorId,
          inboxUrl: r.inboxUrl,
          sharedInboxUrl: r.sharedInboxUrl ?? null,
          createdAt: iso(r.createdAt),
        }));
      },
      async addFollower(follower: ActivityPubFollower): Promise<void> {
        const slug = follower.boardSlug.toLowerCase();
        const existing = await db
          .select()
          .from(schema.apFollowers)
          .where(and(eq(schema.apFollowers.boardSlug, slug), eq(schema.apFollowers.actorId, follower.actorId)))
          .limit(1);
        if (existing[0]) {
          await db
            .update(schema.apFollowers)
            .set({ inboxUrl: follower.inboxUrl, sharedInboxUrl: follower.sharedInboxUrl })
            .where(eq(schema.apFollowers.id, existing[0].id));
          return;
        }
        await db.insert(schema.apFollowers).values({
          boardSlug: slug,
          actorId: follower.actorId,
          inboxUrl: follower.inboxUrl,
          sharedInboxUrl: follower.sharedInboxUrl,
          createdAt: new Date(follower.createdAt),
        });
      },
      async removeFollower(boardSlug: string, actorId: string): Promise<boolean> {
        const slug = boardSlug.toLowerCase();
        const existing = await db
          .select()
          .from(schema.apFollowers)
          .where(and(eq(schema.apFollowers.boardSlug, slug), eq(schema.apFollowers.actorId, actorId)))
          .limit(1);
        if (!existing[0]) return false;
        await db.delete(schema.apFollowers).where(eq(schema.apFollowers.id, existing[0].id));
        return true;
      },
      async countFollowers(boardSlug: string): Promise<number> {
        const slug = boardSlug.toLowerCase();
        const rows = await db
          .select()
          .from(schema.apFollowers)
          .where(eq(schema.apFollowers.boardSlug, slug));
        return rows.length;
      },
    },

    async getExportedBoards(slug?: string): Promise<Map<string, ExportedBoard>> {
      const s = await loadSnapshot();
      const map = new Map<string, ExportedBoard>();
      const targetBranches = slug ? s.branches.filter((b) => b.slug === slug.toLowerCase()) : s.branches;
      for (const b of targetBranches) {
        const bThreads = s.threads
          .filter((t) => t.branchId === b.id && !t.removedReason)
          .sort((a, b2) => +new Date(b2.createdAt) - +new Date(a.createdAt))
          .slice(0, 50)
          .map((t) => ({
            id: t.id,
            title: t.title,
            body: t.body,
            authorHandle: s.profiles.find((p) => p.id === t.authorProfileId)?.handle ?? "member",
            linkUrl: t.linkUrl,
            createdAt: iso(t.createdAt),
          }));
        map.set(b.slug, {
          slug: b.slug,
          name: b.name,
          description: b.description,
          threads: bThreads,
        });
      }
      return map;
    },

    actions: {
      async bootstrap(_args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        return {
          me: me ? profileSummary(s, me, true) : null,
          canWrite: true,
          isSpaceOwner: Boolean(me?.isSpaceOwner),
          branches: [...s.branches]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((b) => branchSummary(s, me, b)),
          totalThreads: s.threads.length,
          totalProfiles: s.profiles.length,
        };
      },

      async ensureStarterBranches() {
        const created = await ensureStartersInternal();
        return { created };
      },

      async getFeed(args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        let rows = s.threads.filter((t) => canViewThread(s, me, t));
        if (args.scope === "branch") {
          const branch = s.branches.find((b) => b.slug === args.branchSlug);
          rows = branch ? rows.filter((t) => t.branchId === branch.id) : [];
        } else if (args.scope === "home") {
          const joined = new Set(me ? s.members.filter((m) => m.profileId === me.id).map((m) => m.branchId) : []);
          rows = rows.filter(
            (t) => (t.branchId !== null && joined.has(t.branchId)) || (me && t.branchId === null && t.authorProfileId === me.id),
          );
        } else if (args.scope === "following") {
          const followingIds = new Set(me ? s.follows.filter((f) => f.followerProfileId === me.id).map((f) => f.followeeProfileId) : []);
          rows = rows.filter(
            (t) => followingIds.has(t.authorProfileId) || (me && t.branchId === null && t.authorProfileId === me.id),
          );
        }
        if (args.hashtag) {
          const tag = normalizeTag(args.hashtag);
          rows = rows.filter((t) => !t.removedReason && extractHashtags(t.title, t.body).includes(tag));
        }
        const uniqueCommenterCounts = buildUniqueCommenterCounts(s.comments);
        const rankOpts: RankOptions = {
          uniqueCommenterCounts,
          diversifyAuthors: true,
          diversifyBoards: args.scope !== "branch",
        };
        const summaries =
          args.scope === "for_you"
            ? rankForYouThreads(
                rows.filter((t) => !t.removedReason).map((t) => threadSummary(s, me, t)),
                buildForYouContext(s, me, args),
                rankOpts,
              )
            : args.scope === "branch"
              ? [
                  ...sortThreadsWithRanking(
                    rows.filter((t) => t.pinned && !t.removedReason).map((t) => threadSummary(s, me, t)),
                    args.sort ?? "new",
                    { ...rankOpts, diversifyAuthors: false },
                  ),
                  ...sortThreadsWithRanking(
                    rows.filter((t) => !(t.pinned && !t.removedReason)).map((t) => threadSummary(s, me, t)),
                    args.sort ?? "new",
                    rankOpts,
                  ),
                ]
              : sortThreadsWithRanking(rows.map((t) => threadSummary(s, me, t)), args.sort ?? "new", rankOpts);
        return {
          threads: summaries.slice(0, args.limit ?? 60),
          joinedCount: me ? s.members.filter((m) => m.profileId === me.id).length : 0,
        };
      },

      async getBranch(args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch) return { branch: null, modLog: [] };
        return {
          branch: branchSummary(s, me, branch),
          modLog: s.modLog
            .filter((l) => l.branchId === branch.id)
            .sort((a, b) => b.id - a.id)
            .slice(0, 50)
            .map((l) => logSummary(s, l)),
        };
      },

      async getThread(args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const t = s.threads.find((x) => x.id === args.id);
        if (!t || !canViewThread(s, me, t)) return { thread: null, comments: [], branch: null };
        const branch = t.branchId !== null ? s.branches.find((b) => b.id === t.branchId) : undefined;
        return {
          thread: threadSummary(s, me, t),
          comments: s.comments
            .filter((c) => c.threadId === t.id)
            .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))
            .map((c) => commentSummary(s, me, c)),
          branch: branch ? branchSummary(s, me, branch) : null,
        };
      },

      async getProfile(args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const p = s.profiles.find((x) => x.handle === args.handle.toLowerCase());
        if (!p) {
          return {
            profile: null,
            isMe: false,
            isFollowing: false,
            canViewActivity: false,
            threads: [],
            comments: [],
            saved: [],
            saveFolders: [],
            joinedBranches: [],
          };
        }
        const isMe = me?.id === p.id;
        const isFollowing = Boolean(me && !isMe && s.follows.some((f) => f.followerProfileId === me.id && f.followeeProfileId === p.id));
        const vis = p.activityVisibility ?? "public";
        const canViewActivity = isMe || vis === "public" || (vis === "followers" && isFollowing);
        const mySaves = isMe ? s.saves.filter((x) => x.profileId === p.id) : [];
        const savedRows = mySaves
          .map((x) => s.threads.find((t) => t.id === x.threadId))
          .filter((t): t is ThreadRow => Boolean(t));
        const saveFolders = isMe
          ? s.saveFolders
              .filter((f) => f.profileId === p.id)
              .map((f) => ({
                id: f.id,
                name: f.name,
                count: mySaves.filter((x) => (x.folderId ?? null) === f.id && s.threads.some((t) => t.id === x.threadId)).length,
              }))
          : [];
        return {
          profile: profileSummary(s, p, isMe),
          isMe,
          isFollowing,
          canViewActivity,
          threads: canViewActivity ? s.threads.filter((t) => t.authorProfileId === p.id).map((t) => threadSummary(s, me, t)) : [],
          comments: canViewActivity ? s.comments.filter((c) => c.authorProfileId === p.id).map((c) => commentSummary(s, me, c)) : [],
          saved: savedRows.map((t) => threadSummary(s, me, t)),
          saveFolders,
          joinedBranches: canViewActivity
            ? s.branches
                .filter((b) => s.members.some((m) => m.branchId === b.id && m.profileId === p.id))
                .map((b) => branchSummary(s, me, b))
            : [],
        };
      },

      async getInbox(_args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        if (!me) return { hasProfile: false, replies: [] };
        const myThreadIds = new Set(s.threads.filter((t) => t.authorProfileId === me.id).map((t) => t.id));
        const myCommentIds = new Set(s.comments.filter((c) => c.authorProfileId === me.id).map((c) => c.id));
        const myHandle = me.handle.toLowerCase();
        const replies = s.comments
          .filter((c) => {
            if (c.authorProfileId === me.id || c.removedReason) return false;
            if (myThreadIds.has(c.threadId) || (c.parentId !== null && myCommentIds.has(c.parentId))) return true;
            return extractMentions(c.body).includes(myHandle);
          })
          .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
          .slice(0, 100)
          .map((c) => {
            const thread = s.threads.find((t) => t.id === c.threadId);
            const branch = thread?.branchId ? s.branches.find((b) => b.id === thread.branchId) : undefined;
            const kind: "post" | "comment" | "mention" =
              c.parentId !== null && myCommentIds.has(c.parentId)
                ? "comment"
                : myThreadIds.has(c.threadId)
                  ? "post"
                  : "mention";
            return {
              id: c.id,
              body: c.body,
              score: scoreOf(s, "comment", c.id),
              kind,
              author: authorSummary(s, c.authorProfileId),
              threadId: c.threadId,
              threadTitle: thread?.title ?? "Post",
              branchSlug: branch?.slug ?? "unknown",
              createdAt: iso(c.createdAt),
            };
          });
        return { hasProfile: true, replies };
      },

      async search(args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const q = args.q.toLowerCase();
        const tagQuery = normalizeTag(args.q);
        const tagCounts = new Map<string, number>();
        const visibleThreads = s.threads.filter((t) => !t.removedReason && canViewThread(s, me, t));
        if (tagQuery.length >= 2) {
          for (const t of visibleThreads) {
            for (const tag of extractHashtags(t.title, t.body)) {
              if (tag.includes(tagQuery)) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
            }
          }
        }
        return {
          branches: s.branches
            .filter((b) => b.slug.includes(q) || b.name.toLowerCase().includes(q) || b.description.toLowerCase().includes(q))
            .map((b) => branchSummary(s, me, b)),
          threads: visibleThreads
            .filter(
              (t) =>
                t.title.toLowerCase().includes(q) ||
                t.body.toLowerCase().includes(q) ||
                (tagQuery.length >= 2 && extractHashtags(t.title, t.body).includes(tagQuery)),
            )
            .slice(0, 40)
            .map((t) => threadSummary(s, me, t)),
          people: s.profiles
            .filter((p) => p.handle.includes(q) || p.name.toLowerCase().includes(q))
            .slice(0, 20)
            .map((p) => profileSummary(s, p)),
          hashtags: [...tagCounts.entries()]
            .map(([tag, count]) => ({ tag, count }))
            .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
            .slice(0, 10),
        };
      },

      async saveProfile(args, ctx) {
        const s = await loadSnapshot();
        const handle = args.handle.trim().toLowerCase();
        if (!/^[a-z0-9_]{3,24}$/.test(handle)) {
          throw new HttpError(400, "Usernames use lowercase letters, numbers, and underscores.");
        }
        if (["admin", "banyan", "mod", "moderator", "root", "support"].includes(handle)) {
          throw new HttpError(400, "That handle is reserved. Pick another.");
        }
        const me = meFromSnapshot(s, ctx);
        const clash = s.profiles.find((p) => p.handle === handle);
        if (clash && clash.id !== me?.id) {
          if (args.password && (await verifyPassword(args.password, clash.passwordHash))) {
            await issueSession(clash.id, ctx);
            return { profile: profileSummary(s, clash, true) };
          }
          throw new HttpError(409, `@${handle} is taken. If that's you, enter your password to sign in.`);
        }
        const rawContact = args.contact?.trim();
        if (rawContact !== undefined && rawContact.length > 0) {
          if (!isValidContact(rawContact)) {
            throw new HttpError(400, "Enter a valid email address or phone number.");
          }
          const norm = normalizeContact(rawContact);
          const contactClash = s.profiles.find((p) => p.id !== me?.id && p.contact && normalizeContact(p.contact) === norm);
          if (contactClash) {
            throw new HttpError(409, "That email or phone number is already linked to another account.");
          }
          const keepingOwnOwnerEmail = Boolean(
            me && Boolean(me.isSpaceOwner) && me.contact && normalizeContact(me.contact) === norm,
          );
          if (isReservedOwnerEmail(rawContact) && !keepingOwnOwnerEmail) {
            throw new HttpError(403, "That email is reserved. Use Continue with Google to sign in.");
          }
        }
        const theme = args.theme ?? "canopy";
        const avatarUrl =
          args.avatar === undefined
            ? me?.avatarUrl ?? null
            : args.avatar === null
              ? null
              : `data:${args.avatar.mimeType};base64,${args.avatar.dataBase64}`;
        const bannerUrl =
          args.banner === undefined
            ? me?.bannerUrl ?? null
            : args.banner === null
              ? null
              : `data:${args.banner.mimeType};base64,${args.banner.dataBase64}`;

        if (me) {
          let passwordHash = me.passwordHash;
          if (args.password) {
            if (args.password.length < 8) throw new HttpError(400, "New passwords need at least 8 characters.");
            passwordHash = await hashPassword(args.password);
          }
          const updatedFields = {
            handle,
            name: args.name.trim(),
            bio: args.bio ?? "",
            location: args.location ?? "",
            contact: rawContact !== undefined ? rawContact : me.contact,
            theme,
            accent: PALETTE_ACCENTS[theme] ?? "#1e5c3a",
            pattern: args.pattern ?? me.pattern,
            avatarUrl,
            bannerUrl,
            hideFromSearch: (args.hideFromSearch ?? Boolean(me.hideFromSearch)) ? 1 : 0,
            activityVisibility: (args.activityVisibility ?? me.activityVisibility) as ActivityVisibility,
            dmPolicy: (args.dmPolicy ?? me.dmPolicy) as DmPolicy,
            showOnline: (args.showOnline ?? Boolean(me.showOnline)) ? 1 : 0,
            passwordHash,
          };
          await db.update(schema.profiles).set(updatedFields).where(eq(schema.profiles.id, me.id));
          const fresh = await loadSnapshot();
          const updated = fresh.profiles.find((p) => p.id === me.id)!;
          return { profile: profileSummary(fresh, updated, true) };
        }

        if (!rawContact) {
          throw new HttpError(400, "Enter an email address or phone number.");
        }
        if (!args.password || args.password.length < 8) {
          throw new HttpError(400, "Pick a password of at least 8 characters.");
        }
        const passwordHash = await hashPassword(args.password);
        const grantOwner = shouldGrantSpaceOwner({
          email: rawContact,
          isGoogleVerified: false,
          isFirstUser: s.profiles.length === 0,
        });
        const inserted = await db
          .insert(schema.profiles)
          .values({
            handle,
            name: args.name.trim(),
            bio: args.bio ?? "",
            location: args.location ?? "",
            contact: rawContact,
            theme,
            accent: PALETTE_ACCENTS[theme] ?? "#1e5c3a",
            pattern: args.pattern ?? "roots",
            avatarUrl,
            bannerUrl,
            hideFromSearch: (args.hideFromSearch ?? true) ? 1 : 0,
            activityVisibility: (args.activityVisibility ?? "public") as ActivityVisibility,
            dmPolicy: (args.dmPolicy ?? "everyone") as DmPolicy,
            showOnline: (args.showOnline ?? true) ? 1 : 0,
            isSpaceOwner: grantOwner ? 1 : 0,
            passwordHash,
            createdAt: new Date(),
          })
          .returning();
        const created = inserted[0]!;
        await issueSession(created.id, ctx);
        const fresh = await loadSnapshot();
        return { profile: profileSummary(fresh, created, true) };
      },

      async signIn(args, ctx) {
        const s = await loadSnapshot();
        const raw = args.handle.trim();
        const asHandle = raw.toLowerCase().replace(/^@/, "");
        const asContact = normalizeContact(raw);
        const existing = s.profiles.find(
          (p) => p.handle === asHandle || (p.contact && normalizeContact(p.contact) === asContact),
        );
        if (!existing) {
          throw new HttpError(401, "No account found for that username, email, or phone. Switch to Sign up to create one.");
        }
        if (!existing.passwordHash) {
          throw new HttpError(401, "This account uses Sign in with Google. Click Continue with Google (or set a password in Settings).");
        }
        if (!args.password || !(await verifyPassword(args.password, existing.passwordHash))) {
          throw new HttpError(401, "Incorrect password.");
        }
        await issueSession(existing.id, ctx);
        return { profile: profileSummary(s, existing, true) };
      },

      async signInWithGoogle(args, ctx) {
        let id;
        try {
          id = await verifyGoogleToken(args.idToken);
        } catch (err) {
          throw new HttpError(401, err instanceof Error ? err.message : "Google sign-in failed.");
        }
        const s = await loadSnapshot();
        const normEmail = normalizeContact(id.email);
        let existing = s.profiles.find((p) => p.googleUid && p.googleUid === id.uid);
        if (!existing && id.emailVerified && normEmail) {
          existing = s.profiles.find((p) => p.contact && normalizeContact(p.contact) === normEmail);
        }
        const grantOwner = shouldGrantSpaceOwner({
          email: id.email,
          googleUid: id.uid,
          isGoogleVerified: Boolean(id.emailVerified),
          isFirstUser: !existing && s.profiles.length === 0,
        });
        const shouldImportAvatar = args.importAvatar === true;
        if (existing) {
          const canImportAvatar = shouldImportAvatar && !existing.avatarUrl && Boolean(id.picture);
          const shouldPromoteOwner = grantOwner && !Boolean(existing.isSpaceOwner);
          const needsUpdate = existing.googleUid !== id.uid || canImportAvatar || shouldPromoteOwner;
          if (needsUpdate) {
            await db
              .update(schema.profiles)
              .set({
                googleUid: id.uid,
                avatarUrl: canImportAvatar ? (id.picture ?? null) : existing.avatarUrl,
                isSpaceOwner: Boolean(existing.isSpaceOwner) || shouldPromoteOwner ? 1 : 0,
              })
              .where(eq(schema.profiles.id, existing.id));
          }
          await issueSession(existing.id, ctx);
          const fresh = needsUpdate ? await loadSnapshot() : s;
          const updated = fresh.profiles.find((p) => p.id === existing.id) ?? existing;
          return { profile: profileSummary(fresh, updated, true), isNew: false };
        }

        const existingHandles = new Set(s.profiles.map((p) => p.handle));
        const requestedHandle = args.handle?.trim().toLowerCase().replace(/^@/, "") || "";
        const handle =
          requestedHandle &&
          /^[a-z0-9_]{3,24}$/.test(requestedHandle) &&
          !["admin", "banyan", "mod", "moderator", "root", "support"].includes(requestedHandle) &&
          !existingHandles.has(requestedHandle)
            ? requestedHandle
            : generateAvailableHandle(args.name || id.name || "", id.email, existingHandles);

        const displayName = (args.name || id.name || handle).trim().slice(0, 40) || handle;
        const inserted = await db
          .insert(schema.profiles)
          .values({
            handle,
            name: displayName,
            bio: "",
            location: "",
            contact: id.email,
            theme: "canopy",
            accent: PALETTE_ACCENTS.canopy ?? "#1e5c3a",
            pattern: "roots",
            avatarUrl: shouldImportAvatar ? (id.picture ?? null) : null,
            bannerUrl: null,
            hideFromSearch: 1,
            activityVisibility: "public",
            dmPolicy: "everyone",
            showOnline: 1,
            isSpaceOwner: grantOwner ? 1 : 0,
            passwordHash: "",
            googleUid: id.uid,
            createdAt: new Date(),
          })
          .returning();
        const created = inserted[0]!;
        await issueSession(created.id, ctx);
        const fresh = await loadSnapshot();
        return { profile: profileSummary(fresh, created, true), isNew: true };
      },

      async signOut(_args, ctx) {
        if (ctx.sessionTokenHash) {
          await db.delete(schema.sessions).where(eq(schema.sessions.id, ctx.sessionTokenHash));
        }
        ctx.clearSessionToken?.();
        return { ok: true as const };
      },

      async deleteAccount(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        if (!me.passwordHash) {
          const confirmHandle = (args.password || "").trim().toLowerCase().replace(/^@/, "");
          if (confirmHandle !== me.handle) {
            throw new HttpError(401, `Type @${me.handle} to confirm deleting your account.`);
          }
        } else if (!args.password || !(await verifyPassword(args.password, me.passwordHash))) {
          throw new HttpError(401, "Incorrect password.");
        }
        const id = me.id;
        await db.delete(schema.sessions).where(eq(schema.sessions.profileId, id));
        await db.delete(schema.branchMembers).where(eq(schema.branchMembers.profileId, id));
        await db.delete(schema.branchMods).where(eq(schema.branchMods.profileId, id));
        await db.delete(schema.votes).where(eq(schema.votes.profileId, id));
        await db.delete(schema.saves).where(eq(schema.saves.profileId, id));
        await db.delete(schema.saveFolders).where(eq(schema.saveFolders.profileId, id));
        await db
          .delete(schema.messages)
          .where(or(eq(schema.messages.fromProfileId, id), eq(schema.messages.toProfileId, id)));
        await db
          .delete(schema.blocks)
          .where(or(eq(schema.blocks.blockerProfileId, id), eq(schema.blocks.blockedProfileId, id)));
        await db
          .delete(schema.follows)
          .where(or(eq(schema.follows.followerProfileId, id), eq(schema.follows.followeeProfileId, id)));
        await db.update(schema.branches).set({ ownerProfileId: null }).where(eq(schema.branches.ownerProfileId, id));

        if (args.deletePosts) {
          const myThreads = s.threads.filter((t) => t.authorProfileId === id);
          for (const t of myThreads) {
            await db.delete(schema.comments).where(eq(schema.comments.threadId, t.id));
            await db.delete(schema.saves).where(eq(schema.saves.threadId, t.id));
          }
          await db.delete(schema.threads).where(eq(schema.threads.authorProfileId, id));
          await db.delete(schema.comments).where(eq(schema.comments.authorProfileId, id));
        }
        await db.delete(schema.profiles).where(eq(schema.profiles.id, id));
        ctx.clearSessionToken?.();
        return { ok: true as const };
      },

      async createBranch(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const slug = args.slug.trim().toLowerCase();
        if (!/^[a-z0-9]{2,32}$/.test(slug)) {
          throw new HttpError(400, "Board slug must be 2–32 lowercase letters or numbers.");
        }
        if (slug === "profile") {
          throw new HttpError(400, "That board address is reserved.");
        }
        if (s.branches.some((b) => b.slug === slug)) {
          throw new HttpError(409, `b/${slug} already exists.`);
        }
        const automodRules = (args.automodRules ?? "").slice(0, 4000);
        if (automodRules.trim()) {
          const parsed = parseAutoModRules(automodRules);
          if (parsed.errors.length > 0) {
            throw new HttpError(400, `AutoMod syntax error on line ${parsed.errors[0]!.line}: ${parsed.errors[0]!.message}`);
          }
        }
        const inserted = await db
          .insert(schema.branches)
          .values({
            slug,
            name: args.name.trim(),
            description: args.description ?? "",
            rules: args.rules ?? "",
            automodRules,
            flairs: JSON.stringify(sanitizeBranchFlairs(args.flairs)),
            accent: args.accent ?? "#1e5c3a",
            isStarter: 0,
            ownerProfileId: me.id,
            nsfw: args.nsfw ? 1 : 0,
            createdAt: new Date(),
          })
          .returning();
        const branch = inserted[0]!;
        await db.insert(schema.branchMembers).values({
          branchId: branch.id,
          profileId: me.id,
          createdAt: new Date(),
        });
        await logMod(branch.id, me.id, "created", "branch", branch.id, "Community created");
        const fresh = await loadSnapshot();
        return { branch: branchSummary(fresh, me, branch) };
      },

      async updateBranch(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch) throw new HttpError(404, "That community doesn't exist.");
        if (!isModOf(s, me, branch)) throw new HttpError(403, "Only this community's moderators can edit it.");
        let automodRulesUpdate: { automodRules?: string } = {};
        if (args.automodRules !== undefined) {
          const cleanRules = args.automodRules.slice(0, 4000);
          if (cleanRules.trim()) {
            const parsed = parseAutoModRules(cleanRules);
            if (parsed.errors.length > 0) {
              throw new HttpError(400, `AutoMod syntax error on line ${parsed.errors[0]!.line}: ${parsed.errors[0]!.message}`);
            }
          }
          automodRulesUpdate = { automodRules: cleanRules };
        }
        await db
          .update(schema.branches)
          .set({
            description: args.description,
            rules: args.rules,
            accent: args.accent,
            ...automodRulesUpdate,
            ...(args.flairs !== undefined ? { flairs: JSON.stringify(sanitizeBranchFlairs(args.flairs)) } : {}),
            ...(args.nsfw !== undefined ? { nsfw: args.nsfw ? 1 : 0 } : {}),
          })
          .where(eq(schema.branches.id, branch.id));
        await logMod(
          branch.id,
          me.id,
          "edited",
          "branch",
          branch.id,
          args.flairs !== undefined
            ? "Description, rules, flairs, or AutoMod updated"
            : args.automodRules !== undefined
              ? "Description, rules, or AutoMod updated"
              : "Description or rules updated",
        );
        return { ok: true as const };
      },

      async toggleJoin(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch) throw new HttpError(404, "That community doesn't exist.");
        const existing = s.members.find((m) => m.branchId === branch.id && m.profileId === me.id);
        if (existing) {
          await db
            .delete(schema.branchMembers)
            .where(and(eq(schema.branchMembers.branchId, branch.id), eq(schema.branchMembers.profileId, me.id)));
          return { joined: false };
        }
        await db.insert(schema.branchMembers).values({
          branchId: branch.id,
          profileId: me.id,
          createdAt: new Date(),
        });
        return { joined: true };
      },

      async createThread(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const isProfilePost = args.branchSlug === "@me" || args.branchSlug === "profile";
        const branch = isProfilePost ? null : s.branches.find((b) => b.slug === args.branchSlug) ?? null;
        if (!isProfilePost && !branch) throw new HttpError(400, "Pick a board that exists.");
        if (!isProfilePost && args.title.trim().length < 3) {
          throw new HttpError(400, "Add a title (at least 3 characters).");
        }
        if (isProfilePost && !args.title.trim() && !(args.body ?? "").trim()) {
          throw new HttpError(400, "Write something to post.");
        }
        if (branch) {
          const ban = s.bans.find((b) => b.branchId === branch.id && b.profileId === me.id);
          if (ban) throw new HttpError(403, `You are banned from b/${branch.slug}. Reason: ${ban.reason}`);
        }
        const hourAgo = Date.now() - 3_600_000;
        if (s.threads.filter((t) => t.authorProfileId === me.id && +new Date(t.createdAt) > hourAgo).length >= 5) {
          throw new HttpError(429, "Limit reached: 5 posts per hour.");
        }
        let linkUrl: string | null = null;
        if (args.linkUrl) {
          let parsed: URL;
          try {
            parsed = new URL(args.linkUrl);
          } catch {
            throw new HttpError(400, "That link doesn't look like a valid URL.");
          }
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new HttpError(400, "Links must start with http:// or https://");
          }
          linkUrl = parsed.toString();
        }
        let automodDecision: ReturnType<typeof evaluateAutoMod> | null = null;
        if (branch && branch.automodRules?.trim()) {
          const accountAgeHours = Math.max(0, (Date.now() - +new Date(me.createdAt)) / 3_600_000);
          automodDecision = evaluateAutoMod(branch.automodRules, {
            kind: "thread",
            title: args.title,
            body: args.body ?? "",
            linkUrl,
            aiLabeled: Boolean(args.aiLabeled),
            accountAgeHours,
            isMod: isModOf(s, me, branch),
          });
          if (automodDecision.action === "block") {
            await logMod(branch.id, null, "automod_block", "thread", null, `AutoMod blocked @${me.handle}: ${automodDecision.reason}`);
            throw new HttpError(403, `Blocked by b/${branch.slug} AutoMod: ${automodDecision.reason}`);
          }
        }
        let imageUrl: string | null = null;
        if (args.image) {
          if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(args.image.mimeType)) {
            throw new HttpError(400, "Images must be JPEG, PNG, WebP, or GIF.");
          }
          if (args.image.dataBase64.length > 900_000) {
            throw new HttpError(413, "Image is too large to save. Try a smaller photo.");
          }
          imageUrl = `data:${args.image.mimeType};base64,${args.image.dataBase64}`;
        }
        const safetyDecision = await checkContentSafety({
          kind: "thread",
          title: args.title,
          body: args.body ?? "",
          imageUrl,
          isNsfw: Boolean(args.nsfw || branch?.nsfw),
        });
        if (safetyDecision.action === "block") {
          if (branch) {
            await logMod(branch.id, null, "safety_block", "thread", null, `${safetyDecision.internalReason} (@${me.handle})`);
          }
          throw new HttpError(403, safetyDecision.publicMessage);
        }
        const now = new Date();
        const resolvedFlair = branch ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId) : null;
        const inserted = await db
          .insert(schema.threads)
          .values({
            branchId: branch ? branch.id : null,
            authorProfileId: me.id,
            title: args.title,
            body: args.body ?? "",
            linkUrl,
            imageUrl,
            flair: resolvedFlair ? JSON.stringify(resolvedFlair) : null,
            nsfw: args.nsfw || branch?.nsfw || safetyDecision.autoNsfw ? 1 : 0,
            aiLabeled: args.aiLabeled ? 1 : 0,
            pinned: 0,
            locked: 0,
            createdAt: now,
            lastActivityAt: now,
          })
          .returning();
        const createdId = inserted[0]!.id;
        if (branch && automodDecision?.action === "flag") {
          await db.insert(schema.reports).values({
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "thread",
            targetId: createdId,
            kind: "report",
            reason: `AutoMod: ${automodDecision.reason}`,
            status: "open",
            createdAt: now,
          });
          await logMod(branch.id, null, "automod_flag", "thread", createdId, `AutoMod flagged: ${automodDecision.reason}`);
        }
        if (branch && safetyDecision.action === "flag") {
          await db.insert(schema.reports).values({
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "thread",
            targetId: createdId,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            createdAt: now,
          });
          await logMod(branch.id, null, "safety_flag", "thread", createdId, safetyDecision.internalReason);
        }
        return { id: createdId };
      },

      async editThread(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const t = s.threads.find((x) => x.id === args.threadId);
        if (!t) throw new HttpError(404, "That post doesn't exist.");
        if (t.authorProfileId !== me.id) throw new HttpError(403, "You can only edit your own posts.");
        if (t.removedReason) throw new HttpError(403, "Removed posts cannot be edited.");
        const isProfilePost = t.branchId === null;
        const nextTitle = args.title !== undefined ? args.title.trim() : t.title;
        const nextBody = args.body !== undefined ? args.body : t.body;
        if (!isProfilePost && nextTitle.length < 3) throw new HttpError(400, "Title must be at least 3 characters.");
        if (isProfilePost && !nextTitle && !nextBody.trim()) throw new HttpError(400, "Post cannot be empty.");
        let nextLinkUrl = t.linkUrl;
        if (args.linkUrl !== undefined) {
          if (!args.linkUrl.trim()) {
            nextLinkUrl = null;
          } else {
            let parsed: URL;
            try { parsed = new URL(args.linkUrl); } catch { throw new HttpError(400, "That link doesn't look like a valid URL."); }
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new HttpError(400, "Links must start with http:// or https://");
            nextLinkUrl = parsed.toString();
          }
        }
        const nextAiLabeled = args.aiLabeled !== undefined ? Boolean(args.aiLabeled) : Boolean(t.aiLabeled);
        const branch = t.branchId !== null ? s.branches.find((b) => b.id === t.branchId) ?? null : null;
        const nextFlair =
          args.flairId !== undefined
            ? branch
              ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId)
              : null
            : parseStoredFlair(t.flair);
        if (branch && branch.automodRules?.trim()) {
          const accountAgeHours = Math.max(0, (Date.now() - +new Date(me.createdAt)) / 3_600_000);
          const decision = evaluateAutoMod(branch.automodRules, {
            kind: "thread",
            title: nextTitle,
            body: nextBody,
            linkUrl: nextLinkUrl,
            aiLabeled: nextAiLabeled,
            accountAgeHours,
            isMod: isModOf(s, me, branch),
          });
          if (decision.action === "block") {
            throw new HttpError(403, `Blocked by b/${branch.slug} AutoMod: ${decision.reason}`);
          }
        }
        const safetyDecision = await checkContentSafety({
          kind: "thread",
          title: nextTitle,
          body: nextBody,
          isNsfw: Boolean(t.nsfw || branch?.nsfw),
        });
        if (safetyDecision.action === "block") {
          if (branch) {
            await logMod(branch.id, null, "safety_block", "thread", t.id, `${safetyDecision.internalReason} (edit by @${me.handle})`);
          }
          throw new HttpError(403, safetyDecision.publicMessage);
        }
        const now = new Date();
        await db
          .update(schema.threads)
          .set({
            title: nextTitle,
            body: nextBody,
            linkUrl: nextLinkUrl,
            flair: nextFlair ? JSON.stringify(nextFlair) : null,
            aiLabeled: nextAiLabeled ? 1 : 0,
            ...(safetyDecision.autoNsfw ? { nsfw: 1 } : {}),
            editedAt: now,
          })
          .where(eq(schema.threads.id, t.id));
        if (branch && safetyDecision.action === "flag") {
          await db.insert(schema.reports).values({
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "thread",
            targetId: t.id,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            createdAt: now,
          });
          await logMod(branch.id, null, "safety_flag", "thread", t.id, safetyDecision.internalReason);
        }
        return { ok: true as const };
      },

      async openOrCreateRssThread(args, ctx) {
        const s = await loadSnapshot();
        const branch = s.branches.find((b) => b.slug === args.branchSlug) ?? s.branches[0];
        if (!branch) throw new HttpError(400, "Pick a board that exists.");
        const cleanLink = args.linkUrl?.trim() || null;
        const cleanTitle = args.title.trim().slice(0, 200);
        const existing = s.threads.find(
          (t) =>
            t.branchId === branch.id &&
            !t.removedReason &&
            ((cleanLink && t.linkUrl === cleanLink) || t.title.toLowerCase() === cleanTitle.toLowerCase()),
        );
        if (existing) return { id: existing.id, created: false };
        const me = requireMeFromSnapshot(s, ctx);
        const body = [args.summary?.trim(), args.feedLabel ? `Via ${args.feedLabel}` : ""].filter(Boolean).join("\n\n");
        const now = new Date();
        const inserted = await db
          .insert(schema.threads)
          .values({
            branchId: branch.id,
            authorProfileId: me.id,
            title: cleanTitle,
            body,
            linkUrl: cleanLink,
            imageUrl: args.imageUrl && /^https?:\/\//i.test(args.imageUrl) ? args.imageUrl : null,
            nsfw: branch.nsfw ? 1 : 0,
            aiLabeled: 0,
            pinned: 0,
            locked: 0,
            createdAt: now,
            lastActivityAt: now,
          })
          .returning();
        return { id: inserted[0]!.id, created: true };
      },

      async deleteThread(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const t = s.threads.find((x) => x.id === args.threadId);
        if (!t) throw new HttpError(404, "That post doesn't exist.");
        if (t.authorProfileId !== me.id) throw new HttpError(403, "You can only delete your own posts.");
        const threadComments = s.comments.filter((c) => c.threadId === t.id);
        for (const c of threadComments) {
          await db.delete(schema.votes).where(and(eq(schema.votes.targetType, "comment"), eq(schema.votes.targetId, c.id)));
        }
        await db.delete(schema.votes).where(and(eq(schema.votes.targetType, "thread"), eq(schema.votes.targetId, t.id)));
        await db.delete(schema.comments).where(eq(schema.comments.threadId, t.id));
        await db.delete(schema.saves).where(eq(schema.saves.threadId, t.id));
        await db.delete(schema.threads).where(eq(schema.threads.id, t.id));
        return { ok: true as const };
      },

      async deleteComment(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const c = s.comments.find((x) => x.id === args.commentId);
        if (!c) throw new HttpError(404, "That comment doesn't exist.");
        if (c.authorProfileId !== me.id) throw new HttpError(403, "You can only delete your own comments.");
        const hasReplies = s.comments.some((x) => x.parentId === c.id);
        if (hasReplies) {
          await db.update(schema.comments).set({ body: "[deleted]" }).where(eq(schema.comments.id, c.id));
        } else {
          await db.delete(schema.comments).where(eq(schema.comments.id, c.id));
          await db.delete(schema.votes).where(and(eq(schema.votes.targetType, "comment"), eq(schema.votes.targetId, c.id)));
        }
        return { ok: true as const };
      },

      async createComment(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const thread = s.threads.find((t) => t.id === args.threadId);
        if (!thread || !canViewThread(s, me, thread)) throw new HttpError(404, "That post doesn't exist.");
        if (thread.removedReason) throw new HttpError(403, "This post was removed, so comments are closed.");
        if (thread.locked) {
          throw new HttpError(403, thread.lockedReason ? `Comments are locked: ${thread.lockedReason}` : "Comments are locked on this post.");
        }
        const branch = thread.branchId !== null ? s.branches.find((x) => x.id === thread.branchId) ?? null : null;
        if (branch) {
          const ban = s.bans.find((b) => b.branchId === branch.id && b.profileId === me.id);
          if (ban) {
            throw new HttpError(403, `You are banned from b/${branch.slug}. Reason: ${ban.reason}`);
          }
        }
        const parentId = args.parentId ?? null;
        if (parentId) {
          const parent = s.comments.find((c) => c.id === parentId);
          if (!parent || parent.threadId !== thread.id) throw new HttpError(400, "That comment doesn't exist on this post.");
        }
        const hourAgo = Date.now() - 3_600_000;
        if (s.comments.filter((c) => c.authorProfileId === me.id && +new Date(c.createdAt) > hourAgo).length >= 40) {
          throw new HttpError(429, "Slow down a little: 40 comments an hour is the posted limit here.");
        }
        let automodDecision: ReturnType<typeof evaluateAutoMod> | null = null;
        if (branch && branch.automodRules?.trim()) {
          const accountAgeHours = Math.max(0, (Date.now() - +new Date(me.createdAt)) / 3_600_000);
          automodDecision = evaluateAutoMod(branch.automodRules, {
            kind: "comment",
            body: args.body,
            aiLabeled: Boolean(args.aiLabeled),
            accountAgeHours,
            isMod: isModOf(s, me, branch),
          });
          if (automodDecision.action === "block") {
            await logMod(branch.id, null, "automod_block", "comment", null, `AutoMod blocked @${me.handle}: ${automodDecision.reason}`);
            throw new HttpError(403, `Blocked by b/${branch.slug} AutoMod: ${automodDecision.reason}`);
          }
        }
        const safetyDecision = await checkContentSafety({
          kind: "comment",
          body: args.body,
          isNsfw: Boolean(thread.nsfw || branch?.nsfw),
        });
        if (safetyDecision.action === "block") {
          if (branch) {
            await logMod(branch.id, null, "safety_block", "comment", null, `${safetyDecision.internalReason} (@${me.handle})`);
          }
          throw new HttpError(403, safetyDecision.publicMessage);
        }
        const now = new Date();
        const inserted = await db
          .insert(schema.comments)
          .values({
            threadId: thread.id,
            parentId,
            authorProfileId: me.id,
            body: args.body,
            aiLabeled: args.aiLabeled ? 1 : 0,
            createdAt: now,
          })
          .returning();
        const createdId = inserted[0]!.id;
        await db.update(schema.threads).set({ lastActivityAt: now }).where(eq(schema.threads.id, thread.id));
        if (branch && automodDecision?.action === "flag") {
          await db.insert(schema.reports).values({
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "comment",
            targetId: createdId,
            kind: "report",
            reason: `AutoMod: ${automodDecision.reason}`,
            status: "open",
            createdAt: now,
          });
          await logMod(branch.id, null, "automod_flag", "comment", createdId, `AutoMod flagged: ${automodDecision.reason}`);
        }
        if (branch && safetyDecision.action === "flag") {
          await db.insert(schema.reports).values({
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "comment",
            targetId: createdId,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            createdAt: now,
          });
          await logMod(branch.id, null, "safety_flag", "comment", createdId, safetyDecision.internalReason);
        }
        return { id: createdId };
      },

      async editComment(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const c = s.comments.find((x) => x.id === args.commentId);
        if (!c) throw new HttpError(404, "That comment doesn't exist.");
        if (c.authorProfileId !== me.id) throw new HttpError(403, "You can only edit your own comments.");
        if (c.removedReason || c.body === "[deleted]") throw new HttpError(403, "That comment cannot be edited.");
        const nextBody = args.body.trim();
        if (!nextBody) throw new HttpError(400, "Comment cannot be empty.");
        const nextAiLabeled = args.aiLabeled !== undefined ? Boolean(args.aiLabeled) : Boolean(c.aiLabeled);
        const thread = s.threads.find((t) => t.id === c.threadId);
        const branch = thread?.branchId ? s.branches.find((b) => b.id === thread.branchId) ?? null : null;
        if (branch && branch.automodRules?.trim()) {
          const accountAgeHours = Math.max(0, (Date.now() - +new Date(me.createdAt)) / 3_600_000);
          const decision = evaluateAutoMod(branch.automodRules, {
            kind: "comment",
            body: nextBody,
            aiLabeled: nextAiLabeled,
            accountAgeHours,
            isMod: isModOf(s, me, branch),
          });
          if (decision.action === "block") {
            throw new HttpError(403, `Blocked by b/${branch.slug} AutoMod: ${decision.reason}`);
          }
        }
        const safetyDecision = await checkContentSafety({
          kind: "comment",
          body: nextBody,
          isNsfw: Boolean(thread?.nsfw || branch?.nsfw),
        });
        if (safetyDecision.action === "block") {
          if (branch) {
            await logMod(branch.id, null, "safety_block", "comment", c.id, `${safetyDecision.internalReason} (edit by @${me.handle})`);
          }
          throw new HttpError(403, safetyDecision.publicMessage);
        }
        const now = new Date();
        await db
          .update(schema.comments)
          .set({
            body: nextBody,
            aiLabeled: nextAiLabeled ? 1 : 0,
            editedAt: now,
          })
          .where(eq(schema.comments.id, c.id));
        if (branch && safetyDecision.action === "flag") {
          await db.insert(schema.reports).values({
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "comment",
            targetId: c.id,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            createdAt: now,
          });
          await logMod(branch.id, null, "safety_flag", "comment", c.id, safetyDecision.internalReason);
        }
        return { ok: true as const };
      },

      async vote(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const target =
          args.targetType === "thread"
            ? s.threads.find((t) => t.id === args.targetId)
            : s.comments.find((c) => c.id === args.targetId);
        if (!target) throw new HttpError(404, args.targetType === "thread" ? "That post doesn't exist." : "That comment doesn't exist.");
        if (target.removedReason) throw new HttpError(403, "Removed posts and comments can't be voted on.");
        const existing = s.votes.find(
          (v) => v.profileId === me.id && v.targetType === args.targetType && v.targetId === args.targetId,
        );
        let myVote: number = args.value;
        if (existing && existing.value === args.value) {
          await db.delete(schema.votes).where(eq(schema.votes.id, existing.id));
          myVote = 0;
        } else if (existing) {
          await db.update(schema.votes).set({ value: args.value }).where(eq(schema.votes.id, existing.id));
        } else {
          await db.insert(schema.votes).values({
            profileId: me.id,
            targetType: args.targetType,
            targetId: args.targetId,
            value: args.value,
            createdAt: new Date(),
          });
        }
        const freshVotes = await db
          .select()
          .from(schema.votes)
          .where(and(eq(schema.votes.targetType, args.targetType), eq(schema.votes.targetId, args.targetId)));
        const score = freshVotes.reduce((acc, v) => acc + v.value, 0);
        return { score, myVote };
      },

      async toggleSave(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const existing = s.saves.find((x) => x.profileId === me.id && x.threadId === args.threadId);
        if (existing) {
          await db.delete(schema.saves).where(eq(schema.saves.id, existing.id));
          return { saved: false };
        }
        await db.insert(schema.saves).values({
          profileId: me.id,
          threadId: args.threadId,
          folderId: null,
          createdAt: new Date(),
        });
        return { saved: true };
      },

      async createSaveFolder(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const name = args.name.trim().slice(0, 40);
        if (!name) throw new HttpError(400, "Give the folder a name.");
        if (s.saveFolders.some((f) => f.profileId === me.id && f.name.toLowerCase() === name.toLowerCase())) {
          throw new HttpError(409, `You already have a folder named “${name}”.`);
        }
        const inserted = await db
          .insert(schema.saveFolders)
          .values({ profileId: me.id, name, createdAt: new Date() })
          .returning();
        const folder = inserted[0]!;
        return { folder: { id: folder.id, name: folder.name, count: 0 } };
      },

      async deleteSaveFolder(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        await db
          .delete(schema.saveFolders)
          .where(and(eq(schema.saveFolders.id, args.folderId), eq(schema.saveFolders.profileId, me.id)));
        await db
          .update(schema.saves)
          .set({ folderId: null })
          .where(and(eq(schema.saves.profileId, me.id), eq(schema.saves.folderId, args.folderId)));
        return { ok: true as const };
      },

      async moveSaveToFolder(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        if (args.folderId !== null) {
          const ok = s.saveFolders.some((f) => f.id === args.folderId && f.profileId === me.id);
          if (!ok) throw new HttpError(404, "That folder doesn't exist.");
        }
        const existing = s.saves.find((x) => x.profileId === me.id && x.threadId === args.threadId);
        if (existing) {
          await db.update(schema.saves).set({ folderId: args.folderId }).where(eq(schema.saves.id, existing.id));
        } else {
          await db.insert(schema.saves).values({
            profileId: me.id,
            threadId: args.threadId,
            folderId: args.folderId,
            createdAt: new Date(),
          });
        }
        return { ok: true as const };
      },

      async report(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const branchId = (() => {
          if (args.targetType === "thread") {
            const t = s.threads.find((x) => x.id === args.targetId);
            if (!t) throw new HttpError(404, "That post doesn't exist.");
            return t.branchId ?? 0;
          }
          const c = s.comments.find((x) => x.id === args.targetId);
          if (!c) throw new HttpError(404, "That comment doesn't exist.");
          const t = s.threads.find((x) => x.id === c.threadId);
          if (!t) throw new HttpError(404, "That comment's post doesn't exist.");
          return t.branchId ?? 0;
        })();
        await db.insert(schema.reports).values({
          branchId,
          reporterProfileId: me.id,
          targetType: args.targetType,
          targetId: args.targetId,
          kind: "report",
          reason: args.reason,
          status: "open",
          createdAt: new Date(),
        });
        return { ok: true as const };
      },

      async appeal(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const target =
          args.targetType === "thread"
            ? s.threads.find((t) => t.id === args.targetId)
            : s.comments.find((c) => c.id === args.targetId);
        if (!target || target.authorProfileId !== me.id) throw new HttpError(403, "Only the author can appeal a removal.");
        if (!target.removedReason) throw new HttpError(400, "That isn't removed, so there's nothing to appeal.");
        const branchId =
          args.targetType === "thread"
            ? (target as ThreadRow).branchId ?? 0
            : s.threads.find((x) => x.id === (target as CommentRow).threadId)?.branchId ?? 0;
        await db.insert(schema.reports).values({
          branchId,
          reporterProfileId: me.id,
          targetType: args.targetType,
          targetId: args.targetId,
          kind: "appeal",
          reason: args.reason,
          status: "open",
          createdAt: new Date(),
        });
        return { ok: true as const };
      },

      async moderate(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const reason = args.reason ?? "";
        if (args.action === "remove" && reason.trim().length < 3) {
          throw new HttpError(400, "Add a reason for the removal.");
        }
        let branchId = 0;
        if (args.targetType === "thread") {
          const t = s.threads.find((x) => x.id === args.targetId);
          if (!t) throw new HttpError(404, "That doesn't exist.");
          branchId = t.branchId ?? 0;
          const branch = s.branches.find((b) => b.id === branchId);
          if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this community's moderators can do that.");
          await db
            .update(schema.threads)
            .set(
              args.action === "remove"
                ? { removedReason: reason, removedByProfileId: me.id, removedAt: new Date() }
                : { removedReason: null, removedByProfileId: null, removedAt: null },
            )
            .where(eq(schema.threads.id, t.id));
        } else {
          const c = s.comments.find((x) => x.id === args.targetId);
          if (!c) throw new HttpError(404, "That doesn't exist.");
          const t = s.threads.find((x) => x.id === c.threadId);
          branchId = t?.branchId ?? 0;
          const branch = s.branches.find((b) => b.id === branchId);
          if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this community's moderators can do that.");
          await db
            .update(schema.comments)
            .set(
              args.action === "remove"
                ? { removedReason: reason, removedByProfileId: me.id, removedAt: new Date() }
                : { removedReason: null, removedByProfileId: null, removedAt: null },
            )
            .where(eq(schema.comments.id, c.id));
        }
        await logMod(
          branchId,
          me.id,
          args.action === "remove" ? "removed" : "restored",
          args.targetType,
          args.targetId,
          reason || "Restored after review",
        );
        return { ok: true as const };
      },

      async getModQueue(args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch || !isModOf(s, me, branch)) return { reports: [], isMod: false };
        return {
          isMod: true,
          reports: s.reports
            .filter((r) => r.branchId === branch.id)
            .sort((a, b) => b.id - a.id)
            .slice(0, 100)
            .map((r) => reportSummary(s, r)),
        };
      },

      async getModerationHistory() {
        const s = await loadSnapshot();
        return {
          entries: [...s.modLog]
            .sort((a, b) => b.id - a.id)
            .slice(0, 100)
            .map((l) => {
              const branch = s.branches.find((b) => b.id === l.branchId);
              return {
                ...logSummary(s, l),
                branchSlug: branch?.slug ?? "unknown",
                branchName: branch?.name ?? "Unknown community",
              };
            }),
        };
      },

      async getReports(_args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const modBranches = s.branches.filter((b) => isModOf(s, me, b));
        if (modBranches.length === 0) return { reports: [], isMod: false };
        return {
          isMod: true,
          reports: [...s.reports]
            .sort((a, b) => b.id - a.id)
            .slice(0, 200)
            .filter((r) => modBranches.some((b) => b.id === r.branchId))
            .map((r) => ({
              ...reportSummary(s, r),
              branchSlug: s.branches.find((b) => b.id === r.branchId)?.slug ?? "unknown",
            })),
        };
      },

      async resolveReport(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const report = s.reports.find((r) => r.id === args.reportId);
        if (!report) throw new HttpError(404, "That report doesn't exist.");
        const branch = s.branches.find((b) => b.id === report.branchId);
        if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this community's moderators can do that.");
        await db
          .update(schema.reports)
          .set({ status: args.status, resolutionNote: args.note, resolvedByProfileId: me.id })
          .where(eq(schema.reports.id, report.id));
        await logMod(
          report.branchId,
          me.id,
          report.kind === "appeal" ? `appeal ${args.status}` : `report ${args.status}`,
          report.targetType,
          report.targetId,
          args.note,
        );
        return { ok: true as const };
      },

      async setMod(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch) throw new HttpError(404, "That community doesn't exist.");
        if (!(branch.ownerProfileId === me.id || me.isSpaceOwner)) {
          throw new HttpError(403, "Only the community owner can change moderators.");
        }
        const target = s.profiles.find((p) => p.handle === args.handle.toLowerCase());
        if (!target) throw new HttpError(404, `No one here goes by @${args.handle} yet.`);
        if (args.add) {
          if (!s.mods.some((m) => m.branchId === branch.id && m.profileId === target.id)) {
            await db.insert(schema.branchMods).values({
              branchId: branch.id,
              profileId: target.id,
              createdAt: new Date(),
            });
          }
          await logMod(branch.id, me.id, "moderator added", "profile", target.id, `@${target.handle} is now a moderator`);
        } else {
          await db
            .delete(schema.branchMods)
            .where(and(eq(schema.branchMods.branchId, branch.id), eq(schema.branchMods.profileId, target.id)));
          await logMod(branch.id, me.id, "moderator removed", "profile", target.id, `@${target.handle} is no longer a moderator`);
        }
        return { ok: true as const };
      },

      async setThreadModFlags(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const t = s.threads.find((x) => x.id === args.threadId);
        if (!t) throw new HttpError(404, "That post doesn't exist.");
        const branch = t.branchId !== null ? s.branches.find((b) => b.id === t.branchId) : null;
        const allowed = branch ? isModOf(s, me, branch) : Boolean(me.isSpaceOwner) || t.authorProfileId === me.id;
        if (!allowed) throw new HttpError(403, "Only moderators can change that.");
        const logBranchId = branch?.id ?? 0;

        const updates: Partial<typeof schema.threads.$inferInsert> = {};
        if (args.pinned !== undefined) {
          if (args.pinned && branch) {
            const pinnedCount = s.threads.filter(
              (x) => x.branchId === branch.id && x.pinned && !x.removedReason && x.id !== t.id,
            ).length;
            if (pinnedCount >= 3) throw new HttpError(400, "Limit 3 pinned posts per board. Unpin one first.");
          }
          updates.pinned = args.pinned ? 1 : 0;
          await logMod(logBranchId, me.id, args.pinned ? "pinned" : "unpinned", "thread", t.id, args.pinned ? "Pinned to board" : "Unpinned");
        }
        if (args.locked !== undefined) {
          const lockedReason = args.locked ? args.lockedReason?.trim() || "Locked by a moderator" : null;
          updates.locked = args.locked ? 1 : 0;
          updates.lockedReason = lockedReason;
          await logMod(logBranchId, me.id, args.locked ? "locked" : "unlocked", "thread", t.id, lockedReason || "Comments unlocked");
        }
        if (args.nsfw !== undefined) {
          updates.nsfw = args.nsfw ? 1 : 0;
          await logMod(logBranchId, me.id, args.nsfw ? "marked 18+" : "unmarked 18+", "thread", t.id, args.nsfw ? "Marked 18+ / NSFW" : "Removed 18+ tag");
        }
        if (args.flairId !== undefined) {
          const nextFlair = branch ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId) : null;
          updates.flair = nextFlair ? JSON.stringify(nextFlair) : null;
          await logMod(
            logBranchId,
            me.id,
            nextFlair ? "flair set" : "flair cleared",
            "thread",
            t.id,
            nextFlair ? `Flair set to "${nextFlair.label}"` : "Flair removed",
          );
        }
        if (Object.keys(updates).length > 0) {
          await db.update(schema.threads).set(updates).where(eq(schema.threads.id, t.id));
        }
        return { ok: true as const };
      },

      async banUser(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this board's moderators can ban users.");
        const cleanHandle = args.handle.trim().toLowerCase().replace(/^@/, "");
        const target = s.profiles.find((p) => p.handle === cleanHandle);
        if (!target) throw new HttpError(404, `No user @${cleanHandle} found.`);
        if (target.id === me.id) throw new HttpError(400, "You can't ban yourself.");
        if (isModOf(s, target, branch)) throw new HttpError(400, "Remove them as a moderator before banning.");
        const reason = args.reason.trim();
        if (reason.length < 3) throw new HttpError(400, "Add a reason for the ban.");
        const existing = s.bans.find((b) => b.branchId === branch.id && b.profileId === target.id);
        if (existing) {
          await db
            .update(schema.bans)
            .set({ reason, bannedByProfileId: me.id })
            .where(eq(schema.bans.id, existing.id));
        } else {
          await db.insert(schema.bans).values({
            branchId: branch.id,
            profileId: target.id,
            bannedByProfileId: me.id,
            reason,
            createdAt: new Date(),
          });
        }
        await logMod(branch.id, me.id, "banned", "profile", target.id, `@${target.handle} — ${reason}`);
        return { ok: true as const };
      },

      async unbanUser(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this board's moderators can unban users.");
        const target = s.profiles.find((p) => p.id === args.profileId);
        await db
          .delete(schema.bans)
          .where(and(eq(schema.bans.branchId, branch.id), eq(schema.bans.profileId, args.profileId)));
        await logMod(branch.id, me.id, "unbanned", "profile", args.profileId, target ? `@${target.handle} unbanned` : "User unbanned");
        return { ok: true as const };
      },

      async getModDashboard(_args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const modBranches = s.branches.filter((b) => isModOf(s, me, b));
        const modIds = new Set(modBranches.map((b) => b.id));
        if (modBranches.length === 0) {
          return { isMod: false, boards: [], reports: [], bans: [], pinned: [], modLog: [] };
        }
        return {
          isMod: true,
          boards: modBranches.map((b) => ({ id: b.id, slug: b.slug, name: b.name, accent: b.accent })),
          reports: [...s.reports]
            .filter((r) => modIds.has(r.branchId))
            .sort((a, b) => b.id - a.id)
            .slice(0, 150)
            .map((r) => ({
              ...reportSummary(s, r),
              branchSlug: s.branches.find((b) => b.id === r.branchId)?.slug ?? "unknown",
            })),
          bans: [...s.bans]
            .filter((b) => modIds.has(b.branchId))
            .sort((a, b) => b.id - a.id)
            .map((b) => ({
              id: b.id,
              branchSlug: s.branches.find((x) => x.id === b.branchId)?.slug ?? "unknown",
              profile: authorSummary(s, b.profileId),
              bannedBy: s.profiles.find((p) => p.id === b.bannedByProfileId)?.handle ?? null,
              reason: b.reason,
              createdAt: iso(b.createdAt),
            })),
          pinned: s.threads
            .filter((t) => t.branchId !== null && modIds.has(t.branchId) && t.pinned && !t.removedReason)
            .map((t) => threadSummary(s, me, t)),
          modLog: [...s.modLog]
            .filter((l) => modIds.has(l.branchId) || (Boolean(me?.isSpaceOwner) && l.branchId === 0))
            .sort((a, b) => b.id - a.id)
            .slice(0, 120)
            .map((l) => ({
              ...logSummary(s, l),
              branchSlug: s.branches.find((b) => b.id === l.branchId)?.slug ?? "global",
            })),
        };
      },

      async getChats(_args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        if (!me) return { conversations: [], totalUnread: 0, people: [] };
        const msgs = s.messages.filter((m) => m.fromProfileId === me.id || m.toProfileId === me.id);
        const byPeer = new Map<number, typeof msgs>();
        for (const m of msgs) {
          const peerId = m.fromProfileId === me.id ? m.toProfileId : m.fromProfileId;
          const list = byPeer.get(peerId) ?? [];
          list.push(m);
          byPeer.set(peerId, list);
        }
        const conversations = [...byPeer.entries()]
          .map(([peerId, list]) => {
            list.sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
            const last = list[list.length - 1]!;
            const unreadCount = list.filter((m) => m.toProfileId === me.id && !m.readAt).length;
            const isBlocked = s.blocks.some((b) => b.blockerProfileId === me.id && b.blockedProfileId === peerId);
            return {
              peer: authorSummary(s, peerId),
              lastMessage: {
                id: last.id,
                body: last.body,
                fromMe: last.fromProfileId === me.id,
                createdAt: iso(last.createdAt),
              },
              unreadCount,
              isBlocked,
            };
          })
          .sort((a, b) => +new Date(b.lastMessage.createdAt) - +new Date(a.lastMessage.createdAt));
        const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);
        const people = s.profiles.filter((p) => p.id !== me.id).map((p) => profileSummary(s, p));
        return { conversations, totalUnread, people };
      },

      async getChatMessages(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
        const peer = s.profiles.find((p) => p.handle === clean);
        if (!peer) throw new HttpError(404, `No user @${clean} found.`);
        if (peer.id === me.id) throw new HttpError(400, "You can't start a chat with yourself.");
        const now = new Date();
        await db
          .update(schema.messages)
          .set({ readAt: now })
          .where(and(eq(schema.messages.fromProfileId, peer.id), eq(schema.messages.toProfileId, me.id), isNull(schema.messages.readAt)));
        const list = s.messages
          .filter(
            (m) =>
              (m.fromProfileId === me.id && m.toProfileId === peer.id) ||
              (m.fromProfileId === peer.id && m.toProfileId === me.id),
          )
          .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
        const isBlocked = s.blocks.some((b) => b.blockerProfileId === me.id && b.blockedProfileId === peer.id);
        const blockedByPeer = s.blocks.some((b) => b.blockerProfileId === peer.id && b.blockedProfileId === me.id);
        return {
          peer: profileSummary(s, peer),
          isBlocked,
          blockedByPeer,
          messages: list.map((m) => ({
            id: m.id,
            body: m.body,
            fromMe: m.fromProfileId === me.id,
            readAt: m.toProfileId === me.id && !m.readAt ? now.toISOString() : m.readAt ? iso(m.readAt) : null,
            createdAt: iso(m.createdAt),
          })),
        };
      },

      async sendMessage(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
        const peer = s.profiles.find((p) => p.handle === clean);
        if (!peer) throw new HttpError(404, `No user @${clean} found.`);
        if (peer.id === me.id) throw new HttpError(400, "You can't message yourself.");
        if (s.blocks.some((b) => b.blockerProfileId === me.id && b.blockedProfileId === peer.id)) {
          throw new HttpError(403, `You blocked @${peer.handle}. Unblock them to send a message.`);
        }
        if (s.blocks.some((b) => b.blockerProfileId === peer.id && b.blockedProfileId === me.id)) {
          throw new HttpError(403, `@${peer.handle} isn't accepting messages from you.`);
        }
        const peerPolicy = peer.dmPolicy ?? "everyone";
        if (peerPolicy === "none") {
          throw new HttpError(403, `@${peer.handle} has direct messages turned off.`);
        }
        if (peerPolicy === "followers") {
          const followsPeer = s.follows.some((f) => f.followerProfileId === me.id && f.followeeProfileId === peer.id);
          const peerFollowsMe = s.follows.some((f) => f.followerProfileId === peer.id && f.followeeProfileId === me.id);
          if (!followsPeer && !peerFollowsMe) {
            throw new HttpError(403, `@${peer.handle} only accepts messages from followers.`);
          }
        }
        const minAgo = Date.now() - 60_000;
        const recentSent = s.messages.filter((m) => m.fromProfileId === me.id && +new Date(m.createdAt) > minAgo).length;
        if (recentSent >= 30) throw new HttpError(429, "Slow down — too many messages sent in the last minute.");
        const body = args.body.trim().slice(0, 2000);
        if (!body) throw new HttpError(400, "Write a message first.");
        const inserted = await db
          .insert(schema.messages)
          .values({
            fromProfileId: me.id,
            toProfileId: peer.id,
            body,
            readAt: null,
            createdAt: new Date(),
          })
          .returning();
        return { id: inserted[0]!.id };
      },

      async toggleBlockUser(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
        const peer = s.profiles.find((p) => p.handle === clean);
        if (!peer) throw new HttpError(404, `No user @${clean} found.`);
        if (peer.id === me.id) throw new HttpError(400, "You can't block yourself.");
        const existing = s.blocks.find((b) => b.blockerProfileId === me.id && b.blockedProfileId === peer.id);
        if (existing) {
          await db.delete(schema.blocks).where(eq(schema.blocks.id, existing.id));
          return { blocked: false };
        }
        await db.insert(schema.blocks).values({
          blockerProfileId: me.id,
          blockedProfileId: peer.id,
          createdAt: new Date(),
        });
        return { blocked: true };
      },

      async toggleFollow(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
        const target = s.profiles.find((p) => p.handle === clean);
        if (!target) throw new HttpError(404, `No user @${clean} found.`);
        if (target.id === me.id) throw new HttpError(400, "You can't follow yourself.");
        const existing = s.follows.find((f) => f.followerProfileId === me.id && f.followeeProfileId === target.id);
        if (existing) {
          await db.delete(schema.follows).where(eq(schema.follows.id, existing.id));
          return { following: false };
        }
        await db.insert(schema.follows).values({
          followerProfileId: me.id,
          followeeProfileId: target.id,
          createdAt: new Date(),
        });
        return { following: true };
      },
    },
  };
}

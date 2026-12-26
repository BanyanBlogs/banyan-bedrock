import crypto from "node:crypto";
import { Firestore } from "@google-cloud/firestore";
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
  BranchFlair,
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
const STARTERS_FINGERPRINT = `${STARTERS.length}:${crypto
  .createHash("sha256")
  .update(STARTERS.map((s) => s.slug).join(","))
  .digest("hex")
  .slice(0, 12)}`;

type ProfileDoc = {
  id: number;
  handle: string;
  name: string;
  bio: string;
  location: string;
  contact: string;
  theme: string;
  accent: string;
  pattern: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  hideFromSearch: boolean;
  activityVisibility: ActivityVisibility;
  dmPolicy: DmPolicy;
  showOnline: boolean;
  isSpaceOwner: boolean;
  passwordHash: string;
  googleUid?: string | null;
  createdAt: string;
};

type BranchDoc = {
  id: number;
  slug: string;
  name: string;
  description: string;
  rules: string;
  automodRules?: string;
  flairs?: BranchFlair[];
  accent: string;
  ownerProfileId: number | null;
  isStarter: boolean;
  nsfw: boolean;
  createdAt: string;
};

type ThreadDoc = {
  id: number;
  branchId: number | null;
  authorProfileId: number;
  title: string;
  body: string;
  linkUrl: string | null;
  imageUrl: string | null;
  flair?: BranchFlair | null;
  nsfw: boolean;
  aiLabeled?: boolean;
  pinned: boolean;
  locked: boolean;
  lockedReason: string | null;
  removedReason: string | null;
  removedByProfileId: number | null;
  createdAt: string;
  editedAt?: string | null;
  lastActivityAt: string;
};

type CommentDoc = {
  id: number;
  threadId: number;
  parentId: number | null;
  authorProfileId: number;
  body: string;
  aiLabeled?: boolean;
  removedReason: string | null;
  removedByProfileId: number | null;
  createdAt: string;
  editedAt?: string | null;
};

type VoteDoc = { profileId: number; targetType: "thread" | "comment"; targetId: number; value: number };
type SaveDoc = { profileId: number; threadId: number; folderId: number | null };
type SaveFolderDoc = { id: number; profileId: number; name: string; createdAt: string };
type BanDoc = { id: number; branchId: number; profileId: number; bannedByProfileId: number; reason: string; createdAt: string };
type MessageDoc = { id: number; fromProfileId: number; toProfileId: number; body: string; readAt: string | null; createdAt: string };
type BlockDoc = { blockerProfileId: number; blockedProfileId: number };
type FollowDoc = { followerProfileId: number; followeeProfileId: number; createdAt: string };
type ReportDoc = {
  id: number;
  branchId: number;
  reporterProfileId: number;
  targetType: "thread" | "comment";
  targetId: number;
  kind: "report" | "appeal";
  reason: string;
  status: "open" | "resolved" | "dismissed";
  resolutionNote: string | null;
  resolvedByProfileId: number | null;
  createdAt: string;
};
type ModLogDoc = {
  id: number;
  branchId: number;
  actorProfileId: number | null;
  action: string;
  targetType: string;
  targetId: number | null;
  reason: string;
  createdAt: string;
};
type MemberDoc = { branchId: number; profileId: number };
type ModDoc = { branchId: number; profileId: number };

type Snapshot = {
  profiles: ProfileDoc[];
  branches: BranchDoc[];
  members: MemberDoc[];
  mods: ModDoc[];
  threads: ThreadDoc[];
  comments: CommentDoc[];
  votes: VoteDoc[];
  saves: SaveDoc[];
  saveFolders: SaveFolderDoc[];
  bans: BanDoc[];
  messages: MessageDoc[];
  blocks: BlockDoc[];
  follows: FollowDoc[];
  reports: ReportDoc[];
  modLog: ModLogDoc[];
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

function buildUniqueCommenterCounts(comments: CommentDoc[]): Map<number, number> {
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
  me: ProfileDoc | null,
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

export type FirestoreStoreOptions = {
  projectId?: string;
  databaseId?: string;
  verifyGoogleToken?: VerifyGoogleTokenFn;
  checkContentSafety?: AiModCheckFn;
  snapshotTtlMs?: number;
  branchesTtlMs?: number;
  /** Optional injected Firestore instance for unit tests. */
  firestore?: Firestore;
};

type SnapshotCollectionKey = keyof Snapshot;
const SNAPSHOT_COLLECTION_NAMES: Record<SnapshotCollectionKey, string> = {
  profiles: "profiles",
  branches: "branches",
  members: "branch_members",
  mods: "branch_mods",
  threads: "threads",
  comments: "comments",
  votes: "votes",
  saves: "saves",
  saveFolders: "save_folders",
  bans: "bans",
  messages: "messages",
  blocks: "blocks",
  follows: "follows",
  reports: "reports",
  modLog: "mod_log",
};
const SNAPSHOT_COLLECTION_KEYS = Object.keys(SNAPSHOT_COLLECTION_NAMES) as SnapshotCollectionKey[];

const ID_EPOCH_MS = 1_700_000_000_000;
const INSTANCE_SHARD = crypto.randomInt(0, 100);

export function createFirestoreStore(options: FirestoreStoreOptions = {}): BanyanStore {
  const verifyGoogleToken: VerifyGoogleTokenFn = options.verifyGoogleToken ?? verifyFirebaseIdToken;
  const checkContentSafety: AiModCheckFn = options.checkContentSafety ?? createOpenAiModChecker();
  const projectId = options.projectId || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || undefined;
  const databaseId = options.databaseId || process.env.FIRESTORE_DATABASE_ID || "banyan-db";
  const defaultTtlMs = options.snapshotTtlMs ?? (Number(process.env.FIRESTORE_CACHE_TTL_MS) || 10 * 60_000);
  const branchesTtlMs = options.branchesTtlMs ?? (options.snapshotTtlMs !== undefined ? options.snapshotTtlMs : 6 * 60 * 60_000);
  const rssFeedsTtlMs = options.snapshotTtlMs !== undefined ? options.snapshotTtlMs : 30 * 60_000;
  const apFollowersTtlMs = defaultTtlMs;
  const sessionTtlMs = Math.max(60_000, defaultTtlMs);

  const db =
    options.firestore ??
    new Firestore({
      projectId,
      databaseId,
      preferRest: true,
      ignoreUndefinedProperties: true,
    });

  const col = (name: string) => db.collection(name);

  // Contention-free monotonic safe-integer ID generator (no meta/counters hot-doc transaction)
  let lastIdMs = 0;
  let idSeq = 0;
  async function nextId(): Promise<number> {
    let now = Date.now();
    if (now <= lastIdMs) {
      idSeq++;
      if (idSeq >= 10) {
        now = lastIdMs + 1;
        lastIdMs = now;
        idSeq = 0;
      } else {
        now = lastIdMs;
      }
    } else {
      lastIdMs = now;
      idSeq = 0;
    }
    const delta = Math.max(1, now - ID_EPOCH_MS);
    return delta * 1000 + INSTANCE_SHARD * 10 + idSeq;
  }

  async function getAll<T>(name: string): Promise<T[]> {
    const snap = await col(name).get();
    return snap.docs.map((d) => d.data() as T);
  }

  const collectionCache = new Map<SnapshotCollectionKey, { data: unknown[]; expiresAt: number }>();
  const inFlightCollections = new Map<SnapshotCollectionKey, Promise<unknown[]>>();
  let rssFeedsCache: { data: RssFeedRecord[]; expiresAt: number } | null = null;
  const apKeyCache = new Map<string, ActivityPubActorKey>();
  const apFollowersCache = new Map<string, { data: ActivityPubFollower[]; expiresAt: number }>();
  const sessionCache = new Map<string, { user: SessionUser | null; expiresAt: number }>();

  function getCollectionTtl(key: SnapshotCollectionKey): number {
    return key === "branches" ? branchesTtlMs : defaultTtlMs;
  }

  function setCachedCollection<K extends SnapshotCollectionKey>(key: K, data: Snapshot[K]): void {
    collectionCache.set(key, { data, expiresAt: Date.now() + getCollectionTtl(key) });
  }

  async function loadCollection<K extends SnapshotCollectionKey>(key: K): Promise<Snapshot[K]> {
    const now = Date.now();
    const cached = collectionCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.data as Snapshot[K];
    }
    let promise = inFlightCollections.get(key);
    if (!promise) {
      promise = getAll<unknown>(SNAPSHOT_COLLECTION_NAMES[key])
        .then((rows) => {
          setCachedCollection(key, rows as Snapshot[K]);
          return rows;
        })
        .finally(() => {
          inFlightCollections.delete(key);
        });
      inFlightCollections.set(key, promise);
    }
    return (await promise) as Snapshot[K];
  }

  function invalidateCollections(keys: readonly SnapshotCollectionKey[] | "all", clearSessions = false): void {
    if (keys === "all") {
      collectionCache.clear();
    } else {
      for (const key of keys) {
        collectionCache.delete(key);
      }
    }
    if (clearSessions) sessionCache.clear();
  }

  function upsertCachedBranch(branch: BranchDoc): void {
    const entry = collectionCache.get("branches");
    if (!entry) return;
    const rows = [...(entry.data as BranchDoc[])];
    const idx = rows.findIndex((b) => b.id === branch.id);
    if (idx >= 0) rows[idx] = branch;
    else rows.push(branch);
    setCachedCollection("branches", rows);
  }

  function patchCachedBranch(branchId: number, patch: Partial<BranchDoc>): void {
    const entry = collectionCache.get("branches");
    if (!entry) return;
    const rows = (entry.data as BranchDoc[]).map((b) =>
      b.id === branchId ? { ...b, ...patch } : b,
    );
    setCachedCollection("branches", rows);
  }

  function cloneSnapshot(s: Snapshot): Snapshot {
    return {
      profiles: [...s.profiles],
      branches: [...s.branches],
      members: [...s.members],
      mods: [...s.mods],
      threads: [...s.threads],
      comments: [...s.comments],
      votes: [...s.votes],
      saves: [...s.saves],
      saveFolders: [...s.saveFolders],
      bans: [...s.bans],
      messages: [...s.messages],
      blocks: [...s.blocks],
      follows: [...s.follows],
      reports: [...s.reports],
      modLog: [...s.modLog],
    };
  }

  async function loadSnapshot(): Promise<Snapshot> {
    const entries = await Promise.all(
      SNAPSHOT_COLLECTION_KEYS.map(async (key) => [key, await loadCollection(key)] as const),
    );
    const snap = {} as Record<SnapshotCollectionKey, unknown[]>;
    for (const [key, data] of entries) {
      snap[key] = data;
    }
    return cloneSnapshot(snap as unknown as Snapshot);
  }

  function profileSummary(s: Snapshot, p: ProfileDoc, includePrivate = false): ProfileSummary {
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
      activityVisibility: p.activityVisibility || "public",
      dmPolicy: p.dmPolicy || "everyone",
      showOnline: Boolean(p.showOnline),
      followerCount: s.follows.filter((f) => f.followeeProfileId === p.id).length,
      followingCount: s.follows.filter((f) => f.followerProfileId === p.id).length,
      isSpaceOwner: Boolean(p.isSpaceOwner),
      createdAt: p.createdAt,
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

  function isModOf(s: Snapshot, me: ProfileDoc | null, b: BranchDoc): boolean {
    if (!me) return false;
    return (
      Boolean(me.isSpaceOwner) ||
      b.ownerProfileId === me.id ||
      s.mods.some((m) => m.branchId === b.id && m.profileId === me.id)
    );
  }

  function branchSummary(s: Snapshot, me: ProfileDoc | null, b: BranchDoc): BranchSummary {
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
        .filter((p): p is ProfileDoc => Boolean(p))
        .map((p) => profileSummary(s, p)),
      createdAt: b.createdAt,
    };
  }

  const scoreOf = (s: Snapshot, type: "thread" | "comment", id: number) =>
    s.votes.filter((v) => v.targetType === type && v.targetId === id).reduce((acc, v) => acc + v.value, 0);

  const myVoteOf = (s: Snapshot, me: ProfileDoc | null, type: "thread" | "comment", id: number) =>
    me ? s.votes.find((v) => v.profileId === me.id && v.targetType === type && v.targetId === id)?.value ?? 0 : 0;

  function canViewAuthorActivity(s: Snapshot, me: ProfileDoc | null, authorId: number): boolean {
    if (me?.id === authorId) return true;
    const author = s.profiles.find((p) => p.id === authorId);
    if (!author) return true;
    const vis = author.activityVisibility ?? "public";
    if (vis === "public") return true;
    if (vis === "private") return false;
    return Boolean(me && s.follows.some((f) => f.followerProfileId === me.id && f.followeeProfileId === authorId));
  }

  function canViewThread(s: Snapshot, me: ProfileDoc | null, t: ThreadDoc): boolean {
    if (t.branchId !== null) return true;
    return canViewAuthorActivity(s, me, t.authorProfileId);
  }

  function threadSummary(s: Snapshot, me: ProfileDoc | null, t: ThreadDoc): ThreadSummary {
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
      createdAt: t.createdAt,
      editedAt: t.editedAt ?? null,
      lastActivityAt: t.lastActivityAt,
    };
  }

  function commentSummary(s: Snapshot, me: ProfileDoc | null, c: CommentDoc): CommentSummary {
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
      createdAt: c.createdAt,
      editedAt: c.editedAt ?? null,
    };
  }

  function reportSummary(s: Snapshot, r: ReportDoc): ReportSummary {
    return {
      id: r.id,
      kind: r.kind,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      status: r.status,
      resolutionNote: r.resolutionNote ?? null,
      reporter: authorSummary(s, r.reporterProfileId),
      createdAt: r.createdAt,
    };
  }

  function logSummary(s: Snapshot, l: ModLogDoc): LogSummary {
    return {
      id: l.id,
      action: l.action,
      targetType: l.targetType,
      targetId: l.targetId ?? null,
      reason: l.reason,
      actorHandle: l.actorProfileId ? s.profiles.find((p) => p.id === l.actorProfileId)?.handle ?? null : null,
      createdAt: l.createdAt,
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
    const id = await nextId();
    const doc: ModLogDoc = {
      id,
      branchId,
      actorProfileId,
      action,
      targetType,
      targetId,
      reason,
      createdAt: new Date().toISOString(),
    };
    await col("mod_log").doc(String(id)).set(doc);
  }

  async function issueSession(profileId: number, ctx: SessionContext) {
    const { rawToken, tokenHash } = generateSessionToken();
    const now = Date.now();
    await col("sessions").doc(tokenHash).set({
      id: tokenHash,
      profileId,
      expiresAt: now + SESSION_TTL_MS,
      createdAt: new Date(now).toISOString(),
    });
    ctx.setSessionToken?.(rawToken);
  }

  function meFromSnapshot(s: Snapshot, ctx: SessionContext): ProfileDoc | null {
    if (!ctx.profileId) return null;
    return s.profiles.find((p) => p.id === ctx.profileId) ?? null;
  }

  function requireMeFromSnapshot(s: Snapshot, ctx: SessionContext): ProfileDoc {
    const me = meFromSnapshot(s, ctx);
    if (!me) throw new HttpError(401, "Create a profile first.");
    return me;
  }

  async function ensureStartersInternal(forceCheck = false): Promise<number> {
    const metaRef = col("meta").doc("starters");
    if (!forceCheck) {
      const metaSnap = await metaRef.get();
      if (metaSnap.exists && metaSnap.data()?.fingerprint === STARTERS_FINGERPRINT) {
        return 0;
      }
    }
    const existing = await getAll<BranchDoc>("branches");
    const existingSlugs = new Set(existing.map((b) => b.slug));
    const toCreate: BranchDoc[] = [];
    const now = new Date().toISOString();
    for (let i = 0; i < STARTERS.length; i++) {
      const s = STARTERS[i]!;
      if (!existingSlugs.has(s.slug)) {
        const id = i + 1;
        toCreate.push({
          id,
          slug: s.slug,
          name: s.name,
          description: s.description,
          rules: s.rules,
          accent: s.accent,
          ownerProfileId: null,
          isStarter: true,
          nsfw: false,
          createdAt: now,
        });
      }
    }
    for (let i = 0; i < toCreate.length; i += 400) {
      const batch = db.batch();
      for (const doc of toCreate.slice(i, i + 400)) {
        batch.set(col("branches").doc(String(doc.id)), doc);
      }
      await batch.commit();
    }
    setCachedCollection("branches", [...existing, ...toCreate]);
    await metaRef.set(
      { fingerprint: STARTERS_FINGERPRINT, count: STARTERS.length, updatedAt: now },
      { merge: true },
    );
    return toCreate.length;
  }

  async function ensureDefaultRssFeeds() {
    const RSS_SEED_VERSION = 2;
    const metaRef = col("meta").doc("rss_defaults");
    const metaSnap = await metaRef.get();
    const currentVersion = Number(metaSnap.data()?.version ?? 0);
    if (currentVersion >= RSS_SEED_VERSION) return;

    const existingSnap = await col("rss_feeds").get();
    const existingIds = new Set(existingSnap.docs.map((d) => d.id));
    const now = new Date().toISOString();
    const batch = db.batch();
    for (const feed of DEFAULT_FEEDS) {
      if (existingIds.has(feed.id)) continue;
      batch.set(col("rss_feeds").doc(feed.id), {
        id: feed.id,
        label: feed.label,
        url: feed.url,
        branchSlug: feed.branchSlug,
        createdAt: now,
      });
    }
    batch.set(metaRef, { version: RSS_SEED_VERSION, updatedAt: now }, { merge: true });
    await batch.commit();
  }

  const store: BanyanStore = {
    driverName: `firestore:${databaseId}`,

    async init() {
      await ensureStartersInternal(false);
      await ensureDefaultRssFeeds();
    },

    async close() {
      await db.terminate();
    },

    async resolveSession(rawToken: string): Promise<SessionUser | null> {
      const tokenHash = hashSessionToken(rawToken);
      const cached = sessionCache.get(tokenHash);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.user;
      }
      const snap = await col("sessions").doc(tokenHash).get();
      if (!snap.exists) {
        sessionCache.set(tokenHash, { user: null, expiresAt: Date.now() + 15_000 });
        return null;
      }
      const data = snap.data() as { profileId: number; expiresAt: number };
      if (!data || Number(data.expiresAt) <= Date.now()) {
        sessionCache.set(tokenHash, { user: null, expiresAt: Date.now() + 15_000 });
        return null;
      }
      let prof: ProfileDoc | undefined;
      const cachedProfiles = collectionCache.get("profiles");
      if (cachedProfiles && cachedProfiles.expiresAt > Date.now()) {
        prof = (cachedProfiles.data as ProfileDoc[]).find((p) => p.id === data.profileId);
      }
      if (!prof) {
        const profSnap = await col("profiles").doc(String(data.profileId)).get();
        if (!profSnap.exists) return null;
        prof = profSnap.data() as ProfileDoc;
      }
      const user: SessionUser = {
        id: prof.id,
        handle: prof.handle,
        isSpaceOwner: Boolean(prof.isSpaceOwner),
      };
      sessionCache.set(tokenHash, { user, expiresAt: Math.min(Number(data.expiresAt), Date.now() + sessionTtlMs) });
      return user;
    },

    rssFeeds: {
      async list(): Promise<RssFeedRecord[]> {
        if (rssFeedsCache && rssFeedsCache.expiresAt > Date.now()) {
          return [...rssFeedsCache.data];
        }
        const rows = await getAll<RssFeedRecord>("rss_feeds");
        rssFeedsCache = { data: rows, expiresAt: Date.now() + rssFeedsTtlMs };
        return [...rows];
      },
      async add(feed: RssFeedRecord): Promise<RssFeedRecord> {
        await col("rss_feeds").doc(feed.id).set(feed);
        if (rssFeedsCache) {
          const next = rssFeedsCache.data.filter((f) => f.id !== feed.id);
          next.push(feed);
          rssFeedsCache = { data: next, expiresAt: Date.now() + rssFeedsTtlMs };
        }
        return feed;
      },
      async remove(id: string): Promise<boolean> {
        const ref = col("rss_feeds").doc(id);
        const snap = await ref.get();
        if (!snap.exists) return false;
        await ref.delete();
        if (rssFeedsCache) {
          rssFeedsCache = {
            data: rssFeedsCache.data.filter((f) => f.id !== id),
            expiresAt: rssFeedsCache.expiresAt,
          };
        }
        return true;
      },
    },

    activityPub: {
      async getActorKey(actorKey: string): Promise<ActivityPubActorKey | null> {
        const cached = apKeyCache.get(actorKey);
        if (cached) return cached;
        const docId = crypto.createHash("sha256").update(actorKey).digest("hex");
        const snap = await col("ap_keys").doc(docId).get();
        if (!snap.exists) return null;
        const key = snap.data() as ActivityPubActorKey;
        apKeyCache.set(actorKey, key);
        return key;
      },
      async saveActorKey(key: ActivityPubActorKey): Promise<ActivityPubActorKey> {
        const docId = crypto.createHash("sha256").update(key.actorKey).digest("hex");
        await col("ap_keys").doc(docId).set(key);
        apKeyCache.set(key.actorKey, key);
        return key;
      },
      async listFollowers(boardSlug: string): Promise<ActivityPubFollower[]> {
        const slug = boardSlug.toLowerCase();
        const cached = apFollowersCache.get(slug);
        if (cached && cached.expiresAt > Date.now()) {
          return [...cached.data];
        }
        const snap = await col("ap_followers").where("boardSlug", "==", slug).get();
        const rows = snap.docs.map((d) => d.data() as ActivityPubFollower);
        apFollowersCache.set(slug, { data: rows, expiresAt: Date.now() + apFollowersTtlMs });
        return [...rows];
      },
      async addFollower(follower: ActivityPubFollower): Promise<void> {
        const slug = follower.boardSlug.toLowerCase();
        const docId = crypto.createHash("sha256").update(`${slug}:${follower.actorId}`).digest("hex");
        await col("ap_followers").doc(docId).set({ ...follower, boardSlug: slug });
        apFollowersCache.delete(slug);
      },
      async removeFollower(boardSlug: string, actorId: string): Promise<boolean> {
        const slug = boardSlug.toLowerCase();
        const docId = crypto.createHash("sha256").update(`${slug}:${actorId}`).digest("hex");
        const ref = col("ap_followers").doc(docId);
        const snap = await ref.get();
        if (!snap.exists) return false;
        await ref.delete();
        apFollowersCache.delete(slug);
        return true;
      },
      async countFollowers(boardSlug: string): Promise<number> {
        return (await store.activityPub.listFollowers(boardSlug)).length;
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
            createdAt: t.createdAt,
          }));
        map.set(b.slug, { slug: b.slug, name: b.name, description: b.description, threads: bThreads });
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
        const created = await ensureStartersInternal(true);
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
          .filter((t): t is ThreadDoc => Boolean(t));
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
              createdAt: c.createdAt,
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
            me?.isSpaceOwner && me.contact && normalizeContact(me.contact) === norm,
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
          const updated: ProfileDoc = {
            ...me,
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
            hideFromSearch: args.hideFromSearch ?? me.hideFromSearch,
            activityVisibility: args.activityVisibility ?? me.activityVisibility,
            dmPolicy: args.dmPolicy ?? me.dmPolicy,
            showOnline: args.showOnline ?? me.showOnline,
            passwordHash,
          };
          await col("profiles").doc(String(me.id)).set(updated);
          return { profile: profileSummary(s, updated, true) };
        }

        if (!rawContact) throw new HttpError(400, "Enter an email address or phone number.");
        if (!args.password || args.password.length < 8) throw new HttpError(400, "Pick a password of at least 8 characters.");
        const id = await nextId();
        const created: ProfileDoc = {
          id,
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
          hideFromSearch: args.hideFromSearch ?? true,
          activityVisibility: args.activityVisibility ?? "public",
          dmPolicy: args.dmPolicy ?? "everyone",
          showOnline: args.showOnline ?? true,
          isSpaceOwner: shouldGrantSpaceOwner({
            email: rawContact,
            isGoogleVerified: false,
            isFirstUser: s.profiles.length === 0,
          }),
          passwordHash: await hashPassword(args.password),
          createdAt: new Date().toISOString(),
        };
        await col("profiles").doc(String(id)).set(created);
        await issueSession(id, ctx);
        return { profile: profileSummary(s, created, true) };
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
          const shouldPromoteOwner = grantOwner && !existing.isSpaceOwner;
          const needsUpdate = existing.googleUid !== id.uid || canImportAvatar || shouldPromoteOwner;
          const updated: ProfileDoc = needsUpdate
            ? {
                ...existing,
                googleUid: id.uid,
                avatarUrl: canImportAvatar ? (id.picture ?? null) : existing.avatarUrl,
                isSpaceOwner: existing.isSpaceOwner || shouldPromoteOwner,
              }
            : existing;
          if (needsUpdate) {
            await col("profiles").doc(String(existing.id)).set(updated);
          }
          await issueSession(updated.id, ctx);
          return { profile: profileSummary(s, updated, true), isNew: false };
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
        const profileId = await nextId();
        const created: ProfileDoc = {
          id: profileId,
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
          hideFromSearch: true,
          activityVisibility: "public",
          dmPolicy: "everyone",
          showOnline: true,
          isSpaceOwner: grantOwner,
          passwordHash: "",
          googleUid: id.uid,
          createdAt: new Date().toISOString(),
        };
        await col("profiles").doc(String(profileId)).set(created);
        await issueSession(profileId, ctx);
        s.profiles.push(created);
        return { profile: profileSummary(s, created, true), isNew: true };
      },

      async signOut(_args, ctx) {
        if (ctx.sessionTokenHash) {
          await col("sessions").doc(ctx.sessionTokenHash).delete();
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
        const ops: ((b: FirebaseFirestore.WriteBatch) => void)[] = [];
        const sessSnap = await col("sessions").where("profileId", "==", id).get();
        sessSnap.forEach((d) => ops.push((b) => b.delete(d.ref)));
        for (const m of s.members.filter((x) => x.profileId === id)) ops.push((b) => b.delete(col("branch_members").doc(`${m.branchId}_${m.profileId}`)));
        for (const m of s.mods.filter((x) => x.profileId === id)) ops.push((b) => b.delete(col("branch_mods").doc(`${m.branchId}_${m.profileId}`)));
        for (const v of s.votes.filter((x) => x.profileId === id)) ops.push((b) => b.delete(col("votes").doc(`${v.profileId}_${v.targetType}_${v.targetId}`)));
        for (const sv of s.saves.filter((x) => x.profileId === id)) ops.push((b) => b.delete(col("saves").doc(`${sv.profileId}_${sv.threadId}`)));
        for (const f of s.saveFolders.filter((x) => x.profileId === id)) ops.push((b) => b.delete(col("save_folders").doc(String(f.id))));
        for (const msg of s.messages.filter((x) => x.fromProfileId === id || x.toProfileId === id)) ops.push((b) => b.delete(col("messages").doc(String(msg.id))));
        for (const bl of s.blocks.filter((x) => x.blockerProfileId === id || x.blockedProfileId === id)) ops.push((b) => b.delete(col("blocks").doc(`${bl.blockerProfileId}_${bl.blockedProfileId}`)));
        for (const fl of s.follows.filter((x) => x.followerProfileId === id || x.followeeProfileId === id)) ops.push((b) => b.delete(col("follows").doc(`${fl.followerProfileId}_${fl.followeeProfileId}`)));
        for (const br of s.branches.filter((x) => x.ownerProfileId === id)) ops.push((b) => b.update(col("branches").doc(String(br.id)), { ownerProfileId: null }));
        if (args.deletePosts) {
          const removedIds = new Set(s.threads.filter((t) => t.authorProfileId === id).map((t) => t.id));
          for (const tId of removedIds) ops.push((b) => b.delete(col("threads").doc(String(tId))));
          for (const c of s.comments.filter((x) => x.authorProfileId === id || removedIds.has(x.threadId))) ops.push((b) => b.delete(col("comments").doc(String(c.id))));
          for (const sv of s.saves.filter((x) => removedIds.has(x.threadId))) ops.push((b) => b.delete(col("saves").doc(`${sv.profileId}_${sv.threadId}`)));
        }
        ops.push((b) => b.delete(col("profiles").doc(String(id))));
        for (let i = 0; i < ops.length; i += 450) {
          const batch = db.batch();
          for (const op of ops.slice(i, i + 450)) op(batch);
          await batch.commit();
        }
        ctx.clearSessionToken?.();
        return { ok: true as const };
      },

      async createBranch(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const slug = args.slug.trim().toLowerCase();
        if (!/^[a-z0-9]{2,32}$/.test(slug)) throw new HttpError(400, "Board slug must be 2–32 lowercase letters or numbers.");
        if (slug === "profile") throw new HttpError(400, "That board address is reserved.");
        if (s.branches.some((b) => b.slug === slug)) throw new HttpError(409, `b/${slug} already exists.`);
        const automodRules = (args.automodRules ?? "").slice(0, 4000);
        if (automodRules.trim()) {
          const parsed = parseAutoModRules(automodRules);
          if (parsed.errors.length > 0) {
            throw new HttpError(400, `AutoMod syntax error on line ${parsed.errors[0]!.line}: ${parsed.errors[0]!.message}`);
          }
        }
        const id = await nextId();
        const now = new Date().toISOString();
        const branch: BranchDoc = {
          id,
          slug,
          name: args.name.trim(),
          description: args.description ?? "",
          rules: args.rules ?? "",
          automodRules,
          flairs: sanitizeBranchFlairs(args.flairs),
          accent: args.accent ?? "#1e5c3a",
          ownerProfileId: me.id,
          isStarter: false,
          nsfw: Boolean(args.nsfw),
          createdAt: now,
        };
        await col("branches").doc(String(id)).set(branch);
        await col("branch_members").doc(`${id}_${me.id}`).set({ branchId: id, profileId: me.id });
        await logMod(id, me.id, "created", "branch", id, "Community created");
        upsertCachedBranch(branch);
        s.branches.push(branch);
        s.members.push({ branchId: id, profileId: me.id });
        return { branch: branchSummary(s, me, branch) };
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
        const branchPatch: Partial<BranchDoc> = {
          description: args.description,
          rules: args.rules,
          accent: args.accent,
          ...automodRulesUpdate,
          ...(args.flairs !== undefined ? { flairs: sanitizeBranchFlairs(args.flairs) } : {}),
          ...(args.nsfw !== undefined ? { nsfw: Boolean(args.nsfw) } : {}),
        };
        await col("branches").doc(String(branch.id)).update(branchPatch);
        patchCachedBranch(branch.id, branchPatch);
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
        const ref = col("branch_members").doc(`${branch.id}_${me.id}`);
        if (s.members.some((m) => m.branchId === branch.id && m.profileId === me.id)) {
          await ref.delete();
          return { joined: false };
        }
        await ref.set({ branchId: branch.id, profileId: me.id });
        return { joined: true };
      },

      async createThread(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const isProfilePost = args.branchSlug === "@me" || args.branchSlug === "profile";
        const branch = isProfilePost ? null : s.branches.find((b) => b.slug === args.branchSlug) ?? null;
        if (!isProfilePost && !branch) throw new HttpError(400, "Pick a board that exists.");
        if (!isProfilePost && args.title.trim().length < 3) throw new HttpError(400, "Add a title (at least 3 characters).");
        if (isProfilePost && !args.title.trim() && !(args.body ?? "").trim()) throw new HttpError(400, "Write something to post.");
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
          try { parsed = new URL(args.linkUrl); } catch { throw new HttpError(400, "That link doesn't look like a valid URL."); }
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new HttpError(400, "Links must start with http:// or https://");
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
        const id = await nextId();
        const now = new Date().toISOString();
        const resolvedFlair = branch ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId) : null;
        const thread: ThreadDoc = {
          id,
          branchId: branch ? branch.id : null,
          authorProfileId: me.id,
          title: args.title,
          body: args.body ?? "",
          linkUrl,
          imageUrl,
          flair: resolvedFlair,
          nsfw: Boolean(args.nsfw || branch?.nsfw || safetyDecision.autoNsfw),
          aiLabeled: Boolean(args.aiLabeled),
          pinned: false,
          locked: false,
          lockedReason: null,
          removedReason: null,
          removedByProfileId: null,
          createdAt: now,
          editedAt: null,
          lastActivityAt: now,
        };
        await col("threads").doc(String(id)).set(thread);
        if (branch && automodDecision?.action === "flag") {
          const reportId = await nextId();
          await col("reports").doc(String(reportId)).set({
            id: reportId,
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "thread",
            targetId: id,
            kind: "report",
            reason: `AutoMod: ${automodDecision.reason}`,
            status: "open",
            resolutionNote: null,
            resolvedByProfileId: null,
            createdAt: now,
          } satisfies ReportDoc);
          await logMod(branch.id, null, "automod_flag", "thread", id, `AutoMod flagged: ${automodDecision.reason}`);
        }
        if (branch && safetyDecision.action === "flag") {
          const reportId = await nextId();
          await col("reports").doc(String(reportId)).set({
            id: reportId,
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "thread",
            targetId: id,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            resolutionNote: null,
            resolvedByProfileId: null,
            createdAt: now,
          } satisfies ReportDoc);
          await logMod(branch.id, null, "safety_flag", "thread", id, safetyDecision.internalReason);
        }
        return { id };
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
        const now = new Date().toISOString();
        await col("threads").doc(String(t.id)).update({
          title: nextTitle,
          body: nextBody,
          linkUrl: nextLinkUrl,
          flair: nextFlair,
          aiLabeled: nextAiLabeled,
          ...(safetyDecision.autoNsfw ? { nsfw: true } : {}),
          editedAt: now,
        });
        if (branch && safetyDecision.action === "flag") {
          const reportId = await nextId();
          await col("reports").doc(String(reportId)).set({
            id: reportId,
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "thread",
            targetId: t.id,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            resolutionNote: null,
            resolvedByProfileId: null,
            createdAt: now,
          } satisfies ReportDoc);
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
          (t) => t.branchId === branch.id && !t.removedReason && ((cleanLink && t.linkUrl === cleanLink) || t.title.toLowerCase() === cleanTitle.toLowerCase()),
        );
        if (existing) return { id: existing.id, created: false };
        const me = requireMeFromSnapshot(s, ctx);
        const id = await nextId();
        const now = new Date().toISOString();
        const body = [args.summary?.trim(), args.feedLabel ? `Via ${args.feedLabel}` : ""].filter(Boolean).join("\n\n");
        const thread: ThreadDoc = {
          id,
          branchId: branch.id,
          authorProfileId: me.id,
          title: cleanTitle,
          body,
          linkUrl: cleanLink,
          imageUrl: args.imageUrl && /^https?:\/\//i.test(args.imageUrl) ? args.imageUrl : null,
          nsfw: Boolean(branch.nsfw),
          aiLabeled: false,
          pinned: false,
          locked: false,
          lockedReason: null,
          removedReason: null,
          removedByProfileId: null,
          createdAt: now,
          editedAt: null,
          lastActivityAt: now,
        };
        await col("threads").doc(String(id)).set(thread);
        return { id, created: true };
      },

      async deleteThread(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const t = s.threads.find((x) => x.id === args.threadId);
        if (!t) throw new HttpError(404, "That post doesn't exist.");
        if (t.authorProfileId !== me.id) throw new HttpError(403, "You can only delete your own posts.");
        const batch = db.batch();
        batch.delete(col("threads").doc(String(t.id)));
        const commentIds = new Set(s.comments.filter((c) => c.threadId === t.id).map((c) => c.id));
        for (const cId of commentIds) batch.delete(col("comments").doc(String(cId)));
        for (const sv of s.saves.filter((x) => x.threadId === t.id)) batch.delete(col("saves").doc(`${sv.profileId}_${sv.threadId}`));
        for (const v of s.votes.filter((x) => (x.targetType === "thread" && x.targetId === t.id) || (x.targetType === "comment" && commentIds.has(x.targetId)))) {
          batch.delete(col("votes").doc(`${v.profileId}_${v.targetType}_${v.targetId}`));
        }
        await batch.commit();
        return { ok: true as const };
      },

      async deleteComment(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const c = s.comments.find((x) => x.id === args.commentId);
        if (!c) throw new HttpError(404, "That comment doesn't exist.");
        if (c.authorProfileId !== me.id) throw new HttpError(403, "You can only delete your own comments.");
        if (s.comments.some((x) => x.parentId === c.id)) {
          await col("comments").doc(String(c.id)).update({ body: "[deleted]" });
        } else {
          const batch = db.batch();
          batch.delete(col("comments").doc(String(c.id)));
          for (const v of s.votes.filter((x) => x.targetType === "comment" && x.targetId === c.id)) {
            batch.delete(col("votes").doc(`${v.profileId}_${v.targetType}_${v.targetId}`));
          }
          await batch.commit();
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
        const id = await nextId();
        const now = new Date().toISOString();
        const comment: CommentDoc = {
          id,
          threadId: thread.id,
          parentId,
          authorProfileId: me.id,
          body: args.body,
          aiLabeled: Boolean(args.aiLabeled),
          removedReason: null,
          removedByProfileId: null,
          createdAt: now,
          editedAt: null,
        };
        await col("comments").doc(String(id)).set(comment);
        await col("threads").doc(String(thread.id)).update({ lastActivityAt: now });
        if (branch && automodDecision?.action === "flag") {
          const reportId = await nextId();
          await col("reports").doc(String(reportId)).set({
            id: reportId,
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "comment",
            targetId: id,
            kind: "report",
            reason: `AutoMod: ${automodDecision.reason}`,
            status: "open",
            resolutionNote: null,
            resolvedByProfileId: null,
            createdAt: now,
          } satisfies ReportDoc);
          await logMod(branch.id, null, "automod_flag", "comment", id, `AutoMod flagged: ${automodDecision.reason}`);
        }
        if (branch && safetyDecision.action === "flag") {
          const reportId = await nextId();
          await col("reports").doc(String(reportId)).set({
            id: reportId,
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "comment",
            targetId: id,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            resolutionNote: null,
            resolvedByProfileId: null,
            createdAt: now,
          } satisfies ReportDoc);
          await logMod(branch.id, null, "safety_flag", "comment", id, safetyDecision.internalReason);
        }
        return { id };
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
        const now = new Date().toISOString();
        await col("comments").doc(String(c.id)).update({
          body: nextBody,
          aiLabeled: nextAiLabeled,
          editedAt: now,
        });
        if (branch && safetyDecision.action === "flag") {
          const reportId = await nextId();
          await col("reports").doc(String(reportId)).set({
            id: reportId,
            branchId: branch.id,
            reporterProfileId: me.id,
            targetType: "comment",
            targetId: c.id,
            kind: "report",
            reason: safetyDecision.internalReason,
            status: "open",
            resolutionNote: null,
            resolvedByProfileId: null,
            createdAt: now,
          } satisfies ReportDoc);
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
        const docId = `${me.id}_${args.targetType}_${args.targetId}`;
        const existing = s.votes.find((v) => v.profileId === me.id && v.targetType === args.targetType && v.targetId === args.targetId);
        let myVote: number = args.value;
        if (existing && existing.value === args.value) {
          await col("votes").doc(docId).delete();
          s.votes = s.votes.filter((v) => !(v.profileId === me.id && v.targetType === args.targetType && v.targetId === args.targetId));
          myVote = 0;
        } else if (existing) {
          await col("votes").doc(docId).set({ profileId: me.id, targetType: args.targetType, targetId: args.targetId, value: args.value });
          existing.value = args.value;
        } else {
          const v: VoteDoc = { profileId: me.id, targetType: args.targetType, targetId: args.targetId, value: args.value };
          await col("votes").doc(docId).set(v);
          s.votes.push(v);
        }
        return { score: scoreOf(s, args.targetType, args.targetId), myVote };
      },

      async toggleSave(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const ref = col("saves").doc(`${me.id}_${args.threadId}`);
        if (s.saves.some((x) => x.profileId === me.id && x.threadId === args.threadId)) {
          await ref.delete();
          return { saved: false };
        }
        await ref.set({ profileId: me.id, threadId: args.threadId, folderId: null });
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
        const id = await nextId();
        const folder: SaveFolderDoc = { id, profileId: me.id, name, createdAt: new Date().toISOString() };
        await col("save_folders").doc(String(id)).set(folder);
        return { folder: { id, name, count: 0 } };
      },

      async deleteSaveFolder(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const folder = s.saveFolders.find((f) => f.id === args.folderId && f.profileId === me.id);
        if (!folder) return { ok: true as const };
        const batch = db.batch();
        batch.delete(col("save_folders").doc(String(folder.id)));
        for (const sv of s.saves.filter((x) => x.profileId === me.id && x.folderId === folder.id)) {
          batch.update(col("saves").doc(`${sv.profileId}_${sv.threadId}`), { folderId: null });
        }
        await batch.commit();
        return { ok: true as const };
      },

      async moveSaveToFolder(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        if (args.folderId !== null && !s.saveFolders.some((f) => f.id === args.folderId && f.profileId === me.id)) {
          throw new HttpError(404, "That folder doesn't exist.");
        }
        await col("saves").doc(`${me.id}_${args.threadId}`).set({
          profileId: me.id,
          threadId: args.threadId,
          folderId: args.folderId,
        });
        return { ok: true as const };
      },

      async report(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        let branchId = 0;
        if (args.targetType === "thread") {
          const t = s.threads.find((x) => x.id === args.targetId);
          if (!t) throw new HttpError(404, "That post doesn't exist.");
          branchId = t.branchId ?? 0;
        } else {
          const c = s.comments.find((x) => x.id === args.targetId);
          if (!c) throw new HttpError(404, "That comment doesn't exist.");
          const t = s.threads.find((x) => x.id === c.threadId);
          if (!t) throw new HttpError(404, "That comment's post doesn't exist.");
          branchId = t.branchId ?? 0;
        }
        const id = await nextId();
        const doc: ReportDoc = {
          id,
          branchId,
          reporterProfileId: me.id,
          targetType: args.targetType,
          targetId: args.targetId,
          kind: "report",
          reason: args.reason,
          status: "open",
          resolutionNote: null,
          resolvedByProfileId: null,
          createdAt: new Date().toISOString(),
        };
        await col("reports").doc(String(id)).set(doc);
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
            ? (target as ThreadDoc).branchId ?? 0
            : s.threads.find((x) => x.id === (target as CommentDoc).threadId)?.branchId ?? 0;
        const id = await nextId();
        const doc: ReportDoc = {
          id,
          branchId,
          reporterProfileId: me.id,
          targetType: args.targetType,
          targetId: args.targetId,
          kind: "appeal",
          reason: args.reason,
          status: "open",
          resolutionNote: null,
          resolvedByProfileId: null,
          createdAt: new Date().toISOString(),
        };
        await col("reports").doc(String(id)).set(doc);
        return { ok: true as const };
      },

      async moderate(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const reason = args.reason ?? "";
        if (args.action === "remove" && reason.trim().length < 3) throw new HttpError(400, "Add a reason for the removal.");
        let branchId = 0;
        if (args.targetType === "thread") {
          const t = s.threads.find((x) => x.id === args.targetId);
          if (!t) throw new HttpError(404, "That doesn't exist.");
          branchId = t.branchId ?? 0;
          const branch = s.branches.find((b) => b.id === branchId);
          if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this community's moderators can do that.");
          await col("threads").doc(String(t.id)).update(
            args.action === "remove"
              ? { removedReason: reason, removedByProfileId: me.id }
              : { removedReason: null, removedByProfileId: null },
          );
        } else {
          const c = s.comments.find((x) => x.id === args.targetId);
          if (!c) throw new HttpError(404, "That doesn't exist.");
          branchId = s.threads.find((x) => x.id === c.threadId)?.branchId ?? 0;
          const branch = s.branches.find((b) => b.id === branchId);
          if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this community's moderators can do that.");
          await col("comments").doc(String(c.id)).update(
            args.action === "remove"
              ? { removedReason: reason, removedByProfileId: me.id }
              : { removedReason: null, removedByProfileId: null },
          );
        }
        await logMod(branchId, me.id, args.action === "remove" ? "removed" : "restored", args.targetType, args.targetId, reason || "Restored after review");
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
              return { ...logSummary(s, l), branchSlug: branch?.slug ?? "unknown", branchName: branch?.name ?? "Unknown community" };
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
            .map((r) => ({ ...reportSummary(s, r), branchSlug: s.branches.find((b) => b.id === r.branchId)?.slug ?? "unknown" })),
        };
      },

      async resolveReport(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const report = s.reports.find((r) => r.id === args.reportId);
        if (!report) throw new HttpError(404, "That report doesn't exist.");
        const branch = s.branches.find((b) => b.id === report.branchId);
        if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this community's moderators can do that.");
        await col("reports").doc(String(report.id)).update({
          status: args.status,
          resolutionNote: args.note,
          resolvedByProfileId: me.id,
        });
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
        if (!(branch.ownerProfileId === me.id || me.isSpaceOwner)) throw new HttpError(403, "Only the community owner can change moderators.");
        const target = s.profiles.find((p) => p.handle === args.handle.toLowerCase());
        if (!target) throw new HttpError(404, `No one here goes by @${args.handle} yet.`);
        const ref = col("branch_mods").doc(`${branch.id}_${target.id}`);
        if (args.add) {
          await ref.set({ branchId: branch.id, profileId: target.id });
          await logMod(branch.id, me.id, "moderator added", "profile", target.id, `@${target.handle} is now a moderator`);
        } else {
          await ref.delete();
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
        const updates: Record<string, unknown> = {};
        if (args.pinned !== undefined) {
          if (args.pinned && branch) {
            const pinnedCount = s.threads.filter((x) => x.branchId === branch.id && x.pinned && !x.removedReason && x.id !== t.id).length;
            if (pinnedCount >= 3) throw new HttpError(400, "Limit 3 pinned posts per board. Unpin one first.");
          }
          updates.pinned = Boolean(args.pinned);
          await logMod(logBranchId, me.id, args.pinned ? "pinned" : "unpinned", "thread", t.id, args.pinned ? "Pinned to board" : "Unpinned");
        }
        if (args.locked !== undefined) {
          const lockedReason = args.locked ? args.lockedReason?.trim() || "Locked by a moderator" : null;
          updates.locked = Boolean(args.locked);
          updates.lockedReason = lockedReason;
          await logMod(logBranchId, me.id, args.locked ? "locked" : "unlocked", "thread", t.id, lockedReason || "Comments unlocked");
        }
        if (args.nsfw !== undefined) {
          updates.nsfw = Boolean(args.nsfw);
          await logMod(logBranchId, me.id, args.nsfw ? "marked 18+" : "unmarked 18+", "thread", t.id, args.nsfw ? "Marked 18+ / NSFW" : "Removed 18+ tag");
        }
        if (args.flairId !== undefined) {
          const nextFlair = branch ? resolveFlairById(parseStoredFlairs(branch.flairs), args.flairId) : null;
          updates.flair = nextFlair;
          await logMod(logBranchId, me.id, "flair updated", "thread", t.id, nextFlair ? `Flair set to "${nextFlair.label}"` : "Flair removed");
        }
        if (Object.keys(updates).length > 0) await col("threads").doc(String(t.id)).update(updates);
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
        const id = existing ? existing.id : await nextId();
        const doc: BanDoc = {
          id,
          branchId: branch.id,
          profileId: target.id,
          bannedByProfileId: me.id,
          reason,
          createdAt: existing?.createdAt ?? new Date().toISOString(),
        };
        await col("bans").doc(`${branch.id}_${target.id}`).set(doc);
        await logMod(branch.id, me.id, "banned", "profile", target.id, `@${target.handle} — ${reason}`);
        return { ok: true as const };
      },

      async unbanUser(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const branch = s.branches.find((b) => b.slug === args.slug);
        if (!branch || !isModOf(s, me, branch)) throw new HttpError(403, "Only this board's moderators can unban users.");
        const target = s.profiles.find((p) => p.id === args.profileId);
        await col("bans").doc(`${branch.id}_${args.profileId}`).delete();
        await logMod(branch.id, me.id, "unbanned", "profile", args.profileId, target ? `@${target.handle} unbanned` : "User unbanned");
        return { ok: true as const };
      },

      async getModDashboard(_args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        const modBranches = s.branches.filter((b) => isModOf(s, me, b));
        const modIds = new Set(modBranches.map((b) => b.id));
        if (modBranches.length === 0) return { isMod: false, boards: [], reports: [], bans: [], pinned: [], modLog: [] };
        return {
          isMod: true,
          boards: modBranches.map((b) => ({ id: b.id, slug: b.slug, name: b.name, accent: b.accent })),
          reports: [...s.reports]
            .filter((r) => modIds.has(r.branchId))
            .sort((a, b) => b.id - a.id)
            .slice(0, 150)
            .map((r) => ({ ...reportSummary(s, r), branchSlug: s.branches.find((b) => b.id === r.branchId)?.slug ?? "unknown" })),
          bans: [...s.bans]
            .filter((b) => modIds.has(b.branchId))
            .sort((a, b) => b.id - a.id)
            .map((b) => ({
              id: b.id,
              branchSlug: s.branches.find((x) => x.id === b.branchId)?.slug ?? "unknown",
              profile: authorSummary(s, b.profileId),
              bannedBy: s.profiles.find((p) => p.id === b.bannedByProfileId)?.handle ?? null,
              reason: b.reason,
              createdAt: b.createdAt,
            })),
          pinned: s.threads.filter((t) => t.branchId !== null && modIds.has(t.branchId) && t.pinned && !t.removedReason).map((t) => threadSummary(s, me, t)),
          modLog: [...s.modLog]
            .filter((l) => modIds.has(l.branchId) || (Boolean(me?.isSpaceOwner) && l.branchId === 0))
            .sort((a, b) => b.id - a.id)
            .slice(0, 120)
            .map((l) => ({ ...logSummary(s, l), branchSlug: s.branches.find((b) => b.id === l.branchId)?.slug ?? "global" })),
        };
      },

      async getChats(_args, ctx) {
        const s = await loadSnapshot();
        const me = meFromSnapshot(s, ctx);
        if (!me) return { conversations: [], totalUnread: 0, people: [] };
        const msgs = s.messages.filter((m) => m.fromProfileId === me.id || m.toProfileId === me.id);
        const byPeer = new Map<number, MessageDoc[]>();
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
              lastMessage: { id: last.id, body: last.body, fromMe: last.fromProfileId === me.id, createdAt: last.createdAt },
              unreadCount,
              isBlocked,
            };
          })
          .sort((a, b) => +new Date(b.lastMessage.createdAt) - +new Date(a.lastMessage.createdAt));
        return {
          conversations,
          totalUnread: conversations.reduce((acc, c) => acc + c.unreadCount, 0),
          people: s.profiles.filter((p) => p.id !== me.id).map((p) => profileSummary(s, p)),
        };
      },

      async getChatMessages(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
        const peer = s.profiles.find((p) => p.handle === clean);
        if (!peer) throw new HttpError(404, `No user @${clean} found.`);
        if (peer.id === me.id) throw new HttpError(400, "You can't start a chat with yourself.");
        const now = new Date().toISOString();
        const list = s.messages
          .filter((m) => (m.fromProfileId === me.id && m.toProfileId === peer.id) || (m.fromProfileId === peer.id && m.toProfileId === me.id))
          .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
        const unread = list.filter((m) => m.toProfileId === me.id && !m.readAt);
        if (unread.length > 0) {
          const batch = db.batch();
          for (const m of unread) batch.update(col("messages").doc(String(m.id)), { readAt: now });
          await batch.commit();
          const unreadIds = new Set(unread.map((m) => m.id));
          const msgCache = collectionCache.get("messages");
          if (msgCache) {
            const updated = (msgCache.data as MessageDoc[]).map((m) =>
              unreadIds.has(m.id) ? { ...m, readAt: now } : m,
            );
            setCachedCollection("messages", updated);
          }
        }
        return {
          peer: profileSummary(s, peer),
          isBlocked: s.blocks.some((b) => b.blockerProfileId === me.id && b.blockedProfileId === peer.id),
          blockedByPeer: s.blocks.some((b) => b.blockerProfileId === peer.id && b.blockedProfileId === me.id),
          messages: list.map((m) => ({
            id: m.id,
            body: m.body,
            fromMe: m.fromProfileId === me.id,
            readAt: m.toProfileId === me.id && !m.readAt ? now : m.readAt,
            createdAt: m.createdAt,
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
        if (peerPolicy === "none") throw new HttpError(403, `@${peer.handle} has direct messages turned off.`);
        if (peerPolicy === "followers") {
          const followsPeer = s.follows.some((f) => f.followerProfileId === me.id && f.followeeProfileId === peer.id);
          const peerFollowsMe = s.follows.some((f) => f.followerProfileId === peer.id && f.followeeProfileId === me.id);
          if (!followsPeer && !peerFollowsMe) throw new HttpError(403, `@${peer.handle} only accepts messages from followers.`);
        }
        const minAgo = Date.now() - 60_000;
        if (s.messages.filter((m) => m.fromProfileId === me.id && +new Date(m.createdAt) > minAgo).length >= 30) {
          throw new HttpError(429, "Slow down — too many messages sent in the last minute.");
        }
        const body = args.body.trim().slice(0, 2000);
        if (!body) throw new HttpError(400, "Write a message first.");
        const id = await nextId();
        const msg: MessageDoc = { id, fromProfileId: me.id, toProfileId: peer.id, body, readAt: null, createdAt: new Date().toISOString() };
        await col("messages").doc(String(id)).set(msg);
        return { id };
      },

      async toggleBlockUser(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
        const peer = s.profiles.find((p) => p.handle === clean);
        if (!peer) throw new HttpError(404, `No user @${clean} found.`);
        if (peer.id === me.id) throw new HttpError(400, "You can't block yourself.");
        const ref = col("blocks").doc(`${me.id}_${peer.id}`);
        if (s.blocks.some((b) => b.blockerProfileId === me.id && b.blockedProfileId === peer.id)) {
          await ref.delete();
          return { blocked: false };
        }
        await ref.set({ blockerProfileId: me.id, blockedProfileId: peer.id });
        return { blocked: true };
      },

      async toggleFollow(args, ctx) {
        const s = await loadSnapshot();
        const me = requireMeFromSnapshot(s, ctx);
        const clean = args.handle.trim().toLowerCase().replace(/^@/, "");
        const target = s.profiles.find((p) => p.handle === clean);
        if (!target) throw new HttpError(404, `No user @${clean} found.`);
        if (target.id === me.id) throw new HttpError(400, "You can't follow yourself.");
        const ref = col("follows").doc(`${me.id}_${target.id}`);
        if (s.follows.some((f) => f.followerProfileId === me.id && f.followeeProfileId === target.id)) {
          await ref.delete();
          return { following: false };
        }
        await ref.set({ followerProfileId: me.id, followeeProfileId: target.id, createdAt: new Date().toISOString() });
        return { following: true };
      },
    },
  };

  const ACTION_MUTATED_COLLECTIONS: Record<keyof BanyanStore["actions"], readonly SnapshotCollectionKey[]> = {
    // Pure read-only actions (0 cache invalidations)
    bootstrap: [],
    getFeed: [],
    getBranch: [],
    getThread: [],
    getProfile: [],
    getInbox: [],
    search: [],
    getModQueue: [],
    getModerationHistory: [],
    getReports: [],
    getModDashboard: [],
    getChats: [],
    getChatMessages: [], // marks read in-place when unread > 0

    // Auth & profile mutations
    saveProfile: ["profiles"],
    signIn: [], // writes only to sessions collection
    signInWithGoogle: ["profiles"],
    signOut: [],
    deleteAccount: [
      "profiles", "branches", "members", "mods", "threads", "comments",
      "votes", "saves", "saveFolders", "messages", "blocks", "follows",
    ],

    // Board mutations (createBranch & updateBranch update `branches` write-through in-place!)
    ensureStarterBranches: [], // ensureStartersInternal refreshes `branches` cache directly
    createBranch: ["members", "modLog"],
    updateBranch: ["modLog"],
    toggleJoin: ["members"],

    // Thread & comment mutations (never re-read `branches`)
    createThread: ["threads", "reports", "modLog"],
    editThread: ["threads", "reports", "modLog"],
    openOrCreateRssThread: ["threads"],
    deleteThread: ["threads", "comments", "saves", "votes"],
    createComment: ["comments", "threads", "reports", "modLog"],
    editComment: ["comments", "reports", "modLog"],
    deleteComment: ["comments", "votes"],

    // Interactions & DMs
    vote: ["votes"],
    toggleSave: ["saves"],
    createSaveFolder: ["saveFolders"],
    deleteSaveFolder: ["saveFolders", "saves"],
    moveSaveToFolder: ["saves"],
    sendMessage: ["messages"],
    toggleBlockUser: ["blocks"],
    toggleFollow: ["follows"],

    // Moderation
    report: ["reports"],
    appeal: ["reports"],
    moderate: ["threads", "comments", "modLog"],
    resolveReport: ["reports", "modLog"],
    setMod: ["mods", "modLog"],
    setThreadModFlags: ["threads", "modLog"],
    banUser: ["bans", "modLog"],
    unbanUser: ["bans", "modLog"],
  };
  const CLEAR_SESSION_ACTIONS = new Set<keyof BanyanStore["actions"]>([
    "saveProfile",
    "signInWithGoogle",
    "signOut",
    "deleteAccount",
  ]);

  for (const key of Object.keys(store.actions) as Array<keyof typeof store.actions>) {
    const mutated = ACTION_MUTATED_COLLECTIONS[key];
    const clearSessions = CLEAR_SESSION_ACTIONS.has(key);
    if (mutated.length === 0 && !clearSessions) continue;
    const orig = store.actions[key] as (args: unknown, ctx: SessionContext) => Promise<unknown>;
    (store.actions as Record<string, unknown>)[key] = async (args: unknown, ctx: SessionContext) => {
      try {
        return await orig(args, ctx);
      } finally {
        invalidateCollections(mutated, clearSessions);
      }
    };
  }

  return store;
}

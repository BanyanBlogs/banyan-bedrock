/**
 * Banyan Transparent Ranking Engine
 *
 * Pure, deterministic feed ranking shared identically across:
 *   - Firestore store (`server/store/firestore.ts`)
 *   - SQLite / Drizzle store (`server/store/drizzle-sqlite.ts`)
 *   - Browser local adapter (`src/api/local-adapter.ts`)
 *
 * Design principles:
 *   1. Evergreen gravity decay (no 48-hour cliff; quality knowledge discussions last).
 *   2. Discussion depth weighting (log-dampened unique commenters + replies).
 *   3. New-author / cold-start lift (newer voices get discovered instead of buried at 1 pt).
 *   4. Author & board diversity decay (no single author or noisy board can flood the feed).
 *   5. Opt-in transparent "For You" ranking with human-readable reasons on every post.
 */

export type FeedSort = "hot" | "new" | "top" | "active";

export type RankableThread = {
  id: number;
  score: number;
  commentCount: number;
  createdAt: string;
  lastActivityAt: string;
  isProfilePost: boolean;
  branchSlug: string;
  hashtags: string[];
  removedReason: string | null;
  author: {
    id: number;
    handle: string;
    threadCount: number;
  };
};

export type RankOptions = {
  nowMs?: number;
  /** Diversify across boards (enable on multi-board feeds; disable inside a single board). */
  diversifyBoards?: boolean;
  /** Diversify across authors so one power-poster cannot flood consecutive slots. */
  diversifyAuthors?: boolean;
  /** Optional map of threadId -> distinct non-removed commenter count. */
  uniqueCommenterCounts?: ReadonlyMap<number, number>;
};

export type ForYouContext = {
  viewerId?: number | null;
  joinedBranchSlugs?: ReadonlySet<string>;
  followingAuthorIds?: ReadonlySet<number>;
  /** Ordered most-recently-visited first (normalized lowercase slugs). */
  recentBranchSlugs?: readonly string[];
  /** Normalized lowercase hashtags from recent visits/searches. */
  recentTags?: readonly string[];
  /** Board slugs where viewer upvoted, commented, or saved threads. */
  affinityBranchSlugs?: ReadonlySet<string>;
  /** Hashtags from threads the viewer upvoted, commented on, or saved. */
  affinityTags?: ReadonlySet<string>;
};

export type RankedWithReasons<T> = T & {
  rankReason?: string;
  rankSignals?: string[];
};

const AUTHOR_DECAY = 0.55;
const AUTHOR_FLOOR = 0.25;
const BOARD_DECAY = 0.72;
const BOARD_FLOOR = 0.35;
const MAX_DIVERSITY_WINDOW = 200;

function parseTimeMs(iso: string, fallback: number): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : fallback;
}

/**
 * Exponential decay curve with a positive floor:
 *   multiplier(0) = 1.0
 *   multiplier(n) = (1 - floor) * decay^n + floor
 */
export function diversityMultiplier(priorCount: number, decay: number, floor: number): number {
  if (priorCount <= 0) return 1;
  return (1 - floor) * Math.pow(decay, priorCount) + floor;
}

export type BaseHotResult = {
  score: number;
  isNewAuthorBoosted: boolean;
  isFreshBoosted: boolean;
  hasActiveDiscussion: boolean;
};

/**
 * Compute base Hot score for a single thread before diversity re-ranking.
 */
export function computeBaseHotScore(
  thread: RankableThread,
  nowMs: number,
  uniqueCommenterCounts?: ReadonlyMap<number, number>,
): BaseHotResult {
  const createdMs = parseTimeMs(thread.createdAt, nowMs);
  const ageHours = Math.max(0, (nowMs - createdMs) / 3_600_000);
  const uniqueCommenters = uniqueCommenterCounts?.get(thread.id);
  const discussionParticipants = uniqueCommenters ?? thread.commentCount;
  const hasActiveDiscussion = discussionParticipants >= 3 || thread.commentCount >= 5;

  if (thread.score < 0) {
    // Heavily downvoted posts sink cleanly without cold-start amplification.
    const negativeBase = (thread.score - 1) / Math.pow(ageHours + 2, 1.45);
    return {
      score: thread.removedReason ? negativeBase * 2 : negativeBase,
      isNewAuthorBoosted: false,
      isFreshBoosted: false,
      hasActiveDiscussion,
    };
  }

  const discussionBonus =
    uniqueCommenters !== undefined
      ? Math.log1p(uniqueCommenters) * 1.6 + Math.log1p(thread.commentCount) * 0.45
      : Math.log1p(thread.commentCount) * 1.4;

  let base = (thread.score + 1 + discussionBonus) / Math.pow(ageHours + 2, 1.45);

  let isNewAuthorBoosted = false;
  let isFreshBoosted = false;

  if (thread.removedReason) {
    base *= 0.05;
  } else if (ageHours <= 36 && thread.author.threadCount <= 3) {
    // New-author / cold-start boost: helps newer voices get discovered.
    base *= 1.35;
    isNewAuthorBoosted = true;
  } else if (ageHours <= 12 && thread.score <= 2) {
    // Gentle fresh-post visibility window before votes accumulate.
    base *= 1.18;
    isFreshBoosted = true;
  }

  return {
    score: base,
    isNewAuthorBoosted,
    isFreshBoosted,
    hasActiveDiscussion,
  };
}

/**
 * Greedy slot-by-slot diversity re-ranker over the top candidate window.
 * Keeps interleaving smooth so no single author or board dominates consecutive slots.
 */
export function applyDiversityRerank<T extends RankableThread>(
  scored: { item: T; baseScore: number }[],
  opts: { diversifyAuthors: boolean; diversifyBoards: boolean },
): T[] {
  if (scored.length <= 1 || (!opts.diversifyAuthors && !opts.diversifyBoards)) {
    return scored.map((entry) => entry.item);
  }

  const head = scored.slice(0, MAX_DIVERSITY_WINDOW);
  const tail = scored.slice(MAX_DIVERSITY_WINDOW).map((entry) => entry.item);

  const remaining = head.map((entry) => ({ ...entry }));
  const authorCounts = new Map<number, number>();
  const boardCounts = new Map<string, number>();
  const out: T[] = [];

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i]!;
      let adjusted = candidate.baseScore;
      if (adjusted > 0) {
        if (opts.diversifyAuthors) {
          const seenAuthor = authorCounts.get(candidate.item.author.id) ?? 0;
          adjusted *= diversityMultiplier(seenAuthor, AUTHOR_DECAY, AUTHOR_FLOOR);
        }
        if (opts.diversifyBoards && !candidate.item.isProfilePost && candidate.item.branchSlug) {
          const seenBoard = boardCounts.get(candidate.item.branchSlug) ?? 0;
          adjusted *= diversityMultiplier(seenBoard, BOARD_DECAY, BOARD_FLOOR);
        }
      }
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    const picked = remaining.splice(bestIdx, 1)[0]!;
    out.push(picked.item);
    authorCounts.set(picked.item.author.id, (authorCounts.get(picked.item.author.id) ?? 0) + 1);
    if (!picked.item.isProfilePost && picked.item.branchSlug) {
      boardCounts.set(picked.item.branchSlug, (boardCounts.get(picked.item.branchSlug) ?? 0) + 1);
    }
  }

  return tail.length > 0 ? [...out, ...tail] : out;
}

/**
 * Standard feed sorting (`hot`, `new`, `top`, `active`).
 * `hot` applies gravity decay, discussion depth, new-author cold-start lift,
 * and author/board diversity decay.
 */
export function sortThreadsWithRanking<T extends RankableThread>(
  list: T[],
  sort: FeedSort | string = "hot",
  options: RankOptions = {},
): T[] {
  const copy = [...list];
  const nowMs = options.nowMs ?? Date.now();

  if (sort === "hot") {
    const scored = copy.map((item) => ({
      item,
      baseScore: computeBaseHotScore(item, nowMs, options.uniqueCommenterCounts).score,
    }));
    scored.sort(
      (a, b) =>
        b.baseScore - a.baseScore ||
        parseTimeMs(b.item.createdAt, 0) - parseTimeMs(a.item.createdAt, 0),
    );
    return applyDiversityRerank(scored, {
      diversifyAuthors: options.diversifyAuthors ?? true,
      diversifyBoards: options.diversifyBoards ?? true,
    });
  }

  if (sort === "top") {
    copy.sort(
      (a, b) =>
        b.score - a.score ||
        parseTimeMs(b.createdAt, 0) - parseTimeMs(a.createdAt, 0),
    );
    return copy;
  }

  if (sort === "active") {
    copy.sort((a, b) => parseTimeMs(b.lastActivityAt, 0) - parseTimeMs(a.lastActivityAt, 0));
    return copy;
  }

  copy.sort((a, b) => parseTimeMs(b.createdAt, 0) - parseTimeMs(a.createdAt, 0));
  return copy;
}

/**
 * Opt-in transparent "For You" ranking.
 * Combines base quality + freshness with explicit, user-inspectable affinity signals
 * (followed authors, joined boards, recently visited boards, past upvotes/saves/tags,
 * discussion depth, and new-voice discovery) + author/board diversity decay.
 */
export function rankForYouThreads<T extends RankableThread>(
  list: T[],
  context: ForYouContext = {},
  options: RankOptions = {},
): RankedWithReasons<T>[] {
  const nowMs = options.nowMs ?? Date.now();
  const joined = context.joinedBranchSlugs ?? new Set<string>();
  const following = context.followingAuthorIds ?? new Set<number>();
  const affinityBoards = context.affinityBranchSlugs ?? new Set<string>();
  const affinityTags = context.affinityTags ?? new Set<string>();

  const recentBoardIndex = new Map<string, number>();
  (context.recentBranchSlugs ?? []).forEach((slug, idx) => {
    const clean = slug.trim().toLowerCase();
    if (clean && !recentBoardIndex.has(clean)) recentBoardIndex.set(clean, idx);
  });

  const recentTagSet = new Set(
    (context.recentTags ?? [])
      .map((t) => t.trim().replace(/^#/, "").toLowerCase())
      .filter(Boolean),
  );

  const scored = list.map((item) => {
    const base = computeBaseHotScore(item, nowMs, options.uniqueCommenterCounts);
    const signals: string[] = [];
    let multiplier = 1;

    const slug = item.branchSlug.toLowerCase();
    const isOwnPost = context.viewerId != null && item.author.id === context.viewerId;

    if (!isOwnPost && following.has(item.author.id)) {
      multiplier *= 1.85;
      signals.push(`Posted by @${item.author.handle} (following)`);
    }

    const isJoinedBoard = !item.isProfilePost && joined.has(slug);
    if (isJoinedBoard) {
      multiplier *= 1.55;
      signals.push(`From b/${item.branchSlug} (joined)`);
    }

    const recIdx = !item.isProfilePost ? recentBoardIndex.get(slug) : undefined;
    if (recIdx !== undefined) {
      // Gentle recency curve: most-recently visited board gets +38%, tapering down.
      multiplier *= Math.max(1.15, 1.38 - Math.min(recIdx, 6) * 0.035);
      if (!isJoinedBoard) {
        signals.push(`You recently visited b/${item.branchSlug}`);
      } else {
        signals.push("Recently visited");
      }
    } else if (!item.isProfilePost && !isJoinedBoard && affinityBoards.has(slug)) {
      multiplier *= 1.28;
      signals.push(`Similar to posts you engage with in b/${item.branchSlug}`);
    }

    const matchedTag = item.hashtags.find((tag) => {
      const norm = tag.toLowerCase();
      return recentTagSet.has(norm) || affinityTags.has(norm);
    });
    if (matchedTag) {
      multiplier *= 1.25;
      signals.push(`Matches #${matchedTag}`);
    }

    if (base.hasActiveDiscussion) {
      multiplier *= 1.15;
      signals.push("Active discussion");
    }

    if (base.isNewAuthorBoosted) {
      signals.push("New voice on Banyan");
    }

    if (signals.length === 0) {
      signals.push("Trending across Banyan");
    }

    const finalBaseScore = base.score > 0 ? base.score * multiplier : base.score;
    const primarySignals = signals.slice(0, 2);

    const enriched: RankedWithReasons<T> = {
      ...item,
      rankReason: primarySignals.join(" · "),
      rankSignals: signals,
    };

    return { item: enriched, baseScore: finalBaseScore };
  });

  scored.sort(
    (a, b) =>
      b.baseScore - a.baseScore ||
      parseTimeMs(b.item.createdAt, 0) - parseTimeMs(a.item.createdAt, 0),
  );

  return applyDiversityRerank(scored, {
    diversifyAuthors: options.diversifyAuthors ?? true,
    diversifyBoards: options.diversifyBoards ?? true,
  });
}

/**
 * Helper to sanitize client-supplied interest lists (recent board slugs or tags).
 */
export function sanitizeSignalList(values: readonly string[] | undefined, maxItems = 12): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim().replace(/^#/, "").toLowerCase().slice(0, 48);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

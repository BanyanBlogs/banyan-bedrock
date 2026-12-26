import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computeBaseHotScore,
  diversityMultiplier,
  rankForYouThreads,
  sortThreadsWithRanking,
  type RankableThread,
} from "../src/lib/ranking.js";
import { createDrizzleSqliteStore } from "../server/store/drizzle-sqlite.js";

const NOW = Date.parse("2026-12-25T12:00:00.000Z");

function hoursAgo(h: number): string {
  return new Date(NOW - h * 3_600_000).toISOString();
}

function makeThread(overrides: Partial<RankableThread> & { id: number }): RankableThread {
  return {
    id: overrides.id,
    score: overrides.score ?? 10,
    commentCount: overrides.commentCount ?? 0,
    createdAt: overrides.createdAt ?? hoursAgo(2),
    lastActivityAt: overrides.lastActivityAt ?? overrides.createdAt ?? hoursAgo(2),
    isProfilePost: overrides.isProfilePost ?? false,
    branchSlug: overrides.branchSlug ?? "technology",
    hashtags: overrides.hashtags ?? [],
    removedReason: overrides.removedReason ?? null,
    author: overrides.author ?? { id: 100 + overrides.id, handle: `user${overrides.id}`, threadCount: 10 },
  };
}

describe("Banyan transparent ranking engine", () => {
  it("applies exponential diversity multiplier with a positive floor", () => {
    assert.equal(diversityMultiplier(0, 0.55, 0.25), 1);
    const firstRepeat = diversityMultiplier(1, 0.55, 0.25);
    const secondRepeat = diversityMultiplier(2, 0.55, 0.25);
    assert.ok(firstRepeat < 1 && firstRepeat > secondRepeat);
    assert.ok(diversityMultiplier(20, 0.55, 0.25) >= 0.25);
  });

  it("interleaves authors via author diversity decay so one poster cannot flood Hot", () => {
    const prolific = { id: 1, handle: "powerposter", threadCount: 20 };
    const other = { id: 2, handle: "alice", threadCount: 10 };

    const threads = [
      makeThread({ id: 1, author: prolific, branchSlug: "technology", score: 22 }),
      makeThread({ id: 2, author: prolific, branchSlug: "science", score: 21 }),
      makeThread({ id: 3, author: prolific, branchSlug: "books", score: 20 }),
      makeThread({ id: 4, author: other, branchSlug: "cooking", score: 17 }),
    ];

    const ranked = sortThreadsWithRanking(threads, "hot", { nowMs: NOW });
    assert.equal(ranked[0]?.id, 1);
    // Second slot goes to @alice instead of @powerposter's 2nd post
    assert.equal(ranked[1]?.id, 4);
  });

  it("applies board diversity decay on multi-board feeds, but not inside a single board", () => {
    const threads = [
      makeThread({ id: 1, branchSlug: "news", score: 25 }),
      makeThread({ id: 2, branchSlug: "news", score: 24 }),
      makeThread({ id: 3, branchSlug: "science", score: 21 }),
    ];

    const multiBoard = sortThreadsWithRanking(threads, "hot", {
      nowMs: NOW,
      diversifyBoards: true,
    });
    assert.equal(multiBoard[0]?.id, 1);
    assert.equal(multiBoard[1]?.id, 3, "second slot should diversify to b/science");

    const singleBoard = sortThreadsWithRanking(threads, "hot", {
      nowMs: NOW,
      diversifyBoards: false,
    });
    assert.equal(singleBoard[0]?.id, 1);
    assert.equal(singleBoard[1]?.id, 2, "single board view should keep pure score order");
  });

  it("lifts newer voices via cold-start boost while keeping downvoted posts down", () => {
    const newcomer = makeThread({
      id: 10,
      score: 4,
      createdAt: hoursAgo(3),
      author: { id: 50, handle: "newvoice", threadCount: 1 },
    });
    const veteran = makeThread({
      id: 11,
      score: 4,
      createdAt: hoursAgo(3),
      author: { id: 51, handle: "veteran", threadCount: 40 },
    });
    const downvoted = makeThread({
      id: 12,
      score: -4,
      createdAt: hoursAgo(1),
      author: { id: 52, handle: "troll", threadCount: 1 },
    });

    const newScore = computeBaseHotScore(newcomer, NOW);
    const vetScore = computeBaseHotScore(veteran, NOW);
    const downScore = computeBaseHotScore(downvoted, NOW);

    assert.equal(newScore.isNewAuthorBoosted, true);
    assert.equal(vetScore.isNewAuthorBoosted, false);
    assert.equal(downScore.isNewAuthorBoosted, false);
    assert.ok(newScore.score > vetScore.score);
    assert.ok(downScore.score < 0);

    const ranked = sortThreadsWithRanking([downvoted, veteran, newcomer], "hot", { nowMs: NOW });
    assert.deepEqual(
      ranked.map((t) => t.id),
      [10, 11, 12],
    );
  });

  it("rewards distinct discussion participants over isolated comments", () => {
    const wide = makeThread({ id: 20, score: 5, commentCount: 4, createdAt: hoursAgo(4) });
    const narrow = makeThread({ id: 21, score: 5, commentCount: 4, createdAt: hoursAgo(4) });
    const quiet = makeThread({ id: 22, score: 5, commentCount: 0, createdAt: hoursAgo(4) });

    const uniqueCounts = new Map<number, number>([
      [20, 4],
      [21, 1],
      [22, 0],
    ]);

    const ranked = sortThreadsWithRanking([quiet, narrow, wide], "hot", {
      nowMs: NOW,
      uniqueCommenterCounts: uniqueCounts,
    });
    assert.deepEqual(
      ranked.map((t) => t.id),
      [20, 21, 22],
    );
  });

  it("ranks For You transparently with human-readable reasons for follows, joined boards, recent visits, and tags", () => {
    const followedPost = makeThread({
      id: 1,
      branchSlug: "books",
      score: 8,
      author: { id: 500, handle: "maya", threadCount: 12 },
    });
    const joinedPost = makeThread({
      id: 2,
      branchSlug: "technology",
      score: 9,
      hashtags: ["rust"],
    });
    const visitedPost = makeThread({
      id: 3,
      branchSlug: "cooking",
      score: 8,
    });
    const genericPost = makeThread({
      id: 4,
      branchSlug: "movies",
      score: 10,
    });

    const ranked = rankForYouThreads(
      [genericPost, visitedPost, joinedPost, followedPost],
      {
        viewerId: 999,
        followingAuthorIds: new Set([500]),
        joinedBranchSlugs: new Set(["technology"]),
        recentBranchSlugs: ["cooking"],
        recentTags: ["rust"],
      },
      { nowMs: NOW },
    );

    const byId = new Map(ranked.map((t) => [t.id, t]));
    assert.match(byId.get(1)?.rankReason ?? "", /@maya \(following\)/);
    assert.match(byId.get(2)?.rankReason ?? "", /b\/technology \(joined\)/);
    assert.ok(byId.get(2)?.rankSignals?.some((s) => s.includes("#rust")));
    assert.match(byId.get(3)?.rankReason ?? "", /recently visited b\/cooking/i);
    assert.equal(byId.get(4)?.rankReason, "Trending across Banyan");

    // Joined + matching tag or followed post should rank ahead of generic post with slightly higher raw score
    assert.notEqual(ranked[0]?.id, 4);
  });

  it("serves For You feed with transparent reasons through Drizzle SQLite store", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "banyan-ranking-"));
    const dbFile = path.join(tmpDir, "test.db");
    const store = createDrizzleSqliteStore({ url: `file:${dbFile}` });
    await store.init();
    try {
      await store.actions.ensureStarterBranches({}, { profileId: null, sessionTokenHash: null });

      let aliceSession: string | null = null;
      const aliceRes = await store.actions.saveProfile(
        { handle: "alice_rank", name: "Alice", contact: "alice@example.com", password: "password1234" },
        {
          profileId: null,
          sessionTokenHash: null,
          setSessionToken: (t) => { aliceSession = t; },
        },
      );
      const aliceCtx = { profileId: aliceRes.profile.id, sessionTokenHash: aliceSession };

      let bobSession: string | null = null;
      const bobRes = await store.actions.saveProfile(
        { handle: "bob_rank", name: "Bob", contact: "bob@example.com", password: "password1234" },
        {
          profileId: null,
          sessionTokenHash: null,
          setSessionToken: (t) => { bobSession = t; },
        },
      );
      const bobCtx = { profileId: bobRes.profile.id, sessionTokenHash: bobSession };

      await store.actions.createThread(
        { branchSlug: "technology", title: "Open web discussion #openweb", body: "RSS and JSON feeds forever" },
        aliceCtx,
      );
      await store.actions.createThread(
        { branchSlug: "cooking", title: "Sourdough tips", body: "High hydration dough notes" },
        bobCtx,
      );

      // Logged-out For You using local recently visited board
      const anonFeed = await store.actions.getFeed(
        { scope: "for_you", recentBoards: ["cooking"], recentTags: ["openweb"] },
        { profileId: null, sessionTokenHash: null },
      );
      assert.equal(anonFeed.threads.length, 2);
      assert.ok(anonFeed.threads.every((t) => typeof t.rankReason === "string" && t.rankReason.length > 0));
      const cookingThread = anonFeed.threads.find((t) => t.branchSlug === "cooking");
      assert.match(cookingThread?.rankReason ?? "", /recently visited b\/cooking/i);

      // Signed-in Bob follows Alice and joins technology -> Alice's post gets following + joined reasons
      await store.actions.toggleFollow({ handle: "alice_rank" }, bobCtx);
      await store.actions.toggleJoin({ slug: "technology" }, bobCtx);
      const signedInFeed = await store.actions.getFeed({ scope: "for_you" }, bobCtx);
      assert.equal(signedInFeed.threads[0]?.branchSlug, "technology");
      assert.match(signedInFeed.threads[0]?.rankReason ?? "", /@alice_rank \(following\)/);
      assert.ok(signedInFeed.threads[0]?.rankSignals?.some((s) => s.includes("b/technology (joined)")));
    } finally {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

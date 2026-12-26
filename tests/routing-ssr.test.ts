import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToView, viewToPath } from "../src/app/routing.js";
import {
  clearHistory,
  clearRecentSearches,
  MAX_HISTORY_ITEMS,
  MAX_RECENT_SEARCHES,
  readHistory,
  readRecentlyVisitedBoards,
  readRecentSearches,
  recordHistory,
  recordRecentSearch,
  removeHistoryItem,
  removeRecentSearch,
  updateHistoryTitle,
} from "../src/app/history.js";
import { createBanyanApp } from "../server/app.js";
import { createDrizzleSqliteStore } from "../server/store/drizzle-sqlite.js";
import type { BanyanStore } from "../server/store/types.js";

function installMockLocalStorage() {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
  (globalThis as unknown as { localStorage: Storage }).localStorage = storage;
}

describe("Canonical URL router", () => {
  it("round-trips boards, threads, profiles, tags, inbox, and history paths", () => {
    assert.equal(viewToPath({ kind: "branch", slug: "technology" }), "/b/technology");
    assert.equal(viewToPath({ kind: "thread", id: 42, branchSlug: "technology" }), "/b/technology/thread/42");
    assert.equal(viewToPath({ kind: "thread", id: 42 }), "/thread/42");
    assert.equal(viewToPath({ kind: "profile", handle: "alice" }), "/u/alice");
    assert.equal(viewToPath({ kind: "hashtag", tag: "openweb" }), "/tag/openweb");
    assert.equal(viewToPath({ kind: "history" }), "/history");
    assert.equal(viewToPath({ kind: "inbox", tab: "chat", chatHandle: "bob" }), "/inbox?tab=chat&with=bob");

    assert.deepEqual(pathToView("/b/technology"), { kind: "branch", slug: "technology" });
    assert.deepEqual(pathToView("/b/technology/thread/42"), { kind: "thread", id: 42, branchSlug: "technology" });
    assert.deepEqual(pathToView("/thread/42"), { kind: "thread", id: 42 });
    assert.deepEqual(pathToView("/p/42"), { kind: "thread", id: 42 });
    assert.deepEqual(pathToView("/@Alice"), { kind: "profile", handle: "alice" });
    assert.deepEqual(pathToView("/tag/OpenWeb"), { kind: "hashtag", tag: "openweb" });
    assert.deepEqual(pathToView("/history"), { kind: "history" });
    assert.deepEqual(pathToView("/inbox", "?tab=chat&with=bob"), { kind: "inbox", tab: "chat", chatHandle: "bob" });
  });
});

describe("Browsing history (50 pages) and recent searches (5 queries)", () => {
  before(() => installMockLocalStorage());

  it("caps viewed page history at 50 deduplicated entries and updates resolved titles", () => {
    clearHistory();
    // Visiting /history itself should not pollute history
    recordHistory({ path: "/history", kind: "history", title: "History" });
    assert.equal(readHistory().length, 0);

    for (let i = 1; i <= 60; i++) {
      recordHistory({ path: `/b/technology/thread/${i}`, kind: "thread", title: `Post ${i}` });
    }
    const items = readHistory();
    assert.equal(items.length, MAX_HISTORY_ITEMS);
    assert.equal(items[0]?.path, "/b/technology/thread/60");
    assert.equal(items[49]?.path, "/b/technology/thread/11");

    // Re-visiting an entry moves it to the top without duplicating
    recordHistory({ path: "/b/technology/thread/25", kind: "thread", title: "Post 25" });
    assert.equal(readHistory().length, MAX_HISTORY_ITEMS);
    assert.equal(readHistory()[0]?.path, "/b/technology/thread/25");

    // Upgrading title updates entry in place
    updateHistoryTitle("/b/technology/thread/25", "Real Thread Title", "b/technology");
    assert.equal(readHistory()[0]?.title, "Real Thread Title");
    assert.equal(readHistory()[0]?.subtitle, "b/technology");

    // Removing a single item works
    removeHistoryItem("/b/technology/thread/25");
    assert.equal(readHistory().length, MAX_HISTORY_ITEMS - 1);
  });

  it("caps recent searches at 5 deduplicated queries (case-insensitive)", () => {
    clearRecentSearches();
    for (const term of ["vegas", "coffee", "movies", "music", "ai", "rust", "COFFEE"]) {
      recordRecentSearch(term);
    }
    const recent = readRecentSearches();
    assert.equal(recent.length, MAX_RECENT_SEARCHES);
    assert.deepEqual(recent, ["COFFEE", "rust", "ai", "music", "movies"]);

    removeRecentSearch("ai");
    assert.deepEqual(readRecentSearches(), ["COFFEE", "rust", "music", "movies"]);
    clearRecentSearches();
    assert.deepEqual(readRecentSearches(), []);
  });

  it("extracts deduplicated recently visited boards from board and thread visits", () => {
    clearHistory();
    recordHistory({ path: "/b/movies", kind: "branch", title: "Movies" });
    recordHistory({ path: "/b/technology/thread/7", kind: "thread", title: "Tech Post" });
    recordHistory({ path: "/u/alice", kind: "profile", title: "@alice" });
    recordHistory({ path: "/b/movies/thread/9", kind: "thread", title: "Movie Post" });

    const recentBoards = readRecentlyVisitedBoards(5);
    assert.deepEqual(
      recentBoards.map((b) => b.slug),
      ["movies", "technology"],
    );
  });
});

describe("Server-side HTML & metadata rendering for direct URLs", () => {
  let store: BanyanStore;
  let server: http.Server;
  let baseUrl: string;
  let tmpDist: string;
  let threadId: number;

  before(async () => {
    tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), "banyan-ssr-"));
    fs.writeFileSync(
      path.join(tmpDist, "index.html"),
      `<!doctype html><html><head><title>Banyan</title></head><body><div id="root"></div></body></html>`,
      "utf8",
    );

    store = createDrizzleSqliteStore({ url: ":memory:" });
    await store.init();
    const handler = createBanyanApp({ store, distDir: tmpDist });
    server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Seed a user, a thread, and a comment directly through the store
    const ctx = { profileId: null as number | null, sessionTokenHash: null };
    const createdUser = await store.actions.saveProfile(
      { handle: "alice", name: "Alice", contact: "alice@example.com", password: "password1234" },
      ctx,
    );
    const authedCtx = { profileId: createdUser.profile.id, sessionTokenHash: null };
    const createdThread = await store.actions.createThread(
      {
        branchSlug: "technology",
        title: "Direct URLs Without Client Navigation",
        body: "This post renders directly from the server.",
      },
      authedCtx,
    );
    threadId = createdThread.id;
    await store.actions.createComment({ threadId, body: "Server-rendered comment text!" }, authedCtx);
  });

  after(async () => {
    server.close();
    await store.close();
    fs.rmSync(tmpDist, { recursive: true, force: true });
  });

  it("renders community page /b/technology with HTTP 200, canonical link, RSS link, and post anchor", async () => {
    const res = await fetch(`${baseUrl}/b/technology`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<title>b\/technology \(Technology\) — Banyan<\/title>/);
    assert.match(html, /<link rel="canonical" href="http:\/\/127\.0\.0\.1:\d+\/b\/technology" \/>/);
    assert.match(html, /href="\/api\/rss\/board\/technology\.xml"/);
    assert.match(html, new RegExp(`href="/b/technology/thread/${threadId}"`));
    assert.match(html, /Direct URLs Without Client Navigation/);
  });

  it("renders individual post /b/technology/thread/:id and /thread/:id with full body, comments, and canonical URL", async () => {
    for (const urlPath of [`/b/technology/thread/${threadId}`, `/thread/${threadId}`]) {
      const res = await fetch(`${baseUrl}${urlPath}`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /Direct URLs Without Client Navigation/);
      assert.match(html, /This post renders directly from the server\./);
      assert.match(html, /Server-rendered comment text!/);
      assert.match(html, new RegExp(`<link rel="canonical" href="http://127\\.0\\.0\\.1:\\d+/b/technology/thread/${threadId}" />`));
    }
  });

  it("returns HTTP 404 for nonexistent boards, threads, and unknown routes, and noindex on profiles", async () => {
    const missingBoard = await fetch(`${baseUrl}/b/doesnotexist`);
    assert.equal(missingBoard.status, 404);

    const missingThread = await fetch(`${baseUrl}/thread/999999`);
    assert.equal(missingThread.status, 404);

    const unknownRoute = await fetch(`${baseUrl}/totally-unknown-route`);
    assert.equal(unknownRoute.status, 404);

    const profileRes = await fetch(`${baseUrl}/u/alice`);
    assert.equal(profileRes.status, 200);
    assert.equal(profileRes.headers.get("x-robots-tag"), "noindex, nofollow");
    const profHtml = await profileRes.text();
    assert.match(profHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
  });

  it("links /tag/:tag pages to matching b/<slug> communities when a board exists", async () => {
    const exactRes = await fetch(`${baseUrl}/tag/technology`);
    assert.equal(exactRes.status, 200);
    const exactHtml = await exactRes.text();
    assert.match(exactHtml, /href="\/b\/technology"/);
    assert.match(exactHtml, /Go to b\/technology/);

    const underscoredRes = await fetch(`${baseUrl}/tag/las_vegas`);
    assert.equal(underscoredRes.status, 200);
    const underscoredHtml = await underscoredRes.text();
    assert.match(underscoredHtml, /href="\/b\/lasvegas"/);

    const unmatchedRes = await fetch(`${baseUrl}/tag/unmatchedtopic`);
    assert.equal(unmatchedRes.status, 200);
    const unmatchedHtml = await unmatchedRes.text();
    assert.doesNotMatch(unmatchedHtml, /Go to b\//);
  });

  it("handles malformed percent-encoding, dotted routes, missing static assets, and singular/plural SSR counts safely", async () => {
    // Client router doesn't crash on malformed percent-encoding
    assert.deepEqual(pathToView("/b/%ZZ"), { kind: "branch", slug: "%zz" });

    // Server doesn't 500 on malformed percent-encoding
    const badPct = await fetch(`${baseUrl}/b/%ZZ`);
    assert.equal(badPct.status, 400);

    // Dotted tag reaches SSR (200), while missing static .png returns 404 plain text
    const dottedTag = await fetch(`${baseUrl}/tag/node.js`);
    assert.equal(dottedTag.status, 200);
    const dottedTagHtml = await dottedTag.text();
    assert.match(dottedTagHtml, /#node\.js/);

    const missingPng = await fetch(`${baseUrl}/missing-image.png`);
    assert.equal(missingPng.status, 404);
    assert.match(missingPng.headers.get("content-type") ?? "", /text\/plain/);

    // Singular grammar in SSR board header and home feed (1 post, 1 comment)
    const techRes = await fetch(`${baseUrl}/b/technology`);
    const techHtml = await techRes.text();
    assert.match(techHtml, /1 post\b/);
    assert.doesNotMatch(techHtml, /1 posts\b/);
    assert.match(techHtml, /1 comment\b/);
    assert.doesNotMatch(techHtml, /1 comments\b/);
  });
});

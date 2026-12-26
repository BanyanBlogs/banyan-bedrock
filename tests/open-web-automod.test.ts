import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createBanyanApp } from "../server/app.js";
import { createDrizzleSqliteStore } from "../server/store/drizzle-sqlite.js";
import type { BanyanStore } from "../server/store/types.js";
import { evaluateAutoMod, parseAutoModRules } from "../src/lib/automod.js";

describe("Open Web (.json, .rss, /lite, /old, /sitemap.xml, JSON-LD) & AutoMod", () => {
  let store: BanyanStore;
  let server: http.Server;
  let baseUrl: string;
  let tmpDist: string;
  let threadId: number;
  let commentId: number;

  before(async () => {
    tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), "banyan-openweb-"));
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

    const anon = { profileId: null as number | null, sessionTokenHash: null };
    const alice = await store.actions.saveProfile(
      { handle: "alice_ow", name: "Alice Open", contact: "alice-ow@example.com", password: "password1234", hideFromSearch: false },
      anon,
    );
    const bob = await store.actions.saveProfile(
      { handle: "bob_priv", name: "Bob Private", contact: "bob-priv@example.com", password: "password1234", hideFromSearch: true },
      anon,
    );
    const aliceCtx = { profileId: alice.profile.id, sessionTokenHash: null };
    const bobCtx = { profileId: bob.profile.id, sessionTokenHash: null };

    // Configure plain-text AutoMod rules on b/technology
    await store.actions.updateBranch(
      {
        slug: "technology",
        description: "Tech discussions",
        rules: "Stay constructive",
        automodRules: "block_word: scamcoin\nflag_word: promo\nblock_domain: spam.example\nblock_ai: false\nflag_ai: true",
        accent: "#1e5c3a",
      },
      aliceCtx,
    );

    const created = await store.actions.createThread(
      {
        branchSlug: "technology",
        title: "Open Web Forever with RSS and JSON",
        body: "Hello **world** and @bob_priv! Check out #openweb.",
        aiLabeled: true,
      },
      aliceCtx,
    );
    threadId = created.id;

    // Edit post and verify editedAt is stamped
    await store.actions.editThread(
      {
        threadId,
        body: "Hello **world** and @bob_priv! Updated body with #openweb.",
        aiLabeled: true,
      },
      aliceCtx,
    );

    const c = await store.actions.createComment(
      { threadId, body: "Great discussion @alice_ow!" },
      bobCtx,
    );
    commentId = c.id;
    await store.actions.editComment({ commentId, body: "Great discussion @alice_ow! (clarified)" }, bobCtx);
  });

  after(async () => {
    server.close();
    await store.close();
    fs.rmSync(tmpDist, { recursive: true, force: true });
  });

  it("parses and evaluates plain-text AutoMod rules accurately", () => {
    const parsed = parseAutoModRules("# comment\nblock_word: scamcoin\nmax_links: 1\nblock_ai: true");
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.rules.length, 3);

    const bad = parseAutoModRules("not_a_directive: 123");
    assert.equal(bad.errors.length, 1);

    assert.equal(
      evaluateAutoMod("block_word: scamcoin", { kind: "thread", title: "Buy SCAMCOIN now", body: "", accountAgeHours: 100 }).action,
      "block",
    );
    assert.equal(
      evaluateAutoMod("block_domain: bit.ly", { kind: "thread", title: "Link", linkUrl: "https://bit.ly/abc", accountAgeHours: 100 }).action,
      "block",
    );
    assert.equal(
      evaluateAutoMod("block_ai: true", { kind: "comment", body: "Generated", aiLabeled: true, accountAgeHours: 100 }).action,
      "block",
    );
    assert.equal(
      evaluateAutoMod("flag_word: promo", { kind: "comment", body: "Here is my promo code", accountAgeHours: 100 }).action,
      "flag",
    );
  });

  it("enforces AutoMod blocks/flags on live board writes and logs transparently", async () => {
    const bob = await store.actions.getProfile({ handle: "bob_priv" }, { profileId: null, sessionTokenHash: null });
    assert(bob.profile);
    const bobCtx = { profileId: bob.profile.id, sessionTokenHash: null };

    // Blocked word rejected with 403
    await assert.rejects(
      () => store.actions.createThread({ branchSlug: "technology", title: "Free scamcoin giveaway", body: "" }, bobCtx),
      /Blocked by b\/technology AutoMod/i,
    );

    // Blocked domain rejected with 403
    await assert.rejects(
      () => store.actions.createThread({ branchSlug: "technology", title: "Suspicious link", linkUrl: "https://spam.example/x" }, bobCtx),
      /Blocked by b\/technology AutoMod/i,
    );

    // AI-labeled post was auto-flagged by `flag_ai: true` and logged to mod log
    const branchInfo = await store.actions.getBranch({ slug: "technology" }, { profileId: null, sessionTokenHash: null });
    assert(branchInfo.modLog.some((l) => l.action === "automod_flag"));
    assert(branchInfo.modLog.some((l) => l.action === "automod_block"));

    // @mention delivered to Alice's inbox
    const alice = await store.actions.getProfile({ handle: "alice_ow" }, { profileId: null, sessionTokenHash: null });
    assert(alice.profile);
    const inbox = await store.actions.getInbox({}, { profileId: alice.profile.id, sessionTokenHash: null });
    assert(inbox.replies.some((r) => r.id === commentId));
  });

  it("serves public read-only .json endpoints with CORS and rate-limit headers", async () => {
    const allRes = await fetch(`${baseUrl}/all.json?sort=hot`);
    assert.equal(allRes.status, 200);
    assert.equal(allRes.headers.get("access-control-allow-origin"), "*");
    assert.ok(allRes.headers.get("x-ratelimit-limit"));
    const allJson = (await allRes.json()) as { kind: string; threads: Array<{ id: number; aiLabeled: boolean; editedAt: string | null }> };
    assert.equal(allJson.kind, "feed");
    const found = allJson.threads.find((t) => t.id === threadId);
    assert(found);
    assert.equal(found.aiLabeled, true);
    assert.ok(found.editedAt);

    const boardRes = await fetch(`${baseUrl}/b/technology.json`);
    assert.equal(boardRes.status, 200);
    const boardJson = (await boardRes.json()) as { kind: string; board: { slug: string; automodRules: string } };
    assert.equal(boardJson.kind, "board");
    assert.equal(boardJson.board.slug, "technology");
    assert.match(boardJson.board.automodRules, /block_word: scamcoin/);

    const threadRes = await fetch(`${baseUrl}/b/technology/thread/${threadId}.json`);
    assert.equal(threadRes.status, 200);
    const threadJson = (await threadRes.json()) as { kind: string; comments: Array<{ id: number; editedAt: string | null }> };
    assert.equal(threadJson.kind, "thread");
    assert.equal(threadJson.comments[0]?.id, commentId);
    assert.ok(threadJson.comments[0]?.editedAt);

    // Public profile JSON works for opt-in user, 403 for private user
    const pubProf = await fetch(`${baseUrl}/u/alice_ow.json`);
    assert.equal(pubProf.status, 200);
    const privProf = await fetch(`${baseUrl}/u/bob_priv.json`);
    assert.equal(privProf.status, 403);
  });

  it("serves Reddit-style .rss feeds for global, boards, and individual threads", async () => {
    for (const feedPath of ["/all.rss", "/b/technology.rss", `/b/technology/thread/${threadId}.rss`, `/thread/${threadId}.rss`]) {
      const res = await fetch(`${baseUrl}${feedPath}`);
      assert.equal(res.status, 200, `Expected 200 on ${feedPath}`);
      assert.match(res.headers.get("content-type") || "", /application\/rss\+xml/i);
      const xml = await res.text();
      assert.match(xml, /<rss version="2\.0"/);
      assert.match(xml, /Open Web Forever with RSS and JSON/);
    }
    const threadRss = await (await fetch(`${baseUrl}/thread/${threadId}.rss`)).text();
    assert.match(threadRss, new RegExp(`#comment-${commentId}`));
    assert.match(threadRss, /Great discussion @alice_ow!/);
  });

  it("serves permanent separate zero-JS /lite view (and /old redirect) with collapsible comments", async () => {
    const oldRes = await fetch(`${baseUrl}/old/b/technology`, { redirect: "manual" });
    assert.equal(oldRes.status, 302);
    assert.equal(oldRes.headers.get("location"), "/lite/b/technology");

    for (const litePath of ["/lite", "/lite/boards", "/lite/b/technology", `/lite/b/technology/thread/${threadId}`]) {
      const res = await fetch(`${baseUrl}${litePath}`);
      assert.equal(res.status, 200, `Expected 200 on ${litePath}`);
      const html = await res.text();
      assert.doesNotMatch(html, /<script\b/i, `Lite page ${litePath} must contain zero JavaScript`);
    }

    const liteThread = await (await fetch(`${baseUrl}/lite/b/technology/thread/${threadId}`)).text();
    assert.match(liteThread, /<details class="c" id="comment-/);
    assert.match(liteThread, /AI-assisted/);
  });

  it("serves /sitemap.xml, DiscussionForumPosting JSON-LD, SSR initial data, and honors profile privacy toggle", async () => {
    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemapRes.status, 200);
    const sitemapXml = await sitemapRes.text();
    assert.match(sitemapXml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    assert.match(sitemapXml, new RegExp(`/b/technology/thread/${threadId}`));

    const ssrThreadRes = await fetch(`${baseUrl}/b/technology/thread/${threadId}`);
    assert.equal(ssrThreadRes.status, 200);
    assert.match(ssrThreadRes.headers.get("cache-control") || "", /public/);
    const ssrHtml = await ssrThreadRes.text();
    assert.match(ssrHtml, /"@type":"DiscussionForumPosting"/);
    assert.match(ssrHtml, /"@type":"BreadcrumbList"/);
    assert.match(ssrHtml, /window\.__INITIAL_DATA__=/);

    // Opt-in public profile is indexable with ProfilePage JSON-LD; private profile stays noindex
    const aliceProfileRes = await fetch(`${baseUrl}/u/alice_ow`);
    assert.equal(aliceProfileRes.status, 200);
    assert.equal(aliceProfileRes.headers.get("x-robots-tag"), null);
    const aliceHtml = await aliceProfileRes.text();
    assert.match(aliceHtml, /"@type":"ProfilePage"/);

    const bobProfileRes = await fetch(`${baseUrl}/u/bob_priv`);
    assert.equal(bobProfileRes.status, 200);
    assert.equal(bobProfileRes.headers.get("x-robots-tag"), "noindex, nofollow");
  });
});

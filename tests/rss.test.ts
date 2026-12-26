import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import {
  assertSafeRemoteUrl,
  createRssHandler,
  fetchFeed,
  isPrivateIp,
  isSafeRemoteUrl,
  parseFeedXml,
} from "../server/rss-lib.mjs";

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Example Tech Feed</title>
    <link>https://example.com</link>
    <item>
      <title><![CDATA[Hello &amp; Welcome to Banyan]]></title>
      <link>https://example.com/posts/1</link>
      <guid>post-1</guid>
      <pubDate>Thu, 24 Dec 2026 09:00:00 GMT</pubDate>
      <description>&lt;p&gt;First &lt;strong&gt;article&lt;/strong&gt; summary.&lt;/p&gt;</description>
      <media:content url="https://example.com/img.jpg" medium="image" />
    </item>
  </channel>
</rss>`;

const SAMPLE_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Feed</title>
  <link href="https://atom.example.com" />
  <entry>
    <id>urn:uuid:1234</id>
    <title>Atom Entry</title>
    <link rel="alternate" href="https://atom.example.com/entry-1" />
    <updated>2026-12-24T08:00:00Z</updated>
    <author><name>Jane Doe</name></author>
    <summary>Atom summary text.</summary>
  </entry>
</feed>`;

describe("RSS XML parser", () => {
  it("parses RSS 2.0 feeds with CDATA, entities, and media thumbnails", () => {
    const parsed = parseFeedXml(SAMPLE_RSS, "https://example.com/rss.xml");
    assert.equal(parsed.feedTitle, "Example Tech Feed");
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0]?.title, "Hello & Welcome to Banyan");
    assert.equal(parsed.items[0]?.summary, "First article summary.");
    assert.equal(parsed.items[0]?.imageUrl, "https://example.com/img.jpg");
  });

  it("parses Atom feeds", () => {
    const parsed = parseFeedXml(SAMPLE_ATOM, "https://atom.example.com/feed.xml");
    assert.equal(parsed.feedTitle, "Atom Feed");
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0]?.title, "Atom Entry");
    assert.equal(parsed.items[0]?.author, "Jane Doe");
    assert.equal(parsed.items[0]?.link, "https://atom.example.com/entry-1");
  });
});

describe("RSS SSRF & DNS protections", () => {
  it("detects private, loopback, metadata, CGNAT, and mapped IPv6 addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.5.4",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
    ]) {
      assert.equal(isPrivateIp(ip), true, `Expected ${ip} to be private`);
    }
    assert.equal(isPrivateIp("93.184.216.34"), false);
    assert.equal(isPrivateIp("1.1.1.1"), false);
    assert.equal(isPrivateIp("2606:4700:4700::1111"), false);
  });

  it("rejects unsafe URLs synchronously", () => {
    assert.equal(isSafeRemoteUrl("http://localhost:8080/rss"), false);
    assert.equal(isSafeRemoteUrl("http://169.254.169.254/latest/meta-data/"), false);
    assert.equal(isSafeRemoteUrl("http://metadata.google.internal/"), false);
    assert.equal(isSafeRemoteUrl("http://2130706433/"), false);
    assert.equal(isSafeRemoteUrl("file:///etc/passwd"), false);
    assert.equal(isSafeRemoteUrl("https://user:pass@example.com/feed.xml"), false);
    assert.equal(isSafeRemoteUrl("https://feeds.npr.org/1001/rss.xml"), true);
  });

  it("blocks domains that resolve to private/metadata IPs via DNS lookup", async () => {
    await assert.rejects(
      assertSafeRemoteUrl("https://evil.example.com/rss.xml", {
        lookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
      /private or non-public/i,
    );

    const okUrl = await assertSafeRemoteUrl("https://good.example.com/rss.xml", {
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    assert.equal(okUrl.hostname, "good.example.com");
  });

  it("blocks redirects to private IPs and enforces streaming maxBytes limit", async () => {
    const publicLookup = async (host: string) => {
      if (host === "internal.example.com") return [{ address: "127.0.0.1", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    };

    await assert.rejects(
      fetchFeed("https://redir.example.com/feed.xml", {
        force: true,
        lookupFn: publicLookup,
        fetchFn: async () =>
          new Response(null, { status: 302, headers: { location: "http://internal.example.com/secret" } }),
      }),
      /private or non-public/i,
    );

    // Streaming overflow test (no content-length header)
    const bigStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(600));
        controller.enqueue(new Uint8Array(600));
        controller.close();
      },
    });
    await assert.rejects(
      fetchFeed("https://huge.example.com/feed.xml", {
        force: true,
        maxBytes: 1000,
        lookupFn: publicLookup,
        fetchFn: async () => new Response(bigStream, { status: 200 }),
      }),
      /too large/i,
    );
  });
});

describe("RSS HTTP handler security & auth", () => {
  it("enforces auth on write endpoints, blocks user firehoses, and sets noindex on profile paths", async () => {
    let authedUser: { id: number; handle: string; isSpaceOwner: boolean } | null = null;
    const feeds: { id: string; label: string; url: string; branchSlug: string; createdAt: string }[] = [];
    const handler = createRssHandler({
      getSessionUser: async () => authedUser,
      feedStore: {
        async list() {
          return feeds;
        },
        async add(f) {
          feeds.push(f);
          return f;
        },
        async remove(id) {
          const i = feeds.findIndex((f) => f.id === id);
          if (i < 0) return false;
          feeds.splice(i, 1);
          return true;
        },
      },
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchFn: async () => new Response(SAMPLE_RSS, { status: 200 }),
    });

    const server = http.createServer(async (req, res) => {
      const handled = await handler(req, res);
      if (!handled) {
        res.statusCode = 200;
        res.end("ok");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Profile route gets X-Robots-Tag
      const profRes = await fetch(`${base}/u/alice`);
      assert.equal(profRes.headers.get("x-robots-tag"), "noindex, nofollow");

      // User RSS firehose blocked
      const userFeedRes = await fetch(`${base}/api/rss/user/alice.xml`);
      assert.equal(userFeedRes.status, 403);

      // Unauthenticated POST /api/rss/feeds rejected
      const unauthRes = await fetch(`${base}/api/rss/feeds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://example.com/rss.xml", branchSlug: "news" }),
      });
      assert.equal(unauthRes.status, 401);

      // Authenticated POST succeeds
      authedUser = { id: 1, handle: "alice", isSpaceOwner: true };
      const addRes = await fetch(`${base}/api/rss/feeds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://example.com/rss.xml", branchSlug: "news" }),
      });
      assert.equal(addRes.status, 201);
      const added = (await addRes.json()) as { feed: { id: string; label: string } };
      assert.equal(added.feed.label, "Example Tech Feed");

      // Authenticated DELETE succeeds
      const delRes = await fetch(`${base}/api/rss/feeds?id=${added.feed.id}`, { method: "DELETE" });
      assert.equal(delRes.status, 200);
    } finally {
      server.close();
    }
  });
});

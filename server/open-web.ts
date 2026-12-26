import type { IncomingMessage, ServerResponse } from "node:http";
import type { BanyanStore, SessionContext } from "./store/types.js";
import type { CommentSummary, ThreadSummary } from "../src/api/types.js";
import { PUBLIC_API_RATE_LIMIT, type IpRateLimiter } from "./rate-limit.js";

function escXml(str: string | null | undefined): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escHtml(str: string | null | undefined): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function toRfc822(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : new Date();
  return Number.isNaN(d.getTime()) ? new Date().toUTCString() : d.toUTCString();
}

function domainOf(urlStr: string | null | undefined): string | null {
  if (!urlStr) return null;
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function relTime(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - +new Date(iso)) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 30) return `${days}d ago`;
  try {
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return iso.slice(0, 10);
  }
}

function sendPublicJson(res: ServerResponse, status: number, payload: unknown, maxAge = 30): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader(
    "Cache-Control",
    status === 200 ? `public, max-age=${maxAge}, stale-while-revalidate=${maxAge * 4}` : "no-store",
  );
  res.end(JSON.stringify(payload, null, 2));
}

function sendRssXml(res: ServerResponse, xml: string, isHead: boolean): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  res.end(isHead ? undefined : xml);
}

function buildRssXml(opts: {
  title: string;
  link: string;
  selfUrl: string;
  description: string;
  items: Array<{
    title: string;
    link: string;
    guid: string;
    description: string;
    author?: string;
    category?: string;
    pubDate: string;
  }>;
}): string {
  const itemsXml = opts.items
    .map(
      (it) => `    <item>
      <title>${escXml(it.title)}</title>
      <link>${escXml(it.link)}</link>
      <guid isPermaLink="false">${escXml(it.guid)}</guid>
      <pubDate>${escXml(toRfc822(it.pubDate))}</pubDate>
      ${it.author ? `<dc:creator>${escXml(it.author)}</dc:creator>` : ""}
      ${it.category ? `<category>${escXml(it.category)}</category>` : ""}
      <description>${escXml(it.description)}</description>
    </item>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${escXml(opts.title)}</title>
    <link>${escXml(opts.link)}</link>
    <atom:link href="${escXml(opts.selfUrl)}" rel="self" type="application/rss+xml" />
    <description>${escXml(opts.description)}</description>
    <language>en</language>
    <lastBuildDate>${escXml(new Date().toUTCString())}</lastBuildDate>
${itemsXml}
  </channel>
</rss>
`;
}

// Permanent zero-JS HTML-first shell (Old Reddit / HN style — <4KB inline CSS, zero scripts)
function renderLiteDocument(opts: {
  title: string;
  description: string;
  canonicalUrl: string;
  fullAppPath: string;
  rssHref?: string | null;
  jsonHref?: string | null;
  noindex?: boolean;
  bodyHtml: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark light" />
  <title>${escHtml(opts.title)}</title>
  <meta name="description" content="${escHtml(opts.description)}" />
  <link rel="icon" type="image/webp" href="/icon.webp" />
  <link rel="canonical" href="${escHtml(opts.canonicalUrl)}" />
  ${opts.noindex ? `<meta name="robots" content="noindex, follow" />` : ""}
  ${opts.rssHref ? `<link rel="alternate" type="application/rss+xml" title="${escHtml(opts.title)}" href="${escHtml(opts.rssHref)}" />` : ""}
  <style>
    :root { --bg:#fdfefd; --surf:#f5f7f6; --txt:#111714; --dim:#526158; --line:#d8e0db; --acc:#1e5c3a; --badge:#e5f2ea; }
    @media (prefers-color-scheme: dark) {
      :root { --bg:#000000; --surf:#0e1210; --txt:#edf2ee; --dim:#93a399; --line:#212a25; --acc:#4cd38a; --badge:#11291c; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--txt); }
    a { color: var(--acc); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .wrap { max-width: 860px; margin: 0 auto; padding: 0 14px; }
    header { border-bottom: 1px solid var(--line); background: var(--surf); padding: 10px 0; }
    .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
    .brand { font-weight: 800; font-size: 16px; color: var(--txt); letter-spacing: -0.02em; }
    nav { display: flex; flex-wrap: wrap; gap: 12px; font-size: 13px; font-weight: 600; }
    main { padding: 16px 0 36px; }
    h1 { margin: 0 0 6px; font-size: 20px; line-height: 1.25; }
    h2 { margin: 18px 0 8px; font-size: 15px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--dim); }
    .meta { color: var(--dim); font-size: 12px; }
    .row { padding: 9px 0; border-bottom: 1px solid var(--line); display: flex; gap: 10px; align-items: baseline; }
    .pts { min-width: 34px; text-align: right; font-weight: 700; color: var(--dim); font-variant-numeric: tabular-nums; }
    .title { font-size: 15px; font-weight: 650; color: var(--txt); }
    .title a { color: var(--txt); }
    .title a:visited { color: var(--dim); }
    .pill { display: inline-block; padding: 1px 6px; border-radius: 4px; background: var(--badge); color: var(--acc); font-size: 11px; font-weight: 700; }
    .card { border: 1px solid var(--line); background: var(--surf); border-radius: 8px; padding: 12px 14px; margin-bottom: 14px; }
    .body { white-space: pre-wrap; margin: 10px 0 0; font-size: 14px; }
    .tabs { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0 14px; font-size: 13px; font-weight: 600; }
    .tabs a.active { color: var(--txt); text-decoration: underline; }
    details.c { border-left: 2px solid var(--line); padding-left: 11px; margin: 10px 0; }
    details.c > summary { cursor: pointer; list-style: none; font-size: 12px; color: var(--dim); }
    details.c > summary::-webkit-details-marker { display: none; }
    details.c > summary::before { content: "[−] "; font-family: monospace; color: var(--acc); }
    details.c:not([open]) > summary::before { content: "[+] "; }
    .c-body { white-space: pre-wrap; margin: 4px 0 6px; }
    pre { overflow-x: auto; padding: 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); font-size: 12px; }
    footer { border-top: 1px solid var(--line); padding: 16px 0 28px; color: var(--dim); font-size: 12px; display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
  </style>
</head>
<body>
  <header>
    <div class="wrap bar">
      <a class="brand" href="/lite">Banyan <span class="pill">Lite · Zero-JS</span></a>
      <nav aria-label="Lite navigation">
        <a href="/lite">Front Page</a>
        <a href="/lite/boards">Boards</a>
        <a href="${escHtml(opts.fullAppPath)}">Full App</a>
        ${opts.rssHref ? `<a href="${escHtml(opts.rssHref)}">RSS</a>` : `<a href="/all.rss">RSS</a>`}
        ${opts.jsonHref ? `<a href="${escHtml(opts.jsonHref)}">JSON</a>` : `<a href="/all.json">JSON</a>`}
      </nav>
    </div>
  </header>
  <main class="wrap">${opts.bodyHtml}</main>
  <footer>
    <div class="wrap bar">
      <span>Banyan Lite — permanent HTML-first view · zero login wall · zero JavaScript required</span>
      <span>
        <a href="${escHtml(opts.fullAppPath)}">Interactive view</a> ·
        <a href="/all.rss">.rss</a> ·
        <a href="/all.json">.json</a> ·
        <a href="/sitemap.xml">sitemap.xml</a> ·
        <a href="/about">About</a>
      </span>
    </div>
  </footer>
</body>
</html>`;
}

function renderLiteThreadRow(t: ThreadSummary): string {
  const href = t.isProfilePost ? `/lite/thread/${t.id}` : `/lite/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`;
  const dom = domainOf(t.linkUrl);
  return `<div class="row">
    <span class="pts" title="${t.score} ${t.score === 1 ? "point" : "points"}">${t.score}</span>
    <div>
      <div class="title">
        <a href="${href}">${escHtml(t.title || t.body.slice(0, 90) || "Untitled post")}</a>
        ${dom ? ` <span class="meta">(${escHtml(dom)})</span>` : ""}
        ${t.aiLabeled ? ` <span class="pill">AI-assisted</span>` : ""}
      </div>
      <div class="meta">
        ${t.isProfilePost ? "" : `<a href="/lite/b/${encodeURIComponent(t.branchSlug)}">b/${escHtml(t.branchSlug)}</a> · `}
        @${escHtml(t.author.handle)} · ${escHtml(relTime(t.createdAt))} ·
        <a href="${href}">${t.commentCount} ${t.commentCount === 1 ? "comment" : "comments"}</a>
      </div>
    </div>
  </div>`;
}

function renderLiteCommentsTree(all: CommentSummary[], parentId: number | null, depth = 0): string {
  const kids = all.filter((c) => c.parentId === parentId);
  if (kids.length === 0) return "";
  return kids
    .map((c) => {
      const repliesHtml = depth < 8 ? renderLiteCommentsTree(all, c.id, depth + 1) : "";
      const bodyHtml = c.removedReason
        ? `<em>Removed by moderator</em>`
        : escHtml(c.body);
      return `<details class="c" id="comment-${c.id}" open>
        <summary>
          <strong>@${escHtml(c.author.handle)}</strong> · ${c.score} pts · ${escHtml(relTime(c.createdAt))}${c.editedAt ? " · edited" : ""}${c.aiLabeled ? ` · <span class="pill">AI-assisted</span>` : ""} · <a href="#comment-${c.id}">#</a>
        </summary>
        <div class="c-body">${bodyHtml}</div>
        ${repliesHtml}
      </details>`;
    })
    .join("\n");
}

function sanitizeThreadForPublicApi(t: ThreadSummary, origin: string) {
  const path = t.isProfilePost ? `/thread/${t.id}` : `/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`;
  return {
    id: t.id,
    title: t.title,
    body: t.body,
    linkUrl: t.linkUrl,
    imageUrl: t.imageUrl && /^https?:\/\//i.test(t.imageUrl) ? t.imageUrl : null,
    aiLabeled: Boolean(t.aiLabeled),
    pinned: t.pinned,
    locked: t.locked,
    score: t.score,
    commentCount: t.commentCount,
    hashtags: t.hashtags,
    branchSlug: t.branchSlug,
    branchName: t.branchName,
    author: {
      handle: t.author.handle,
      name: t.author.name,
    },
    createdAt: t.createdAt,
    editedAt: t.editedAt ?? null,
    lastActivityAt: t.lastActivityAt,
    url: `${origin}${path}`,
    jsonUrl: `${origin}${path}.json`,
    rssUrl: `${origin}${path}.rss`,
    liteUrl: `${origin}/lite${path}`,
  };
}

export async function handleOpenWebRoutes({
  req,
  res,
  pathname,
  url,
  origin,
  store,
  rateLimiter,
  trustProxy,
}: {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  url: URL;
  origin: string;
  store: BanyanStore;
  rateLimiter: IpRateLimiter;
  trustProxy: boolean;
}): Promise<boolean> {
  if (req.method === "OPTIONS" && (pathname.endsWith(".json") || pathname.endsWith(".rss"))) {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.end();
    return true;
  }

  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const isHead = req.method === "HEAD";
  const anonCtx: SessionContext = { profileId: null, sessionTokenHash: null };

  // =========================================================================
  // 1. Dynamic XML Sitemap: GET /sitemap.xml
  // =========================================================================
  if (pathname === "/sitemap.xml") {
    const [boot, feed] = await Promise.all([
      store.actions.bootstrap({}, anonCtx),
      store.actions.getFeed({ scope: "open", sort: "new", limit: 500 }, anonCtx),
    ]);
    const urls: Array<{ loc: string; lastmod?: string; changefreq: string; priority: string }> = [
      { loc: `${origin}/`, changefreq: "hourly", priority: "1.0" },
      { loc: `${origin}/boards`, changefreq: "daily", priority: "0.8" },
      { loc: `${origin}/lite`, changefreq: "hourly", priority: "0.6" },
      { loc: `${origin}/about`, changefreq: "monthly", priority: "0.4" },
    ];
    for (const b of boot.branches) {
      if (b.nsfw) continue;
      if (b.threadCount > 0) {
        urls.push({
          loc: `${origin}/b/${encodeURIComponent(b.slug)}`,
          changefreq: "daily",
          priority: "0.8",
        });
      }
    }
    for (const t of feed.threads) {
      if (t.nsfw || t.removedReason || t.isProfilePost || !t.branchSlug) continue;
      urls.push({
        loc: `${origin}/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`,
        lastmod: t.lastActivityAt || t.createdAt,
        changefreq: "weekly",
        priority: "0.7",
      });
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) => `  <url>
    <loc>${escXml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${escXml(u.lastmod)}</lastmod>` : ""}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`,
  )
  .join("\n")}
</urlset>
`;
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    res.end(isHead ? undefined : xml);
    return true;
  }

  // =========================================================================
  // 2. Reddit-style .rss feeds: /.rss, /all.rss, /b/:slug.rss, /b/:slug/thread/:id.rss, /thread/:id.rss
  // =========================================================================
  if (pathname.endsWith(".rss")) {
    if (!rateLimiter.check(req, res, "public-rss", PUBLIC_API_RATE_LIMIT, trustProxy)) return true;

    // Global feed RSS: /.rss, /all.rss, /feed.rss
    if (pathname === "/.rss" || pathname === "/all.rss" || pathname === "/feed.rss") {
      const feed = await store.actions.getFeed({ scope: "open", sort: "new", limit: 50 }, anonCtx);
      const publicThreads = feed.threads.filter((t) => !t.nsfw && !t.removedReason && !t.isProfilePost);
      const xml = buildRssXml({
        title: "Banyan — All Public Discussions",
        link: `${origin}/`,
        selfUrl: `${origin}/all.rss`,
        description: "Open-web discussions across Banyan boards. No login wall, no API lockdown.",
        items: publicThreads.map((t) => {
          const link = `${origin}/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`;
          return {
            title: t.title || t.body.slice(0, 80),
            link,
            guid: `banyan:thread:${t.id}`,
            description: t.body || t.linkUrl || `Discussion in b/${t.branchSlug}`,
            author: `@${t.author.handle}`,
            category: `b/${t.branchSlug}`,
            pubDate: t.createdAt,
          };
        }),
      });
      sendRssXml(res, xml, isHead);
      return true;
    }

    // Individual thread RSS (original post + comments): /b/:slug/thread/:id.rss or /thread/:id.rss
    const threadRssMatch = pathname.match(/^(?:\/b\/[^/]+)?\/(?:thread|p)\/(\d+)\.rss$/i);
    if (threadRssMatch?.[1]) {
      const id = Number(threadRssMatch[1]);
      const data = await store.actions.getThread({ id }, anonCtx);
      if (!data.thread || data.thread.nsfw || data.thread.removedReason) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Thread RSS not found.");
        return true;
      }
      const t = data.thread;
      const canonicalPath = t.isProfilePost ? `/thread/${t.id}` : `/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`;
      const threadUrl = `${origin}${canonicalPath}`;
      const items = [
        {
          title: t.title || "Original Post",
          link: threadUrl,
          guid: `banyan:thread:${t.id}`,
          description: t.body || t.linkUrl || t.title,
          author: `@${t.author.handle}`,
          category: t.isProfilePost ? `@${t.author.handle}` : `b/${t.branchSlug}`,
          pubDate: t.createdAt,
        },
        ...data.comments
          .filter((c) => !c.removedReason)
          .slice()
          .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
          .slice(0, 100)
          .map((c) => ({
            title: `Comment by @${c.author.handle}`,
            link: `${threadUrl}#comment-${c.id}`,
            guid: `banyan:comment:${c.id}`,
            description: c.body,
            author: `@${c.author.handle}`,
            pubDate: c.createdAt,
          })),
      ];
      const xml = buildRssXml({
        title: `${t.title || "Thread"} — Banyan`,
        link: threadUrl,
        selfUrl: `${origin}${canonicalPath}.rss`,
        description: `Live comments and updates for "${t.title || "Thread"}" on Banyan.`,
        items,
      });
      sendRssXml(res, xml, isHead);
      return true;
    }

    // Board RSS: /b/:slug.rss
    const boardRssMatch = pathname.match(/^\/b\/([^/]+)\.rss$/i);
    if (boardRssMatch?.[1]) {
      const slug = safeDecode(boardRssMatch[1]).toLowerCase();
      const [branchRes, feedRes] = await Promise.all([
        store.actions.getBranch({ slug }, anonCtx),
        store.actions.getFeed({ scope: "branch", branchSlug: slug, sort: "new", limit: 50 }, anonCtx),
      ]);
      if (!branchRes.branch || branchRes.branch.nsfw) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Board RSS not found.");
        return true;
      }
      const b = branchRes.branch;
      const publicThreads = feedRes.threads.filter((t) => !t.nsfw && !t.removedReason);
      const xml = buildRssXml({
        title: `Banyan — b/${b.slug} (${b.name})`,
        link: `${origin}/b/${encodeURIComponent(b.slug)}`,
        selfUrl: `${origin}/b/${encodeURIComponent(b.slug)}.rss`,
        description: b.description || `Discussions in b/${b.slug} on Banyan.`,
        items: publicThreads.map((t) => ({
          title: t.title || t.body.slice(0, 80),
          link: `${origin}/b/${encodeURIComponent(b.slug)}/thread/${t.id}`,
          guid: `banyan:thread:${t.id}`,
          description: t.body || t.linkUrl || `Discussion in b/${b.slug}`,
          author: `@${t.author.handle}`,
          category: `b/${b.slug}`,
          pubDate: t.createdAt,
        })),
      });
      sendRssXml(res, xml, isHead);
      return true;
    }
  }

  // =========================================================================
  // 3. Public Read-Only .json Endpoints (appending .json to public URLs)
  // =========================================================================
  if (
    pathname.endsWith(".json") &&
    !pathname.startsWith("/api/") &&
    !pathname.startsWith("/assets/") &&
    pathname !== "/manifest.json"
  ) {
    if (!rateLimiter.check(req, res, "public-json", PUBLIC_API_RATE_LIMIT, trustProxy)) return true;

    const sortParam = url.searchParams.get("sort") || "hot";
    const sort = (["hot", "new", "top", "active"].includes(sortParam) ? sortParam : "hot") as "hot" | "new" | "top" | "active";
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));

    // Global feed JSON: /.json, /all.json, /feed.json
    if (pathname === "/.json" || pathname === "/all.json" || pathname === "/feed.json") {
      const feed = await store.actions.getFeed({ scope: "open", sort, limit }, anonCtx);
      const threads = feed.threads
        .filter((t) => !t.nsfw && !t.removedReason && !t.isProfilePost)
        .map((t) => sanitizeThreadForPublicApi(t, origin));
      sendPublicJson(res, 200, {
        kind: "feed",
        openWeb: true,
        sort,
        count: threads.length,
        rssUrl: `${origin}/all.rss`,
        liteUrl: `${origin}/lite`,
        threads,
      });
      return true;
    }

    // Boards directory JSON: /boards.json
    if (pathname === "/boards.json") {
      const boot = await store.actions.bootstrap({}, anonCtx);
      const boards = boot.branches
        .filter((b) => !b.nsfw)
        .map((b) => ({
          slug: b.slug,
          name: b.name,
          description: b.description,
          rules: b.rules,
          automodRules: b.automodRules,
          memberCount: b.memberCount,
          threadCount: b.threadCount,
          url: `${origin}/b/${encodeURIComponent(b.slug)}`,
          jsonUrl: `${origin}/b/${encodeURIComponent(b.slug)}.json`,
          rssUrl: `${origin}/b/${encodeURIComponent(b.slug)}.rss`,
          liteUrl: `${origin}/lite/b/${encodeURIComponent(b.slug)}`,
        }));
      sendPublicJson(res, 200, {
        kind: "boards",
        openWeb: true,
        count: boards.length,
        boards,
      });
      return true;
    }

    // Individual thread JSON: /b/:slug/thread/:id.json, /thread/:id.json, /p/:id.json
    const threadJsonMatch = pathname.match(/^(?:\/b\/[^/]+)?\/(?:thread|p)\/(\d+)\.json$/i);
    if (threadJsonMatch?.[1]) {
      const id = Number(threadJsonMatch[1]);
      const data = await store.actions.getThread({ id }, anonCtx);
      if (!data.thread || data.thread.nsfw || data.thread.removedReason) {
        sendPublicJson(res, 404, { error: "Thread not found." }, 0);
        return true;
      }
      sendPublicJson(res, 200, {
        kind: "thread",
        openWeb: true,
        thread: sanitizeThreadForPublicApi(data.thread, origin),
        comments: data.comments
          .filter((c) => !c.removedReason)
          .map((c) => ({
            id: c.id,
            parentId: c.parentId,
            body: c.body,
            aiLabeled: Boolean(c.aiLabeled),
            score: c.score,
            author: { handle: c.author.handle, name: c.author.name },
            createdAt: c.createdAt,
            editedAt: c.editedAt ?? null,
          })),
      });
      return true;
    }

    // Board JSON: /b/:slug.json
    const boardJsonMatch = pathname.match(/^\/b\/([^/]+)\.json$/i);
    if (boardJsonMatch?.[1]) {
      const slug = safeDecode(boardJsonMatch[1]).toLowerCase();
      const [branchRes, feedRes] = await Promise.all([
        store.actions.getBranch({ slug }, anonCtx),
        store.actions.getFeed({ scope: "branch", branchSlug: slug, sort, limit }, anonCtx),
      ]);
      if (!branchRes.branch || branchRes.branch.nsfw) {
        sendPublicJson(res, 404, { error: "Board not found." }, 0);
        return true;
      }
      const b = branchRes.branch;
      const threads = feedRes.threads
        .filter((t) => !t.nsfw && !t.removedReason)
        .map((t) => sanitizeThreadForPublicApi(t, origin));
      sendPublicJson(res, 200, {
        kind: "board",
        openWeb: true,
        sort,
        board: {
          slug: b.slug,
          name: b.name,
          description: b.description,
          rules: b.rules,
          automodRules: b.automodRules,
          memberCount: b.memberCount,
          threadCount: b.threadCount,
          url: `${origin}/b/${encodeURIComponent(b.slug)}`,
          rssUrl: `${origin}/b/${encodeURIComponent(b.slug)}.rss`,
          liteUrl: `${origin}/lite/b/${encodeURIComponent(b.slug)}`,
        },
        threads,
        modLog: branchRes.modLog.slice(0, 25),
      });
      return true;
    }

    // Tag JSON: /tag/:tag.json
    const tagJsonMatch = pathname.match(/^\/(?:tag|hashtag)\/([^/]+)\.json$/i);
    if (tagJsonMatch?.[1]) {
      const tag = safeDecode(tagJsonMatch[1]).replace(/^#+/, "").toLowerCase();
      const feed = await store.actions.getFeed({ scope: "open", hashtag: tag, sort, limit }, anonCtx);
      const threads = feed.threads
        .filter((t) => !t.nsfw && !t.removedReason)
        .map((t) => sanitizeThreadForPublicApi(t, origin));
      sendPublicJson(res, 200, { kind: "tag", openWeb: true, tag, count: threads.length, threads });
      return true;
    }

    // Opt-in public profile JSON: /u/:handle.json
    const profileJsonMatch = pathname.match(/^\/(?:u\/|profile\/|@)([^/]+)\.json$/i);
    if (profileJsonMatch?.[1]) {
      const handle = safeDecode(profileJsonMatch[1]).replace(/^@/, "").toLowerCase();
      const prof = await store.actions.getProfile({ handle }, anonCtx);
      if (!prof.profile) {
        sendPublicJson(res, 404, { error: "Profile not found." }, 0);
        return true;
      }
      if (prof.profile.hideFromSearch) {
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
        sendPublicJson(res, 403, { error: "This user has opted out of public profile indexing." }, 0);
        return true;
      }
      sendPublicJson(res, 200, {
        kind: "profile",
        openWeb: true,
        profile: {
          handle: prof.profile.handle,
          name: prof.profile.name,
          bio: prof.profile.bio,
          followerCount: prof.profile.followerCount,
          followingCount: prof.profile.followingCount,
          createdAt: prof.profile.createdAt,
        },
        threads: prof.canViewActivity
          ? prof.threads.filter((t) => !t.nsfw && !t.removedReason).map((t) => sanitizeThreadForPublicApi(t, origin))
          : [],
      });
      return true;
    }
  }

  // =========================================================================
  // 4. Permanent Zero-JS /lite (and /old) View — separate from the modern UI
  // =========================================================================
  const clean = (pathname || "/").replace(/\/+$/, "") || "/";
  if (clean === "/old" || clean.startsWith("/old/")) {
    const rest = clean.slice("/old".length);
    res.statusCode = 302;
    res.setHeader("Location", `/lite${rest}${url.search}`);
    res.end();
    return true;
  }
  if (clean === "/lite" || clean.startsWith("/lite/")) {
    const sub = clean === "/lite" ? "/" : clean.slice("/lite".length) || "/";
    const sortParam = url.searchParams.get("sort") || "hot";
    const sort = (["hot", "new", "top", "active"].includes(sortParam) ? sortParam : "hot") as "hot" | "new" | "top" | "active";

    const sendLiteHtml = (status: number, html: string) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", status === 200 ? "public, max-age=20, stale-while-revalidate=120" : "no-store");
      res.end(isHead ? undefined : html);
    };

    const sortLinks = (basePath: string) =>
      (["hot", "new", "top", "active"] as const)
        .map((s) => `<a href="${basePath}?sort=${s}" class="${sort === s ? "active" : ""}">${s.toUpperCase()}</a>`)
        .join(" ");

    // /lite (front page)
    if (sub === "/") {
      const [boot, feed] = await Promise.all([
        store.actions.bootstrap({}, anonCtx),
        store.actions.getFeed({ scope: "open", sort, limit: 40 }, anonCtx),
      ]);
      const publicThreads = feed.threads.filter((t) => !t.nsfw && !t.removedReason);
      const topBoards = boot.branches
        .filter((b) => !b.nsfw)
        .sort((a, b) => b.threadCount - a.threadCount || b.memberCount - a.memberCount)
        .slice(0, 14);
      const html = renderLiteDocument({
        title: "Banyan Lite — Open-Web Knowledge Boards",
        description: "Fast, zero-JavaScript HTML view of Banyan discussions.",
        canonicalUrl: `${origin}/`,
        fullAppPath: "/",
        rssHref: "/all.rss",
        jsonHref: "/all.json",
        bodyHtml: `
          <h1>Front Page</h1>
          <div class="tabs">${sortLinks("/lite")}</div>
          ${
            publicThreads.length > 0
              ? publicThreads.map(renderLiteThreadRow).join("\n")
              : `<div class="card">No public discussions yet. <a href="/">Open the interactive app</a> to start the first thread!</div>`
          }
          <h2>Active &amp; Featured Boards</h2>
          <p class="meta">
            ${topBoards.map((b) => `<a href="/lite/b/${encodeURIComponent(b.slug)}">b/${escHtml(b.slug)}</a>`).join(" · ")}
            · <a href="/lite/boards"><strong>All ${boot.branches.length} boards →</strong></a>
          </p>
        `,
      });
      sendLiteHtml(200, html);
      return true;
    }

    // /lite/boards
    if (sub === "/boards") {
      const [boot, feeds] = await Promise.all([
        store.actions.bootstrap({}, anonCtx),
        store.rssFeeds.list(),
      ]);
      const rssCounts = new Map<string, number>();
      for (const f of feeds) {
        const key = (f.branchSlug || "").toLowerCase();
        if (key) rssCounts.set(key, (rssCounts.get(key) ?? 0) + 1);
      }
      const boards = boot.branches.filter((b) => !b.nsfw);
      const html = renderLiteDocument({
        title: "Boards — Banyan Lite",
        description: "Directory of all Banyan community boards in zero-JS Lite view.",
        canonicalUrl: `${origin}/boards`,
        fullAppPath: "/boards",
        rssHref: "/all.rss",
        jsonHref: "/boards.json",
        bodyHtml: `
          <h1>Boards (${boards.length})</h1>
          <p class="meta">Every public board includes native <a href="/boards.json">.json</a> and <code>.rss</code> feeds.</p>
          <div class="grid" style="margin-top:14px">
            ${boards
              .map((b) => {
                const feedCount = rssCounts.get(b.slug.toLowerCase()) ?? 0;
                return `<div class="card" style="margin:0">
                  <div><strong><a href="/lite/b/${encodeURIComponent(b.slug)}">b/${escHtml(b.slug)}</a></strong> · ${escHtml(b.name)}${feedCount > 0 ? ` <span class="pill" title="${feedCount} live RSS ${feedCount === 1 ? "source" : "sources"}">RSS · ${feedCount}</span>` : ""}</div>
                  ${b.description ? `<div class="meta" style="margin-top:4px">${escHtml(b.description.slice(0, 120))}</div>` : ""}
                  <div class="meta" style="margin-top:6px">
                    ${b.threadCount} ${b.threadCount === 1 ? "post" : "posts"} ·
                    <a href="/b/${encodeURIComponent(b.slug)}.rss">.rss</a> ·
                    <a href="/b/${encodeURIComponent(b.slug)}.json">.json</a>
                  </div>
                </div>`;
              })
              .join("\n")}
          </div>
        `,
      });
      sendLiteHtml(200, html);
      return true;
    }

    // /lite/b/:slug/thread/:id OR /lite/thread/:id
    const liteThreadMatch = sub.match(/^(?:\/b\/[^/]+)?\/(?:thread|p)\/(\d+)$/i);
    if (liteThreadMatch?.[1]) {
      const id = Number(liteThreadMatch[1]);
      const data = await store.actions.getThread({ id }, anonCtx);
      if (!data.thread || data.thread.nsfw || data.thread.removedReason) {
        sendLiteHtml(
          404,
          renderLiteDocument({
            title: "Thread not found — Banyan Lite",
            description: "Thread not found.",
            canonicalUrl: `${origin}${sub}`,
            fullAppPath: sub,
            noindex: true,
            bodyHtml: `<div class="card"><h1>Thread not found</h1><p><a href="/lite">← Back to Front Page</a></p></div>`,
          }),
        );
        return true;
      }
      const t = data.thread;
      const canonicalPath = t.isProfilePost ? `/thread/${t.id}` : `/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`;
      const html = renderLiteDocument({
        title: `${t.title || "Thread"} — Banyan Lite`,
        description: t.body.slice(0, 160) || t.title,
        canonicalUrl: `${origin}${canonicalPath}`,
        fullAppPath: canonicalPath,
        rssHref: `${canonicalPath}.rss`,
        jsonHref: `${canonicalPath}.json`,
        bodyHtml: `
          <p class="meta">
            ${t.isProfilePost ? `<a href="/lite">← Front Page</a>` : `<a href="/lite/b/${encodeURIComponent(t.branchSlug)}">← b/${escHtml(t.branchSlug)}</a>`}
            · <a href="${escHtml(canonicalPath)}">Open in full app to reply or vote →</a>
          </p>
          <article class="card">
            <div class="meta">
              ${t.isProfilePost ? "" : `<a href="/lite/b/${encodeURIComponent(t.branchSlug)}">b/${escHtml(t.branchSlug)}</a> · `}
              @${escHtml(t.author.handle)} · ${t.score} pts · ${escHtml(relTime(t.createdAt))}${t.editedAt ? " · edited" : ""}
              ${t.aiLabeled ? ` · <span class="pill">AI-assisted</span>` : ""}
            </div>
            <h1 style="margin-top:6px">${escHtml(t.title || "Post")}</h1>
            ${t.linkUrl ? `<p><a href="${escHtml(t.linkUrl)}" rel="noreferrer">${escHtml(t.linkUrl)}</a></p>` : ""}
            ${t.body ? `<div class="body">${escHtml(t.body)}</div>` : ""}
            ${t.imageUrl && /^https?:\/\//i.test(t.imageUrl) ? `<p><img src="${escHtml(t.imageUrl)}" alt="${escHtml(t.title)}" style="max-width:100%;border-radius:6px" /></p>` : ""}
          </article>
          <h2>${data.comments.length} ${data.comments.length === 1 ? "Comment" : "Comments"} <span class="meta">(click [−] to collapse — zero JS)</span></h2>
          ${
            data.comments.length === 0
              ? `<p class="meta">No comments yet. <a href="${escHtml(canonicalPath)}">Be the first to reply →</a></p>`
              : renderLiteCommentsTree(data.comments, null)
          }
        `,
      });
      sendLiteHtml(200, html);
      return true;
    }

    // /lite/b/:slug
    const liteBoardMatch = sub.match(/^\/b\/([^/]+)$/i);
    if (liteBoardMatch?.[1]) {
      const slug = safeDecode(liteBoardMatch[1]).toLowerCase();
      const [branchRes, feedRes, allFeeds] = await Promise.all([
        store.actions.getBranch({ slug }, anonCtx),
        store.actions.getFeed({ scope: "branch", branchSlug: slug, sort, limit: 40 }, anonCtx),
        store.rssFeeds.list(),
      ]);
      const rssFeedCount = allFeeds.filter((f) => (f.branchSlug || "").toLowerCase() === slug).length;
      if (!branchRes.branch || branchRes.branch.nsfw) {
        sendLiteHtml(
          404,
          renderLiteDocument({
            title: `b/${slug} not found — Banyan Lite`,
            description: "Board not found.",
            canonicalUrl: `${origin}/b/${encodeURIComponent(slug)}`,
            fullAppPath: `/b/${encodeURIComponent(slug)}`,
            noindex: true,
            bodyHtml: `<div class="card"><h1>b/${escHtml(slug)} not found</h1><p><a href="/lite/boards">Browse boards</a></p></div>`,
          }),
        );
        return true;
      }
      const b = branchRes.branch;
      const publicThreads = feedRes.threads.filter((t) => !t.nsfw && !t.removedReason);
      const html = renderLiteDocument({
        title: `b/${b.slug} (${b.name}) — Banyan Lite`,
        description: b.description || `Discussions in b/${b.slug} on Banyan.`,
        canonicalUrl: `${origin}/b/${encodeURIComponent(b.slug)}`,
        fullAppPath: `/b/${encodeURIComponent(b.slug)}`,
        rssHref: `/b/${encodeURIComponent(b.slug)}.rss`,
        jsonHref: `/b/${encodeURIComponent(b.slug)}.json`,
        noindex: publicThreads.length === 0,
        bodyHtml: `
          <div class="card">
            <div class="meta">b/${escHtml(b.slug)} · ${b.memberCount} ${b.memberCount === 1 ? "member" : "members"} · ${b.threadCount} ${b.threadCount === 1 ? "post" : "posts"}${rssFeedCount > 0 ? ` · <span class="pill">RSS · ${rssFeedCount}</span>` : ""}</div>
            <h1>${escHtml(b.name)}</h1>
            ${b.description ? `<p style="margin:6px 0 0">${escHtml(b.description)}</p>` : ""}
            ${b.rules ? `<p class="meta" style="margin-top:8px"><strong>Rules:</strong> ${escHtml(b.rules)}</p>` : ""}
            ${b.automodRules ? `<details style="margin-top:8px"><summary class="meta" style="cursor:pointer"><strong>Transparent AutoMod rules</strong></summary><pre>${escHtml(b.automodRules)}</pre></details>` : ""}
          </div>
          <div class="tabs">${sortLinks(`/lite/b/${encodeURIComponent(b.slug)}`)}</div>
          ${
            publicThreads.length > 0
              ? publicThreads.map(renderLiteThreadRow).join("\n")
              : `<p class="meta">${rssFeedCount > 0 ? `No user posts yet in b/${escHtml(b.slug)} — <a href="/b/${encodeURIComponent(b.slug)}">open the full app</a> to browse ${rssFeedCount} live RSS news ${rssFeedCount === 1 ? "source" : "sources"} or start a thread.` : `No posts yet in b/${escHtml(b.slug)}. <a href="/b/${encodeURIComponent(b.slug)}">Start a thread →</a>`}</p>`
          }
        `,
      });
      sendLiteHtml(200, html);
      return true;
    }

    // /lite/tag/:tag
    const liteTagMatch = sub.match(/^\/(?:tag|hashtag)\/([^/]+)$/i);
    if (liteTagMatch?.[1]) {
      const tag = safeDecode(liteTagMatch[1]).replace(/^#+/, "").toLowerCase();
      const feed = await store.actions.getFeed({ scope: "open", hashtag: tag, sort, limit: 40 }, anonCtx);
      const posts = feed.threads.filter((t) => !t.nsfw && !t.removedReason);
      const html = renderLiteDocument({
        title: `#${tag} — Banyan Lite`,
        description: `Posts tagged #${tag} on Banyan.`,
        canonicalUrl: `${origin}/tag/${encodeURIComponent(tag)}`,
        fullAppPath: `/tag/${encodeURIComponent(tag)}`,
        jsonHref: `/tag/${encodeURIComponent(tag)}.json`,
        noindex: posts.length === 0,
        bodyHtml: `
          <h1>#${escHtml(tag)}</h1>
          ${posts.length > 0 ? posts.map(renderLiteThreadRow).join("\n") : `<p class="meta">No posts tagged #${escHtml(tag)} yet.</p>`}
        `,
      });
      sendLiteHtml(200, html);
      return true;
    }
  }

  return false;
}

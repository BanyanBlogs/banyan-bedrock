import type { BanyanStore, SessionContext } from "./store/types.js";

function escHtml(str: string | null | undefined): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonInline(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function summarize(text: string | null | undefined, max = 180): string {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return iso;
  }
}

function shellHtml(navLinks: string, bodyHtml: string): string {
  return `<div class="min-h-screen bg-[var(--bg)] text-[var(--text)]">
  <header class="border-b border-[var(--border)] bg-[var(--surface)]">
    <div class="mx-auto flex h-14 max-w-4xl items-center justify-between gap-3 px-4">
      <a href="/" class="font-serif-display text-xl font-bold tracking-tight text-[var(--text)]">Banyan</a>
      <nav aria-label="Primary" class="flex items-center gap-4 text-sm font-semibold text-[var(--dim)]">
        <a href="/" class="hover:text-[var(--accent)]">Home</a>
        <a href="/boards" class="hover:text-[var(--accent)]">Boards</a>
        <a href="/lite" class="hover:text-[var(--accent)]">Lite</a>
        <a href="/search" class="hover:text-[var(--accent)]">Search</a>
        <a href="/about" class="hover:text-[var(--accent)]">About</a>
        ${navLinks}
      </nav>
    </div>
  </header>
  <main class="mx-auto max-w-4xl px-4 py-6">${bodyHtml}</main>
</div>`;
}

function injectPage({
  templateHtml,
  title,
  description,
  canonicalUrl,
  ogType = "website",
  ogImage = null,
  rssHref = null,
  rssTitle = null,
  extraLinks = [],
  jsonLd = [],
  initialQueries = null,
  noindex = false,
  noindexContent = "noindex, nofollow",
  bodyHtml,
}: {
  templateHtml: string;
  title: string;
  description: string;
  canonicalUrl: string;
  ogType?: "website" | "article";
  ogImage?: string | null;
  rssHref?: string | null;
  rssTitle?: string | null;
  extraLinks?: string[];
  jsonLd?: Record<string, unknown>[];
  initialQueries?: Array<{ queryKey: unknown[]; data: unknown }> | null;
  noindex?: boolean;
  noindexContent?: string;
  bodyHtml: string;
}): string {
  let defaultOgImage: string | null = null;
  try {
    defaultOgImage = `${new URL(canonicalUrl).origin}/logo-light.png`;
  } catch {
    defaultOgImage = null;
  }
  const effectiveOgImage = ogImage || defaultOgImage;
  const headExtras = [
    `<meta name="description" content="${escHtml(description)}" />`,
    `<link rel="canonical" href="${escHtml(canonicalUrl)}" />`,
    noindex ? `<meta name="robots" content="${escHtml(noindexContent)}" />` : "",
    `<meta property="og:site_name" content="Banyan" />`,
    `<meta property="og:type" content="${ogType}" />`,
    `<meta property="og:title" content="${escHtml(title)}" />`,
    `<meta property="og:description" content="${escHtml(description)}" />`,
    `<meta property="og:url" content="${escHtml(canonicalUrl)}" />`,
    effectiveOgImage ? `<meta property="og:image" content="${escHtml(effectiveOgImage)}" />` : "",
    `<meta name="twitter:card" content="${effectiveOgImage ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${escHtml(title)}" />`,
    `<meta name="twitter:description" content="${escHtml(description)}" />`,
    effectiveOgImage ? `<meta name="twitter:image" content="${escHtml(effectiveOgImage)}" />` : "",
    rssHref
      ? `<link rel="alternate" type="application/rss+xml" title="${escHtml(rssTitle || "Board RSS")}" href="${escHtml(rssHref)}" />`
      : "",
    ...extraLinks,
    ...jsonLd.map(
      (schema) => `<script type="application/ld+json">${safeJsonInline(schema)}</script>`,
    ),
    initialQueries && initialQueries.length > 0
      ? `<script>window.__INITIAL_DATA__=${safeJsonInline({ queries: initialQueries })};</script>`
      : "",
  ]
    .filter(Boolean)
    .join("\n    ");

  let html = templateHtml.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escHtml(title)}</title>`);
  html = html.replace(/<\/head>/i, `    ${headExtras}\n  </head>`);
  html = html.replace(/<div id="root"><\/div>/i, `<div id="root">${bodyHtml}</div>`);
  return html;
}

export type SsrResult = {
  status: number;
  html: string;
  noindex?: boolean;
  noindexHeader?: string;
};

const KNOWN_APP_PAGES = new Set([
  "/search",
  "/saved",
  "/drafts",
  "/history",
  "/inbox",
  "/mod",
  "/moderation",
  "/settings",
]);

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export async function renderPageHtml({
  templateHtml,
  pathname,
  origin,
  store,
  sessionProfileId,
}: {
  templateHtml: string;
  pathname: string;
  origin: string;
  store: BanyanStore;
  sessionProfileId: number | null;
}): Promise<SsrResult> {
  const clean = (pathname || "/").replace(/\/+$/, "") || "/";
  const ctx: SessionContext = { profileId: sessionProfileId, sessionTokenHash: null };

  // 1. Individual post page: /b/:slug/thread/:id OR /thread/:id OR /p/:id
  const boardThreadMatch = clean.match(/^\/b\/([^/]+)\/thread\/(\d+)$/i);
  const directThreadMatch = clean.match(/^\/(?:thread|p)\/(\d+)$/i);
  const threadId = boardThreadMatch?.[2]
    ? Number(boardThreadMatch[2])
    : directThreadMatch?.[1]
      ? Number(directThreadMatch[1])
      : null;

  if (threadId !== null && Number.isInteger(threadId) && threadId > 0) {
    const [boot, data] = await Promise.all([
      store.actions.bootstrap({}, ctx),
      store.actions.getThread({ id: threadId }, ctx),
    ]);
    if (!data.thread) {
      return {
        status: 404,
        noindex: true,
        html: injectPage({
          templateHtml,
          title: "Post not found — Banyan",
          description: "That post does not exist or is no longer available.",
          canonicalUrl: `${origin}${clean}`,
          noindex: true,
          bodyHtml: shellHtml(
            "",
            `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
              <h1 class="font-serif-display text-2xl font-bold">Post not found</h1>
              <p class="mt-2 text-sm text-[var(--dim)]">This post doesn't exist or isn't publicly available.</p>
              <p class="mt-4"><a href="/boards" class="font-semibold text-[var(--accent)] hover:underline">Browse boards</a></p>
            </article>`,
          ),
        }),
      };
    }

    const t = data.thread;
    const canonicalPath = t.isProfilePost ? `/thread/${t.id}` : `/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`;
    const canonicalUrl = `${origin}${canonicalPath}`;
    const where = t.isProfilePost ? `@${t.author.handle}` : `b/${t.branchSlug}`;
    const title = `${t.title || "Post"} — ${where} — Banyan`;
    const isRestricted = Boolean(t.nsfw || t.removedReason);
    const description = isRestricted
      ? `Discussion in ${where} on Banyan.`
      : summarize(t.body || `${t.title} — Posted by @${t.author.handle} in ${where} (${t.commentCount} comments).`);
    const ogImage = !isRestricted && t.imageUrl && /^https?:\/\//i.test(t.imageUrl) ? t.imageUrl : null;

    const backLink = t.isProfilePost
      ? `<a href="/u/${encodeURIComponent(t.author.handle)}" class="text-sm font-semibold text-[var(--accent)] hover:underline">← @${escHtml(t.author.handle)}</a>`
      : `<a href="/b/${encodeURIComponent(t.branchSlug)}" class="text-sm font-semibold text-[var(--accent)] hover:underline">← b/${escHtml(t.branchSlug)}</a>`;

    const publicComments = data.comments.filter((c) => !c.removedReason);
    const commentsHtml = isRestricted
      ? ""
      : data.comments.length === 0
        ? `<p class="mt-4 text-sm text-[var(--dim)]">No comments yet.</p>`
        : `<section class="mt-6 space-y-3">
            <h2 class="text-sm font-bold uppercase tracking-wider text-[var(--dim)]">${data.comments.length} ${data.comments.length === 1 ? "Comment" : "Comments"}</h2>
            ${data.comments
              .map(
                (c) => `<article id="comment-${c.id}" class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <p class="text-xs text-[var(--dim)]">
                    <a href="/u/${encodeURIComponent(c.author.handle)}" class="font-semibold text-[var(--text)] hover:underline">@${escHtml(c.author.handle)}</a>
                    · ${escHtml(formatDate(c.createdAt))} · ${c.score} pts${c.aiLabeled ? " · AI-assisted" : ""}
                  </p>
                  <p class="mt-1.5 whitespace-pre-wrap text-sm">${c.removedReason ? "<em>Removed by a moderator</em>" : escHtml(c.body)}</p>
                </article>`,
              )
              .join("\n")}
          </section>`;

    const bodyHtml = shellHtml(
      "",
      `<div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          ${backLink}
          <span class="text-xs text-[var(--dim)]">
            <a href="/lite${escHtml(canonicalPath)}" class="hover:underline">Lite</a> ·
            <a href="${escHtml(canonicalPath)}.rss" class="hover:underline">.rss</a> ·
            <a href="${escHtml(canonicalPath)}.json" class="hover:underline">.json</a>
          </span>
        </div>
        <article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <p class="text-xs text-[var(--dim)]">
            ${t.isProfilePost ? "" : `<a href="/b/${encodeURIComponent(t.branchSlug)}" class="font-semibold text-[var(--accent)] hover:underline">b/${escHtml(t.branchSlug)}</a> · `}
            <a href="/u/${encodeURIComponent(t.author.handle)}" class="hover:underline">@${escHtml(t.author.handle)}</a>
            · ${escHtml(formatDate(t.createdAt))} · ${t.score} pts${t.aiLabeled ? " · AI-assisted" : ""}
          </p>
          <h1 class="mt-2 font-serif-display text-2xl font-bold">${escHtml(t.title || "Post")}</h1>
          ${
            t.nsfw
              ? `<p class="mt-3 text-sm text-[var(--dim)]">This post is unavailable.</p>`
              : `${t.body ? `<div class="mt-3 whitespace-pre-wrap text-sm leading-relaxed">${escHtml(t.body)}</div>` : ""}
                 ${t.linkUrl ? `<p class="mt-3 text-sm"><a href="${escHtml(t.linkUrl)}" rel="noreferrer" class="text-[var(--accent)] hover:underline">${escHtml(t.linkUrl)}</a></p>` : ""}
                 ${t.imageUrl && /^https?:\/\//i.test(t.imageUrl) ? `<img src="${escHtml(t.imageUrl)}" alt="${escHtml(t.title)}" class="mt-3 max-h-[480px] rounded-lg object-cover" />` : ""}`
          }
        </article>
        ${commentsHtml}
      </div>`,
    );

    const jsonLd: Record<string, unknown>[] = [];
    if (!isRestricted && !t.isProfilePost) {
      const authorNode: Record<string, unknown> = {
        "@type": "Person",
        name: t.author.name || `@${t.author.handle}`,
        alternateName: `@${t.author.handle}`,
      };
      if (!t.author.hideFromSearch) {
        authorNode.url = `${origin}/u/${encodeURIComponent(t.author.handle)}`;
      }
      const discussionSchema: Record<string, unknown> = {
        "@context": "https://schema.org",
        "@type": "DiscussionForumPosting",
        "@id": canonicalUrl,
        url: canonicalUrl,
        headline: t.title || summarize(t.body, 110),
        text: t.body || t.title,
        datePublished: t.createdAt,
        ...(t.editedAt ? { dateModified: t.editedAt } : {}),
        author: authorNode,
        isPartOf: {
          "@type": "WebPage",
          name: `b/${t.branchSlug} — ${t.branchName}`,
          url: `${origin}/b/${encodeURIComponent(t.branchSlug)}`,
        },
        interactionStatistic: [
          {
            "@type": "InteractionCounter",
            interactionType: "https://schema.org/LikeAction",
            userInteractionCount: Math.max(0, t.score),
          },
          {
            "@type": "InteractionCounter",
            interactionType: "https://schema.org/CommentAction",
            userInteractionCount: publicComments.length,
          },
        ],
      };
      if (t.linkUrl) {
        discussionSchema.sharedContent = {
          "@type": "WebPage",
          url: t.linkUrl,
        };
      }
      if (ogImage) {
        discussionSchema.image = ogImage;
      }
      if (publicComments.length > 0) {
        discussionSchema.comment = publicComments.slice(0, 50).map((c) => {
          const cAuthor: Record<string, unknown> = {
            "@type": "Person",
            name: c.author.name || `@${c.author.handle}`,
            alternateName: `@${c.author.handle}`,
          };
          if (!c.author.hideFromSearch) {
            cAuthor.url = `${origin}/u/${encodeURIComponent(c.author.handle)}`;
          }
          return {
            "@type": "Comment",
            "@id": `${canonicalUrl}#comment-${c.id}`,
            url: `${canonicalUrl}#comment-${c.id}`,
            text: c.body,
            datePublished: c.createdAt,
            ...(c.editedAt ? { dateModified: c.editedAt } : {}),
            author: cAuthor,
            interactionStatistic: {
              "@type": "InteractionCounter",
              interactionType: "https://schema.org/LikeAction",
              userInteractionCount: Math.max(0, c.score),
            },
          };
        });
      }
      jsonLd.push(discussionSchema);
      jsonLd.push({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Boards", item: `${origin}/boards` },
          { "@type": "ListItem", position: 2, name: `b/${t.branchSlug}`, item: `${origin}/b/${encodeURIComponent(t.branchSlug)}` },
          { "@type": "ListItem", position: 3, name: t.title || "Post", item: canonicalUrl },
        ],
      });
    }

    return {
      status: 200,
      noindex: t.isProfilePost || isRestricted,
      html: injectPage({
        templateHtml,
        title,
        description,
        canonicalUrl,
        ogType: "article",
        ogImage,
        rssHref: t.isProfilePost ? null : `${canonicalPath}.rss`,
        rssTitle: t.isProfilePost ? null : `${t.title || "Thread"} — RSS`,
        extraLinks: t.isProfilePost
          ? []
          : [
              `<link rel="alternate" type="application/rss+xml" title="Banyan — b/${escHtml(t.branchSlug)}" href="/api/rss/board/${encodeURIComponent(t.branchSlug)}.xml" />`,
              `<link rel="alternate" type="application/json" title="Thread JSON" href="${escHtml(canonicalPath)}.json" />`,
            ],
        jsonLd,
        initialQueries: [
          { queryKey: ["bootstrap"], data: boot },
          { queryKey: ["thread", threadId], data },
        ],
        noindex: t.isProfilePost || isRestricted,
        bodyHtml,
      }),
    };
  }

  // 2. Community / board page: /b/:slug
  const branchMatch = clean.match(/^\/b\/([^/]+)$/i);
  if (branchMatch?.[1]) {
    const slug = safeDecode(branchMatch[1]).toLowerCase();
    const [boot, branchData, feedData] = await Promise.all([
      store.actions.bootstrap({}, ctx),
      store.actions.getBranch({ slug }, ctx),
      store.actions.getFeed({ scope: "branch", branchSlug: slug, sort: "hot", limit: 30 }, ctx),
    ]);

    if (!branchData.branch) {
      return {
        status: 404,
        noindex: true,
        html: injectPage({
          templateHtml,
          title: `b/${slug} not found — Banyan`,
          description: `The community b/${slug} does not exist on Banyan.`,
          canonicalUrl: `${origin}/b/${encodeURIComponent(slug)}`,
          noindex: true,
          bodyHtml: shellHtml(
            "",
            `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
              <h1 class="font-serif-display text-2xl font-bold">b/${escHtml(slug)} doesn't exist</h1>
              <p class="mt-2 text-sm text-[var(--dim)]">We couldn't find that community board.</p>
              <p class="mt-4"><a href="/boards" class="font-semibold text-[var(--accent)] hover:underline">Browse all boards</a></p>
            </article>`,
          ),
        }),
      };
    }

    const b = branchData.branch;
    const publicThreads = feedData.threads.filter((t) => !t.removedReason && !t.nsfw);
    const title = `b/${b.slug} (${b.name}) — Banyan`;
    const description = summarize(b.description || `Discussions in b/${b.slug} on Banyan.`);
    const isThinEmptyBoard = !b.nsfw && publicThreads.length === 0;
    const threadsHtml =
      b.nsfw
        ? `<p class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">This board is unavailable.</p>`
        : publicThreads.length === 0
          ? `<p class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">No posts yet in b/${escHtml(b.slug)}.</p>`
          : publicThreads
              .map(
                (t) => `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <p class="text-xs text-[var(--dim)]">
                    <a href="/u/${encodeURIComponent(t.author.handle)}" class="hover:underline">@${escHtml(t.author.handle)}</a>
                    · ${escHtml(formatDate(t.createdAt))} · ${t.score} pts · ${t.commentCount} ${t.commentCount === 1 ? "comment" : "comments"}
                  </p>
                  <h2 class="mt-1 text-lg font-bold">
                    <a href="/b/${encodeURIComponent(b.slug)}/thread/${t.id}" class="hover:text-[var(--accent)] hover:underline">${escHtml(t.title)}</a>
                  </h2>
                  ${t.body ? `<p class="mt-1 text-sm text-[var(--dim)]">${escHtml(summarize(t.body, 200))}</p>` : ""}
                </article>`,
              )
              .join("\n");

    const bodyHtml = shellHtml(
      "",
      `<div class="space-y-4">
        <header class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <p class="text-xs font-semibold text-[var(--accent)]">b/${escHtml(b.slug)}</p>
          <h1 class="mt-1 font-serif-display text-2xl font-bold">${escHtml(b.name)}</h1>
          ${b.description ? `<p class="mt-1.5 text-sm text-[var(--dim)]">${escHtml(b.description)}</p>` : ""}
          ${b.rules ? `<p class="mt-3 text-xs text-[var(--dim)]"><strong>Rules:</strong> ${escHtml(b.rules)}</p>` : ""}
          <p class="mt-3 text-xs text-[var(--dim)]">
            ${b.memberCount} ${b.memberCount === 1 ? "member" : "members"} · ${b.threadCount} ${b.threadCount === 1 ? "post" : "posts"} ·
            <a href="/api/rss/board/${encodeURIComponent(b.slug)}.xml" class="font-semibold text-[var(--accent)] hover:underline">RSS Feed</a> ·
            <a href="/b/${encodeURIComponent(b.slug)}.rss" class="hover:underline">.rss</a> ·
            <a href="/b/${encodeURIComponent(b.slug)}.json" class="hover:underline">.json</a> ·
            <a href="/lite/b/${encodeURIComponent(b.slug)}" class="hover:underline">Lite</a>
          </p>
        </header>
        <section class="space-y-3">${threadsHtml}</section>
      </div>`,
    );

    const jsonLd: Record<string, unknown>[] = b.nsfw
      ? []
      : [
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Boards", item: `${origin}/boards` },
              { "@type": "ListItem", position: 2, name: `b/${b.slug}`, item: `${origin}/b/${encodeURIComponent(b.slug)}` },
            ],
          },
        ];

    return {
      status: 200,
      noindex: b.nsfw || isThinEmptyBoard,
      noindexHeader: isThinEmptyBoard ? "noindex, follow" : "noindex, nofollow",
      html: injectPage({
        templateHtml,
        title,
        description,
        canonicalUrl: `${origin}/b/${encodeURIComponent(b.slug)}`,
        rssHref: `/api/rss/board/${encodeURIComponent(b.slug)}.xml`,
        rssTitle: `Banyan — b/${b.slug} (${b.name})`,
        extraLinks: [
          `<link rel="alternate" type="application/rss+xml" title="b/${escHtml(b.slug)} (.rss)" href="/b/${encodeURIComponent(b.slug)}.rss" />`,
          `<link rel="alternate" type="application/json" title="b/${escHtml(b.slug)} (.json)" href="/b/${encodeURIComponent(b.slug)}.json" />`,
        ],
        jsonLd,
        initialQueries: [
          { queryKey: ["bootstrap"], data: boot },
          { queryKey: ["branch", slug], data: branchData },
        ],
        noindex: b.nsfw || isThinEmptyBoard,
        noindexContent: isThinEmptyBoard ? "noindex, follow" : "noindex, nofollow",
        bodyHtml,
      }),
    };
  }

  // 3. Home (/) and Boards directory (/boards)
  if (clean === "/" || clean === "/boards" || clean === "/communities") {
    const [boot, feed] = await Promise.all([
      store.actions.bootstrap({}, ctx),
      clean === "/"
        ? store.actions.getFeed({ scope: "open", sort: "hot", limit: 25 }, ctx)
        : Promise.resolve({ threads: [], joinedCount: 0 }),
    ]);

    const isBoardsDir = clean !== "/";
    // Keep homepage SSR crisp & fast by surfacing active/top 24 boards on / (full directory stays on /boards)
    const renderedBranches = isBoardsDir
      ? boot.branches
      : boot.branches
          .slice()
          .sort((a, b) => b.threadCount - a.threadCount || b.memberCount - a.memberCount)
          .slice(0, 24);

    const boardsHtml = renderedBranches
      .map(
        (b) => `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 class="text-base font-bold">
            <a href="/b/${encodeURIComponent(b.slug)}" class="hover:text-[var(--accent)] hover:underline">${escHtml(b.name)}</a>
          </h2>
          <p class="text-xs font-semibold text-[var(--accent)]">b/${escHtml(b.slug)}</p>
          ${b.description ? `<p class="mt-1 text-sm text-[var(--dim)]">${escHtml(b.description)}</p>` : ""}
        </article>`,
      )
      .join("\n");

    const threadsHtml = feed.threads
      .filter((t) => !t.removedReason && !t.nsfw && !t.isProfilePost)
      .map(
        (t) => `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <p class="text-xs text-[var(--dim)]">
            <a href="/b/${encodeURIComponent(t.branchSlug)}" class="font-semibold text-[var(--accent)] hover:underline">b/${escHtml(t.branchSlug)}</a>
            · @${escHtml(t.author.handle)} · ${escHtml(formatDate(t.createdAt))} · ${t.commentCount} ${t.commentCount === 1 ? "comment" : "comments"}
          </p>
          <h2 class="mt-1 text-lg font-bold">
            <a href="/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}" class="hover:text-[var(--accent)] hover:underline">${escHtml(t.title)}</a>
          </h2>
        </article>`,
      )
      .join("\n");

    return {
      status: 200,
      html: injectPage({
        templateHtml,
        title: isBoardsDir ? "Boards — Banyan" : "Banyan — the home of knowledge",
        description: isBoardsDir
          ? "Explore community topic boards on Banyan — the home of knowledge."
          : "Banyan — the home of knowledge. Open-web discussions with native RSS, public JSON, Lite view, and transparent moderation.",
        canonicalUrl: `${origin}${isBoardsDir ? "/boards" : "/"}`,
        extraLinks: [
          `<link rel="alternate" type="application/json" title="Banyan JSON Feed" href="${isBoardsDir ? "/boards.json" : "/all.json"}" />`,
        ],
        initialQueries: isBoardsDir
          ? [{ queryKey: ["bootstrap"], data: boot }]
          : [
              { queryKey: ["bootstrap"], data: boot },
              { queryKey: ["feed", "open", "hot"], data: feed },
            ],
        bodyHtml: shellHtml(
          "",
          isBoardsDir
            ? `<div class="space-y-4"><h1 class="font-serif-display text-2xl font-bold">Boards</h1><div class="grid gap-3 sm:grid-cols-2">${boardsHtml}</div></div>`
            : `<div class="space-y-6">
                <section class="space-y-3">
                  <h1 class="font-serif-display text-2xl font-bold">Latest Discussions</h1>
                  ${threadsHtml || `<p class="text-sm text-[var(--dim)]">Explore a board below to start a discussion.</p>`}
                </section>
                <section class="space-y-3">
                  <div class="flex items-center justify-between">
                    <h2 class="font-serif-display text-xl font-bold">Featured Boards</h2>
                    <a href="/boards" class="text-sm font-semibold text-[var(--accent)] hover:underline">All ${boot.branches.length} boards →</a>
                  </div>
                  <div class="grid gap-3 sm:grid-cols-2">${boardsHtml}</div>
                </section>
              </div>`,
        ),
      }),
    };
  }

  // 4. Tag page: /tag/:tag
  const tagMatch = clean.match(/^\/(?:tag|hashtag)\/([^/]+)$/i);
  if (tagMatch?.[1]) {
    const tag = safeDecode(tagMatch[1]).replace(/^#+/, "").toLowerCase();
    const compactTag = tag.replace(/[^a-z0-9]/g, "");
    const [feed, exactBranch, compactBranch] = await Promise.all([
      store.actions.getFeed({ scope: "open", hashtag: tag, sort: "new", limit: 25 }, ctx),
      store.actions.getBranch({ slug: tag }, ctx),
      compactTag && compactTag !== tag ? store.actions.getBranch({ slug: compactTag }, ctx) : Promise.resolve({ branch: null, modLog: [] }),
    ]);
    const matched = exactBranch.branch && !exactBranch.branch.nsfw
      ? exactBranch.branch
      : compactBranch.branch && !compactBranch.branch.nsfw
        ? compactBranch.branch
        : null;
    const posts = feed.threads.filter((t) => !t.removedReason && !t.nsfw);
    const boardBannerHtml = matched
      ? `<div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div>
            <p class="text-sm font-bold">b/${escHtml(matched.slug)} <span class="font-normal text-[var(--dim)]">· ${escHtml(matched.name)}</span></p>
            ${matched.description ? `<p class="mt-1 text-xs text-[var(--dim)]">${escHtml(matched.description)}</p>` : ""}
          </div>
          <a href="/b/${encodeURIComponent(matched.slug)}" class="rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--on-accent)]">Go to b/${escHtml(matched.slug)} →</a>
        </div>`
      : "";
    const isEmptyTag = posts.length === 0;
    return {
      status: 200,
      noindex: isEmptyTag,
      noindexHeader: "noindex, follow",
      html: injectPage({
        templateHtml,
        title: `#${tag} — Banyan`,
        description: matched
          ? `Posts tagged #${tag} and the b/${matched.slug} community on Banyan.`
          : `Posts tagged #${tag} on Banyan.`,
        canonicalUrl: `${origin}/tag/${encodeURIComponent(tag)}`,
        noindex: isEmptyTag,
        noindexContent: "noindex, follow",
        bodyHtml: shellHtml(
          "",
          `<div class="space-y-4">
            <h1 class="font-serif-display text-2xl font-bold">#${escHtml(tag)}</h1>
            ${boardBannerHtml}
            ${posts.length === 0
              ? `<p class="text-sm text-[var(--dim)]">No posts tagged #${escHtml(tag)} yet.</p>`
              : posts
                  .map((t) => {
                    const href = t.isProfilePost ? `/thread/${t.id}` : `/b/${encodeURIComponent(t.branchSlug)}/thread/${t.id}`;
                    return `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                      <h2 class="text-lg font-bold"><a href="${href}" class="hover:text-[var(--accent)] hover:underline">${escHtml(t.title)}</a></h2>
                    </article>`;
                  })
                  .join("\n")}
          </div>`,
        ),
      }),
    };
  }

  // 5. Profile page: /u/:handle (respects user's hideFromSearch setting — defaults to noindex for privacy!)
  const profileMatch = clean.match(/^\/(?:u\/|profile\/|@)([^/]+)$/i);
  if (profileMatch?.[1]) {
    const handle = safeDecode(profileMatch[1]).replace(/^@/, "").toLowerCase();
    const prof = await store.actions.getProfile({ handle }, ctx);
    const shouldNoindex = !prof.profile || Boolean(prof.profile.hideFromSearch);
    const profileJsonLd: Record<string, unknown>[] =
      prof.profile && !shouldNoindex
        ? [
            {
              "@context": "https://schema.org",
              "@type": "ProfilePage",
              dateCreated: prof.profile.createdAt,
              mainEntity: {
                "@type": "Person",
                name: prof.profile.name,
                alternateName: `@${prof.profile.handle}`,
                description: prof.profile.bio || undefined,
                url: `${origin}/u/${encodeURIComponent(prof.profile.handle)}`,
              },
            },
          ]
        : [];
    return {
      status: prof.profile ? 200 : 404,
      noindex: shouldNoindex,
      noindexHeader: "noindex, nofollow",
      html: injectPage({
        templateHtml,
        title: prof.profile ? `@${prof.profile.handle} — Banyan` : `@${handle} not found — Banyan`,
        description: prof.profile ? `Profile of @${prof.profile.handle} on Banyan.` : "Profile not found.",
        canonicalUrl: `${origin}/u/${encodeURIComponent(handle)}`,
        noindex: shouldNoindex,
        noindexContent: "noindex, nofollow",
        jsonLd: profileJsonLd,
        bodyHtml: shellHtml(
          "",
          prof.profile
            ? `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
                <h1 class="font-serif-display text-2xl font-bold">${escHtml(prof.profile.name)}</h1>
                <p class="text-sm text-[var(--dim)]">@${escHtml(prof.profile.handle)}</p>
                ${prof.profile.bio ? `<p class="mt-2 text-sm">${escHtml(prof.profile.bio)}</p>` : ""}
              </article>`
            : `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
                <h1 class="font-serif-display text-2xl font-bold">Profile not found</h1>
              </article>`,
        ),
      }),
    };
  }

  // 6. About / Privacy / Terms
  if (clean === "/about" || clean === "/privacy" || clean === "/terms") {
    return {
      status: 200,
      html: injectPage({
        templateHtml,
        title: "About, Open Web Promise, Privacy & Terms — Banyan",
        description: "About Banyan — open-web discussions with native RSS, public JSON, zero-JS Lite view, ActivityPub, and transparent AutoMod.",
        canonicalUrl: `${origin}/about`,
        bodyHtml: shellHtml(
          "",
          `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-3">
            <h1 class="font-serif-display text-2xl font-bold">About Banyan</h1>
            <p class="text-sm">Banyan is an open-source, open-web discussion platform: zero login walls, built-in <a href="/all.rss" class="text-[var(--accent)] underline">.rss</a> feeds, public read-only <a href="/all.json" class="text-[var(--accent)] underline">.json</a> endpoints, a permanent zero-JS <a href="/lite" class="text-[var(--accent)] underline">/lite</a> view, ActivityPub board federation, and plain-text AutoMod rules.</p>
          </article>`,
        ),
      }),
    };
  }

  // 7. Known interactive app routes (/search, /history, /saved, /drafts, /inbox, /mod, /settings)
  if (KNOWN_APP_PAGES.has(clean.toLowerCase())) {
    const label = clean.slice(1).replace(/^./, (c) => c.toUpperCase());
    return {
      status: 200,
      noindex: true,
      html: injectPage({
        templateHtml,
        title: `${label} — Banyan`,
        description: `${label} on Banyan.`,
        canonicalUrl: `${origin}${clean}`,
        noindex: true,
        bodyHtml: shellHtml("", `<p class="py-10 text-center text-sm text-[var(--dim)]">Loading ${escHtml(label)}…</p>`),
      }),
    };
  }

  // 8. Unknown path -> true HTTP 404
  return {
    status: 404,
    noindex: true,
    html: injectPage({
      templateHtml,
      title: "Page not found — Banyan",
      description: "The requested page was not found on Banyan.",
      canonicalUrl: `${origin}${clean}`,
      noindex: true,
      bodyHtml: shellHtml(
        "",
        `<article class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
          <h1 class="font-serif-display text-2xl font-bold">Page not found</h1>
          <p class="mt-2 text-sm text-[var(--dim)]">That URL doesn't match any board or post on Banyan.</p>
          <p class="mt-4"><a href="/" class="font-semibold text-[var(--accent)] hover:underline">Go home</a></p>
        </article>`,
      ),
    }),
  };
}

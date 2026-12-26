import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Info, Rss, Sparkles } from "lucide-react";
import { api } from "../api";
import { readRecentInterestTags, readRecentlyVisitedBoards } from "../app/history";
import { errMsg, type Ctx, type Sort } from "../app/shared";
import { EmptyState, SortBar } from "../components/ui";
import { QuickPostBox, ThreadCard } from "../components/thread";
import { RssSection } from "../components/rss";

export type FeedScope = "home" | "open" | "for_you" | "following" | "news";

export function FeedView({ ctx, scope, setScope, sort, setSort }: {
  ctx: Ctx; scope: FeedScope; setScope: (s: FeedScope) => void;
  sort: Sort; setSort: (s: Sort) => void;
}) {
  const [showRankInfo, setShowRankInfo] = useState(false);
  const [recentBoards, setRecentBoards] = useState<string[]>(() =>
    readRecentlyVisitedBoards(8).map((v) => v.slug),
  );
  const [recentTags, setRecentTags] = useState<string[]>(() => readRecentInterestTags(8));

  useEffect(() => {
    const sync = () => {
      setRecentBoards(readRecentlyVisitedBoards(8).map((v) => v.slug));
      setRecentTags(readRecentInterestTags(8));
    };
    window.addEventListener("banyan:history", sync);
    return () => window.removeEventListener("banyan:history", sync);
  }, []);

  const hasNews = ctx.branches.some((b) => b.slug === "news");
  const isNews = scope === "news" && hasNews;
  const isForYou = scope === "for_you";

  const feed = useQuery({
    queryKey: [
      "feed",
      isNews ? "news" : scope,
      isForYou ? "for_you" : sort,
      ...(isForYou ? [recentBoards.join(","), recentTags.join(","), ctx.me?.id ?? 0] : []),
    ],
    queryFn: () =>
      isNews
        ? api.getFeed({ scope: "branch", branchSlug: "news", sort, limit: 60 })
        : isForYou
          ? api.getFeed({ scope: "for_you", recentBoards, recentTags, limit: 60 })
          : api.getFeed({ scope: scope === "news" ? "open" : scope, sort, limit: 60 }),
  });

  const joined = ctx.branches.filter((b) => b.joined);
  const showJoined = !!ctx.me && joined.length > 0;
  useEffect(() => {
    if (!showJoined && scope === "home") setScope("open");
    if (!ctx.me && scope === "following") setScope("open");
    if (!hasNews && scope === "news") setScope("open");
  }, [showJoined, ctx.me, hasNews, scope, setScope]);

  const tabs: { id: FeedScope; label: string; icon?: boolean }[] = [
    { id: "open", label: "All posts" },
    { id: "for_you", label: "For You", icon: true },
    ...(ctx.me ? [{ id: "following" as const, label: "Following" }] : []),
    ...(showJoined ? [{ id: "home" as const, label: "Joined" }] : []),
    ...(hasNews ? [{ id: "news" as const, label: "News" }] : []),
  ];

  const visibleThreads = feed.data?.threads.filter((t) => !t.nsfw) ?? [];

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Show posts">
          {tabs.map((t) => (
            <button key={t.id} type="button" onClick={() => setScope(t.id)} aria-pressed={scope === t.id}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${scope === t.id ? "bg-[var(--surface)] text-[var(--text)] shadow-xs ring-1 ring-[var(--border)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
              {t.icon && <Sparkles size={13} aria-hidden className={scope === t.id ? "text-[var(--accent)]" : ""} />}
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <a href={isNews ? "/b/news.rss" : "/all.rss"} target="_blank" rel="noreferrer"
            title={isNews ? "Subscribe to b/news RSS" : "Subscribe to Banyan RSS"}
            aria-label={isNews ? "Subscribe to b/news RSS" : "Subscribe to Banyan RSS"}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs font-semibold text-[var(--dim)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--accent)]">
            <Rss size={13} aria-hidden /> <span className="hidden sm:inline">RSS</span>
          </a>
          {isForYou ? (
            <button
              type="button"
              onClick={() => setShowRankInfo((v) => !v)}
              aria-expanded={showRankInfo}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${showRankInfo ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
              <Info size={13} aria-hidden />
              <span>How this ranks</span>
            </button>
          ) : (
            <SortBar sort={sort} setSort={setSort} />
          )}
        </div>
      </div>

      {isForYou && (
        <div className="mt-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--dim)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Sparkles size={13} aria-hidden className="shrink-0 text-[var(--accent)]" />
              Opt-in transparent feed — every post shows why it&apos;s here.
            </span>
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={() => setShowRankInfo((v) => !v)} className="font-semibold text-[var(--accent)] hover:underline">
                {showRankInfo ? "Hide formula" : "See formula"}
              </button>
              <button type="button" onClick={() => ctx.go({ kind: "history" })} className="font-semibold hover:text-[var(--text)] hover:underline">
                Manage history
              </button>
            </div>
          </div>
          {showRankInfo && (
            <div className="mt-2 space-y-1.5 border-t border-[var(--border)]/70 pt-2 leading-relaxed">
              <p>
                Banyan ranks <strong>For You</strong> with a simple, inspectable score instead of a black-box engagement trap:
                {ctx.me
                  ? " people you follow, boards you joined, posts you upvote/save, recently visited boards & #tags, discussion depth, and a gentle lift for new voices."
                  : " boards & #tags you recently visited in this browser, discussion depth, and a gentle lift for new voices. Sign in to add your joined boards and follows."}
              </p>
              <p>
                <strong>Diversity decay</strong> prevents any single author or noisy board from flooding consecutive slots, and there are zero ad-adjacency boosts or 48-hour cutoffs.
              </p>
            </div>
          )}
        </div>
      )}

      {!isNews && <QuickPostBox ctx={ctx} />}

      <div className="mt-3 space-y-2.5">
        {feed.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">Loading posts…</p>}
        {feed.error && <p className="py-10 text-center text-sm text-[var(--danger)]">Couldn't load posts. {errMsg(feed.error)}</p>}
        {feed.data && visibleThreads.length === 0 && scope === "following" && (
          <EmptyState
            title="Your Following feed is quiet"
            body="Follow people on Banyan to see their posts and quick thoughts here."
            action={
              <button type="button" onClick={() => setScope("open")} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">Browse All posts</button>
            }
          />
        )}
        {feed.data && visibleThreads.length === 0 && scope === "home" && (
          <EmptyState
            title="No posts yet"
            body={joined.length === 0 ? "Join a board and its posts will show here." : undefined}
            action={
              joined.length === 0 ? (
                <button type="button" onClick={() => ctx.go({ kind: "branches" })} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">See boards</button>
              ) : (
                <button type="button" onClick={() => ctx.openThreadForm()} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">New post</button>
              )
            }
          />
        )}
        {feed.data && visibleThreads.length === 0 && (scope === "open" || scope === "for_you") && (
          <EmptyState
            title="Welcome!"
            body="Start a discussion on any board."
            action={
              <button type="button" onClick={() => ctx.openThreadForm()} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">
                Start a thread
              </button>
            }
          />
        )}
        {visibleThreads.map((t) => <ThreadCard key={t.id} ctx={ctx} thread={t} />)}
        {isNews && <RssSection ctx={ctx} branchSlug="news" showEmptyManager />}
      </div>
    </div>
  );
}


import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, MessageSquare, Plus, RefreshCw, Rss, Trash2 } from "lucide-react";
import { api } from "../api";
import { rssApi, type RssItem } from "../rss-client";
import { errMsg, timeAgo, type Ctx } from "../app/shared";
import { EmptyState } from "./ui";

export function RssSection({ ctx, branchSlug, showEmptyManager = false }: {
  ctx: Ctx; branchSlug: string; showEmptyManager?: boolean;
}) {
  const queryClient = useQueryClient();
  const [manage, setManage] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedSource, setSelectedSource] = useState<string>("all");
  const rssQ = useQuery({
    queryKey: ["rss-items", branchSlug],
    queryFn: () => rssApi.getItems(branchSlug, { limit: 40 }),
    staleTime: 60_000,
  });

  const refresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await rssApi.getItems(branchSlug, { limit: 40, refresh: true });
      queryClient.setQueryData(["rss-items", branchSlug], fresh);
      ctx.notify("RSS feeds refreshed.");
    } catch (e) {
      ctx.notify(errMsg(e));
    } finally {
      setRefreshing(false);
    }
  };

  if (rssQ.isPending) {
    return showEmptyManager ? (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-center text-sm text-[var(--dim)]">
        Loading live news feeds…
      </div>
    ) : null;
  }

  const items = rssQ.data?.items ?? [];
  const feedCount = rssQ.data?.feedCount ?? 0;
  const sources = Array.from(new Set(items.map((it) => it.feedLabel).filter(Boolean))).sort((a, b) => a.localeCompare(b));
  const activeSource = selectedSource === "all" || sources.includes(selectedSource) ? selectedSource : "all";
  const visibleItems = activeSource === "all" ? items : items.filter((it) => it.feedLabel === activeSource);

  if (!showEmptyManager && feedCount === 0 && items.length === 0) return null;

  return (
    <section className="space-y-2.5 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
        <div className="flex items-center gap-2">
          <Rss size={15} aria-hidden className="text-[var(--accent)]" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
            Live RSS {feedCount > 0 ? `(${feedCount} ${feedCount === 1 ? "source" : "sources"})` : ""}
          </h2>
        </div>
        <div className="flex items-center gap-1.5">
          {feedCount > 0 && (
            <button type="button" disabled={refreshing} onClick={() => void refresh()}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
              <RefreshCw size={12} aria-hidden className={refreshing ? "animate-spin" : ""} /> Refresh
            </button>
          )}
          <button type="button" onClick={() => setManage(!manage)} aria-expanded={manage}
            className={`inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border)] px-2.5 text-xs font-semibold hover:bg-[var(--surface2)] ${manage ? "bg-[var(--surface2)]" : ""}`}>
            {manage ? "Hide feeds" : "Manage feeds"}
          </button>
        </div>
      </div>

      {sources.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by news source">
          <button
            type="button"
            onClick={() => setSelectedSource("all")}
            aria-pressed={activeSource === "all"}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold transition-colors ${
              activeSource === "all"
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"
            }`}
          >
            All ({items.length})
          </button>
          {sources.map((src) => (
            <button
              key={src}
              type="button"
              onClick={() => setSelectedSource(src)}
              aria-pressed={activeSource === src}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold transition-colors ${
                activeSource === src
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"
              }`}
            >
              {src}
            </button>
          ))}
        </div>
      )}

      {manage && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
          <RssManager ctx={ctx} branchSlug={branchSlug} />
        </div>
      )}

      {rssQ.error && (
        <p className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-sm text-[var(--danger)]">
          Couldn't load RSS feeds. {errMsg(rssQ.error)}
        </p>
      )}

      {feedCount === 0 && showEmptyManager && !manage && (
        <EmptyState
          title="No RSS feeds configured"
          body={`Add an RSS or Atom feed URL to pull live articles into b/${branchSlug}.`}
          action={
            <button type="button" onClick={() => setManage(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">
              <Plus size={15} aria-hidden /> Add RSS feed
            </button>
          }
        />
      )}

      {visibleItems.map((item) => (
        <RssItemCard key={`${item.feedId}-${item.id}`} ctx={ctx} item={item} />
      ))}
    </section>
  );
}

export function RssItemCard({ ctx, item }: { ctx: Ctx; item: RssItem }) {
  const [imgFailed, setImgFailed] = useState(false);
  const discuss = useMutation({
    mutationFn: () => api.openOrCreateRssThread({
      branchSlug: item.branchSlug,
      title: item.title,
      summary: item.summary,
      linkUrl: item.link || undefined,
      imageUrl: !imgFailed ? (item.imageUrl ?? null) : null,
      feedLabel: item.feedLabel,
    }),
    onSuccess: (res) => {
      if (res.created) ctx.invalidate();
      ctx.go({ kind: "thread", id: res.id, branchSlug: item.branchSlug });
    },
    onError: (e) => {
      const msg = errMsg(e);
      if (msg.includes("Create a profile")) {
        ctx.needProfile(() => discuss.mutate());
      } else {
        ctx.notify(msg);
      }
    },
  });

  const showImg = !!item.imageUrl && !imgFailed;

  return (
    <article className="flex gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:gap-4 sm:px-4 sm:py-3 transition-colors hover:border-[var(--accent)]/40">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--dim)]">
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--accent)]">
            <Rss size={11} aria-hidden /> {item.feedLabel}
          </span>
          <span aria-hidden>·</span>
          <span>{timeAgo(item.publishedAt)}</span>
          {item.author && item.author !== item.feedLabel && (
            <>
              <span aria-hidden>·</span>
              <span className="truncate">{item.author}</span>
            </>
          )}
        </div>
        <h3 className="mt-1 text-[16px] font-bold leading-snug tracking-tight">
          {item.link ? (
            <a href={item.link} target="_blank" rel="noreferrer" className="hover:text-[var(--accent)] hover:underline">
              {item.title}
            </a>
          ) : (
            item.title
          )}
        </h3>
        {item.summary && (
          <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-[var(--text)]/85">{item.summary}</p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {item.link && (
            <a href={item.link} target="_blank" rel="noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
              <ExternalLink size={13} aria-hidden /> Read article
            </a>
          )}
          <button type="button" disabled={discuss.isPending}
            onClick={() => discuss.mutate()}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--accent)]">
            <MessageSquare size={13} aria-hidden /> {discuss.isPending ? "Opening…" : "Discuss"}
          </button>
        </div>
      </div>

      {showImg && (
        <a href={item.link || undefined} target="_blank" rel="noreferrer" className="shrink-0 self-center">
          <img
            src={item.imageUrl ?? undefined}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-20 w-24 rounded-lg border border-[var(--border)] object-cover sm:h-24 sm:w-32"
          />
        </a>
      )}
    </article>
  );
}

export function RssManager({ ctx, branchSlug }: { ctx: Ctx; branchSlug: string }) {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const feedsQ = useQuery({
    queryKey: ["rss-feeds", branchSlug],
    queryFn: () => rssApi.listFeeds(branchSlug),
  });

  const invalidateRss = () => {
    void queryClient.invalidateQueries({ queryKey: ["rss-feeds", branchSlug] });
    void queryClient.invalidateQueries({ queryKey: ["rss-items", branchSlug] });
  };

  const addFeed = useMutation({
    mutationFn: () => rssApi.addFeed({ url: url.trim(), label: label.trim() || undefined, branchSlug }),
    onSuccess: (res) => {
      setUrl(""); setLabel(""); setError("");
      invalidateRss();
      ctx.notify(res.duplicate ? "Feed already added." : `Added ${res.feed.label}.`);
    },
    onError: (e) => setError(errMsg(e)),
  });

  const removeFeed = useMutation({
    mutationFn: (id: string) => rssApi.deleteFeed(id),
    onSuccess: () => { invalidateRss(); ctx.notify("Feed removed."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  return (
    <div className="space-y-3">
      {feedsQ.data && feedsQ.data.feeds.length > 0 && (
        <ul className="space-y-1.5">
          {feedsQ.data.feeds.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-[var(--text)]">{f.label}</p>
                <p className="truncate text-[var(--dim)]">{f.url}</p>
              </div>
              <button type="button" disabled={removeFeed.isPending} onClick={() => removeFeed.mutate(f.id)}
                aria-label={`Remove ${f.label}`}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--danger)]">
                <Trash2 size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="flex flex-wrap gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (!url.trim()) { setError("Enter an RSS or Atom feed URL."); return; }
        setError("");
        addFeed.mutate();
      }}>
        <input value={url} onChange={(e) => setUrl(e.target.value)} type="url" required
          placeholder="https://example.com/rss.xml"
          className="min-w-48 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm focus:border-[var(--accent)] focus:outline-none" />
        <input value={label} onChange={(e) => setLabel(e.target.value)}
          placeholder="Label (optional)"
          className="w-36 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm focus:border-[var(--accent)] focus:outline-none" />
        <button type="submit" disabled={addFeed.isPending || !url.trim()}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
          <Plus size={14} aria-hidden /> {addFeed.isPending ? "Adding…" : "Add"}
        </button>
      </form>
      {error && <p className="text-xs font-medium text-[var(--danger)]">{error}</p>}
    </div>
  );
}

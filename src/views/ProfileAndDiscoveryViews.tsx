import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowRight, Ban, Clock, ExternalLink, FileText, Folder, FolderPlus, Heart, History, Lock, MapPin, MessageSquare,
  Pencil, Plus, Search, Send, Settings, Shield, Star, Trash2, X,
} from "lucide-react";
import { api } from "../api";
import {
  bannerStyle, errMsg, FIELDS, timeAgo, useRobotsMeta,
  type Ctx, type Draft, type Sort, type Thread,
} from "../app/shared";
import {
  clearHistory, clearRecentSearches, MAX_HISTORY_ITEMS, readHistory, readRecentSearches,
  recordRecentSearch, removeHistoryItem, removeRecentSearch, type HistoryEntry,
} from "../app/history";
import { pathToView } from "../app/routing";
import { AppLink, Avatar, BanyanMark, EmptyState, RichText, SortBar } from "../components/ui";
import { ThreadCard } from "../components/thread";
import { BranchCard } from "./BranchesViews";

export function ProfileView({ ctx, handle }: { ctx: Ctx; handle: string }) {
  const [tab, setTab] = useState<"threads" | "comments" | "saved" | "branches">("threads");
  const q = useQuery({ queryKey: ["profile", handle], queryFn: () => api.getProfile({ handle }) });
  // Default to noindex, nofollow on user profile pages unless the user opts into search indexing.
  useRobotsMeta(q.data?.profile ? q.data.profile.hideFromSearch : true);
  const followMut = useMutation({
    mutationFn: () => api.toggleFollow({ handle }),
    onSuccess: (r) => {
      ctx.invalidate();
      ctx.notify(r.following ? `Following @${handle}.` : `Unfollowed @${handle}.`);
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  if (q.isPending) return <p className="py-16 text-center text-[var(--dim)]">Loading profile…</p>;
  if (!q.data?.profile) return <EmptyState title={`@${handle} isn't here yet`} body="No profile with that handle. Check the spelling, or search Banyan." />;
  const p = q.data.profile;
  const tabs: { id: typeof tab; label: string }[] = [
    { id: "threads", label: `Posts (${p.threadCount})` },
    { id: "comments", label: `Comments (${p.commentCount})` },
    ...(q.data.isMe ? [{ id: "saved" as const, label: `Saved (${q.data.saved.length})` }] : []),
    { id: "branches", label: `Boards (${q.data.joinedBranches.length})` },
  ];
  return (
    <div>
      <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        {p.bannerUrl ? (
          <img src={p.bannerUrl} alt="" aria-hidden className="h-28 w-full object-cover sm:h-36" />
        ) : (
          <div className="h-16 sm:h-20" style={bannerStyle(p.accent, p.pattern)} aria-hidden />
        )}
        <div className="px-4 pb-4">
          <div className="-mt-8 flex items-end justify-between gap-3">
            <div className="rounded-[32%] ring-4 ring-[var(--surface)]">
              <Avatar profile={p} size={72} showStatus />
            </div>
            {q.data.isMe ? (
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => ctx.openThreadForm("@me")}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                  <Plus size={15} aria-hidden /> Post
                </button>
                <button type="button" onClick={ctx.openProfileForm}
                  className="rounded-lg border border-[var(--accent)] px-3.5 py-1.5 text-sm font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]">
                  Edit profile
                </button>
                <button type="button" onClick={() => ctx.go({ kind: "settings" })}
                  aria-label="Settings" title="Settings"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                  <Settings size={16} aria-hidden />
                </button>
              </div>
            ) : ctx.canWrite ? (
              <div className="flex items-center gap-1.5">
                <button type="button" disabled={followMut.isPending}
                  aria-pressed={q.data.isFollowing}
                  onClick={() => ctx.needProfile(() => followMut.mutate())}
                  className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors ${q.data.isFollowing ? "border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)]" : "bg-[var(--accent)] text-[var(--on-accent)] hover:opacity-90"}`}>
                  {q.data.isFollowing ? "Following" : "Follow"}
                </button>
                <button type="button"
                  onClick={() => ctx.needProfile(() => ctx.go({ kind: "inbox", tab: "chat", chatHandle: p.handle }))}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold hover:bg-[var(--surface2)]">
                  <Send size={14} aria-hidden /> Message
                </button>
              </div>
            ) : null}
          </div>
          <h1 className="mt-2.5 font-serif-display text-2xl font-bold leading-tight">{p.name}</h1>
          <p className="text-sm font-semibold" style={{ color: p.accent }}>@{p.handle}</p>
          {p.bio && <p className="mt-2 max-w-xl whitespace-pre-wrap text-sm">{p.bio}</p>}
          <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
            {p.location && <span className="inline-flex items-center gap-1"><MapPin size={13} aria-hidden /> {p.location}</span>}
            <span>Joined {new Date(p.createdAt).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</span>
            <span>{p.followerCount} {p.followerCount === 1 ? "follower" : "followers"} · {p.followingCount} following</span>
            <span>{p.threadCount} {p.threadCount === 1 ? "post" : "posts"} · {p.commentCount} {p.commentCount === 1 ? "comment" : "comments"}</span>
            {q.data.isMe && p.hideFromSearch && (
              <span className="inline-flex items-center gap-1 text-[var(--accent)]"><Shield size={12} aria-hidden /> Hidden from search</span>
            )}
            {q.data.isMe && p.activityVisibility !== "public" && (
              <span className="inline-flex items-center gap-1 text-[var(--dim)]">
                <Lock size={11} aria-hidden /> {p.activityVisibility === "private" ? "Activity private" : "Activity: followers only"}
              </span>
            )}
          </p>
        </div>
      </div>

      {!q.data.canViewActivity ? (
        <div className="mt-4">
          <EmptyState
            title={p.activityVisibility === "private" ? "This profile's activity is private" : "Followers-only activity"}
            body={
              p.activityVisibility === "private"
                ? `@${p.handle} keeps their posts, comments, and boards private.`
                : `Follow @${p.handle} to see their posts, comments, and boards.`
            }
            action={
              p.activityVisibility === "followers" && ctx.canWrite ? (
                <button type="button" disabled={followMut.isPending}
                  onClick={() => ctx.needProfile(() => followMut.mutate())}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                  Follow @{p.handle}
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
      <div className="mt-4 flex flex-wrap gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1" role="group" aria-label="Profile sections">
        {tabs.map((t) => (
          <button key={t.id} type="button" onClick={() => setTab(t.id)} aria-pressed={tab === t.id}
            className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors sm:text-sm ${tab === t.id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="mt-3 space-y-2.5">
        {tab === "threads" && (
          q.data.threads.length === 0
            ? <EmptyState title="No posts yet"
                action={q.data.isMe ? <button type="button" onClick={() => ctx.openThreadForm()} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">New post</button> : undefined} />
            : q.data.threads.map((t) => <ThreadCard key={t.id} ctx={ctx} thread={t} />)
        )}
        {tab === "saved" && (
          <SavedList ctx={ctx} saved={q.data.saved} folders={q.data.saveFolders} />
        )}
        {tab === "comments" && (
          q.data.comments.length === 0
            ? <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">No comments yet.</p>
            : q.data.comments.map((c) => (
              <button key={c.id} type="button" onClick={() => ctx.go({ kind: "thread", id: c.threadId })}
                className="block w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left transition-colors hover:border-[var(--accent)]/40">
                <p className="text-xs text-[var(--dim)]">{timeAgo(c.createdAt)} · score {c.score}{c.removedReason ? " · removed" : ""}</p>
                <p className="mt-1 whitespace-pre-wrap text-sm">{c.removedReason ? `Removed: ${c.removedReason}` : c.body}</p>
              </button>
            ))
        )}
        {tab === "branches" && (
          q.data.joinedBranches.length === 0
            ? <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">No boards joined yet.</p>
            : <div className="grid gap-2.5 sm:grid-cols-2">{q.data.joinedBranches.map((b) => <BranchCard key={b.id} ctx={ctx} branch={b} />)}</div>
        )}
      </div>
        </>
      )}
    </div>
  );
}

export function SearchView({ ctx }: { ctx: Ctx }) {
  const initialQ = typeof window !== "undefined" ? (new URLSearchParams(window.location.search).get("q") || "").trim() : "";
  const [q, setQ] = useState(initialQ);
  const [submitted, setSubmitted] = useState(initialQ);
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches());

  const runSearch = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    setQ(clean);
    setSubmitted(clean);
    setRecent(recordRecentSearch(clean));
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `/search?q=${encodeURIComponent(clean)}`);
    }
  };

  useEffect(() => {
    if (initialQ) setRecent(recordRecentSearch(initialQ));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const results = useQuery({
    queryKey: ["search", submitted],
    queryFn: () => api.search({ q: submitted }),
    enabled: submitted.length > 0,
  });

  return (
    <div>
      <h1 className="font-serif-display text-2xl font-bold">Search</h1>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); runSearch(q); }}>
        <label className="sr-only" htmlFor="search-input">Search Banyan</label>
        <input id="search-input" value={q} onChange={(e) => setQ(e.target.value)} {...FIELDS.search.q}
          placeholder="Boards, posts, people, #tags" autoFocus
          className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[16px] sm:text-sm focus:border-[var(--accent)] focus:outline-none" />
        <button type="submit" disabled={!q.trim()} className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">Search</button>
      </form>

      {recent.length > 0 && (
        <section aria-label="Recent searches" className="mt-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
              <Clock size={12} aria-hidden /> Recent searches
            </h2>
            <button
              type="button"
              onClick={() => setRecent(clearRecentSearches())}
              className="text-xs font-semibold text-[var(--dim)] hover:text-[var(--text)]"
            >
              Clear
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {recent.map((term) => (
              <span
                key={term}
                className="inline-flex items-center overflow-hidden rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium"
              >
                <button
                  type="button"
                  onClick={() => runSearch(term)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[var(--text)] hover:text-[var(--accent)]"
                >
                  <Search size={11} aria-hidden className="text-[var(--dim)]" />
                  <span className="max-w-44 truncate">{term}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Remove recent search ${term}`}
                  onClick={() => setRecent(removeRecentSearch(term))}
                  className="flex h-6 w-6 items-center justify-center text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]"
                >
                  <X size={11} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        </section>
      )}

      {submitted && results.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">Searching…</p>}
      {submitted && results.data && (() => {
        const visibleThreads = results.data.threads.filter((t) => !t.nsfw);
        const visibleBranches = results.data.branches.filter((b) => !b.nsfw);
        return (
        <div className="mt-5 space-y-5">
          {visibleBranches.length === 0 && visibleThreads.length === 0 && results.data.people.length === 0 && results.data.hashtags.length === 0 && (
            <EmptyState title={`No results for “${submitted}”`} body="Try different words." />
          )}
          {results.data.hashtags.length > 0 && (
            <section>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Hashtags</h2>
              <div className="mt-2 flex flex-wrap gap-2">
                {results.data.hashtags.map((h) => (
                  <AppLink key={h.tag} ctx={ctx} view={{ kind: "hashtag", tag: h.tag }}
                    ariaLabel={`Posts tagged #${h.tag}`}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold text-[var(--accent)] hover:border-[var(--accent)]/50">
                    #{h.tag} <span className="font-normal text-[var(--dim)]">· {h.count} {h.count === 1 ? "post" : "posts"}</span>
                  </AppLink>
                ))}
              </div>
            </section>
          )}
          {visibleBranches.length > 0 && (
            <section>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Boards</h2>
              <div className="mt-2 grid gap-2.5 sm:grid-cols-2">{visibleBranches.map((b) => <BranchCard key={b.id} ctx={ctx} branch={b} />)}</div>
            </section>
          )}
          {results.data.people.length > 0 && (
            <section>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">People</h2>
              <div className="mt-2 space-y-2">
                {results.data.people.map((p) => (
                  <AppLink key={p.id} ctx={ctx} view={{ kind: "profile", handle: p.handle }}
                    className="flex w-full items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left transition-colors hover:border-[var(--accent)]/40">
                    <Avatar profile={p} size={36} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-bold">{p.name}</span>
                      <span className="block truncate text-xs text-[var(--dim)]">@{p.handle}{p.bio ? ` · ${p.bio}` : ""}</span>
                    </span>
                  </AppLink>
                ))}
              </div>
            </section>
          )}
          {visibleThreads.length > 0 && (
            <section>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Posts</h2>
              <div className="mt-2 space-y-2.5">{visibleThreads.map((t) => <ThreadCard key={t.id} ctx={ctx} thread={t} />)}</div>
            </section>
          )}
        </div>
        );
      })()}
    </div>
  );
}

const HISTORY_BADGES: Record<string, string> = {
  thread: "Post",
  branch: "Board",
  profile: "Profile",
  hashtag: "Tag",
  branches: "Boards",
  feed: "Home",
  search: "Search",
  saved: "Saved",
  drafts: "Drafts",
  inbox: "Inbox",
  mod: "Mod",
  settings: "Settings",
  about: "About",
};

export function HistoryView({ ctx }: { ctx: Ctx }) {
  const [items, setItems] = useState<HistoryEntry[]>(() => readHistory());
  const [filter, setFilter] = useState<"all" | "branch" | "thread" | "profile">("all");
  const filtered = filter === "all" ? items : items.filter((i) => i.kind === filter);
  const filterTabs: { id: typeof filter; label: string; count: number }[] = [
    { id: "all", label: "All", count: items.length },
    { id: "branch", label: "Boards", count: items.filter((i) => i.kind === "branch").length },
    { id: "thread", label: "Posts", count: items.filter((i) => i.kind === "thread").length },
    { id: "profile", label: "People", count: items.filter((i) => i.kind === "profile").length },
  ];

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div>
          <h1 className="flex items-center gap-2 font-serif-display text-2xl font-bold">
            <History size={22} aria-hidden className="text-[var(--accent)]" /> Recently Visited &amp; History
          </h1>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            Last {items.length} of {MAX_HISTORY_ITEMS} viewed pages stored in this browser.
          </p>
        </div>
        {items.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setItems(clearHistory());
              ctx.notify("Browsing history cleared.");
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--danger)]"
          >
            <Trash2 size={13} aria-hidden /> Clear history
          </button>
        )}
      </div>

      {items.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1" role="tablist" aria-label="Filter history">
          {filterTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={filter === t.id}
              onClick={() => setFilter(t.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${filter === t.id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
            >
              {t.label} ({t.count})
            </button>
          ))}
        </div>
      )}

      <div className="mt-4 space-y-2">
        {filtered.length === 0 ? (
          <EmptyState
            title={items.length === 0 ? "No viewed pages yet" : `No ${filter === "branch" ? "boards" : filter === "thread" ? "posts" : "profiles"} visited yet`}
            body="Pages, boards, and posts you visit will show up here (up to the last 50)."
            action={
              <AppLink ctx={ctx} view={{ kind: "branches" }}
                className="inline-flex rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                Explore boards
              </AppLink>
            }
          />
        ) : (
          filtered.map((item) => {
            const [pathname, search = ""] = item.path.split("?");
            const targetView = pathToView(pathname || "/", search ? `?${search}` : "");
            return (
              <div
                key={item.path}
                className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 transition-colors hover:border-[var(--accent)]/40"
              >
                <AppLink ctx={ctx} view={targetView} className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--accent)]">
                      {HISTORY_BADGES[item.kind] ?? "Page"}
                    </span>
                    <span className="truncate text-sm font-semibold text-[var(--text)] hover:text-[var(--accent)]">
                      {item.title}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[var(--dim)]">
                    <span className="truncate font-mono text-[11px]">{item.path}</span>
                    {item.subtitle && (
                      <>
                        <span aria-hidden>·</span>
                        <span className="truncate">{item.subtitle}</span>
                      </>
                    )}
                    <span aria-hidden>·</span>
                    <span className="shrink-0">{timeAgo(item.visitedAt)}</span>
                  </div>
                </AppLink>
                <button
                  type="button"
                  aria-label={`Remove ${item.title} from history`}
                  onClick={() => setItems(removeHistoryItem(item.path))}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--danger)]"
                >
                  <X size={14} aria-hidden />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}


export function HashtagView({ ctx, tag }: { ctx: Ctx; tag: string }) {
  const [sort, setSort] = useState<Sort>("new");
  const feed = useQuery({
    queryKey: ["feed", "hashtag", tag, sort],
    queryFn: () => api.getFeed({ scope: "open", hashtag: tag, sort, limit: 60 }),
  });
  const cleanTag = tag.replace(/^#+/, "").toLowerCase();
  const compactTag = cleanTag.replace(/[^a-z0-9]/g, "");
  const matchingBoard =
    ctx.branches.find((b) => !b.nsfw && b.slug.toLowerCase() === cleanTag) ??
    (compactTag
      ? ctx.branches.find((b) => !b.nsfw && b.slug.toLowerCase() === compactTag)
      : undefined) ??
    null;
  const visibleThreads = feed.data?.threads.filter((t) => !t.nsfw) ?? [];
  const count = visibleThreads.length;
  return (
    <div>
      <button type="button" onClick={() => ctx.go({ kind: "feed" })}
        className="mb-3 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-sm font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
        <ArrowLeft size={15} aria-hidden /> All posts
      </button>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-serif-display text-2xl font-bold">#{tag}</h1>
          <button type="button" onClick={() => ctx.go({ kind: "feed" })} aria-label={`Clear #${tag} filter`}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--dim)] hover:text-[var(--text)]">
            <X size={13} aria-hidden /> Clear
          </button>
          {feed.data && (
            <span className="text-xs text-[var(--dim)]">{count} {count === 1 ? "post" : "posts"}</span>
          )}
        </div>
        <SortBar sort={sort} setSort={setSort} />
      </div>
      {matchingBoard && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: matchingBoard.accent }} aria-hidden />
              <span className="text-sm font-bold text-[var(--text)]">b/{matchingBoard.slug}</span>
              <span className="truncate text-xs text-[var(--dim)]">{matchingBoard.name}</span>
            </div>
            {matchingBoard.description && (
              <p className="mt-1 line-clamp-2 text-xs text-[var(--dim)]">{matchingBoard.description}</p>
            )}
          </div>
          <AppLink
            ctx={ctx}
            view={{ kind: "branch", slug: matchingBoard.slug }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--on-accent)] transition-opacity hover:opacity-90"
          >
            <span>Go to b/{matchingBoard.slug}</span>
            <ArrowRight size={14} aria-hidden />
          </AppLink>
        </div>
      )}
      <div className="mt-3 space-y-2.5">
        {feed.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">Loading posts…</p>}
        {feed.error && <p className="py-10 text-center text-sm text-[var(--danger)]">Couldn't load posts. {errMsg(feed.error)}</p>}
        {feed.data && count === 0 && (
          <EmptyState title={`No posts tagged #${tag} yet`}
            body={matchingBoard
              ? `Hashtags work across all boards, or you can jump straight into b/${matchingBoard.slug}.`
              : "Hashtags work when you type them in a post's title or body."}
            action={
              <button type="button" onClick={() => ctx.openThreadForm(matchingBoard?.slug)} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">
                Post with #{tag}
              </button>
            } />
        )}
        {visibleThreads.map((t) => <ThreadCard key={t.id} ctx={ctx} thread={t} />)}
      </div>
    </div>
  );
}


export function DraftsView({ ctx, drafts, onDelete }: { ctx: Ctx; drafts: Draft[]; onDelete: (id: string) => void }) {
  return (
    <div>
      <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
        <h1 className="font-serif-display text-2xl font-bold">Drafts</h1>
        {ctx.me && (
          <button type="button" onClick={() => ctx.openThreadForm()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--on-accent)] hover:opacity-90">
            <Plus size={14} aria-hidden /> New post
          </button>
        )}
      </div>
      <div className="mt-3 space-y-2.5">
        {!ctx.me && (
          <EmptyState title="Sign in to save drafts"
            body="Unfinished posts you save will show up here."
            action={<button type="button" onClick={ctx.openProfileForm} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">Sign in</button>} />
        )}
        {ctx.me && drafts.length === 0 && (
          <EmptyState title="No drafts yet"
            body="Click Save draft in the post composer anytime you want to finish a post later."
            action={<button type="button" onClick={() => ctx.openThreadForm()} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">Start a post</button>} />
        )}
        {drafts.map((d) => (
          <article key={d.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 transition-colors hover:border-[var(--accent)]/40">
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--dim)]">
              <span className="font-semibold text-[var(--text)]">
                {d.branchSlug === "@me"
                  ? (ctx.me ? `@${ctx.me.handle}` : "Your profile")
                  : `b/${d.branchSlug || "general"}`}
              </span>
              <span>Saved {timeAgo(d.updatedAt)}</span>
            </div>
            <h2 className="mt-1 text-base font-bold leading-snug">
              {d.title.trim() || <span className="italic text-[var(--dim)]">Untitled draft</span>}
            </h2>
            {d.body.trim() && (
              <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-sm text-[var(--text)]/85">{d.body}</p>
            )}
            {d.linkUrl.trim() && (
              <p className="mt-1 truncate text-xs text-[var(--accent)]">{d.linkUrl}</p>
            )}
            <div className="mt-2.5 flex items-center gap-2">
              <button type="button"
                onClick={() => ctx.openThreadForm(d.branchSlug || undefined, { id: d.id, title: d.title, body: d.body, linkUrl: d.linkUrl })}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--on-accent)] hover:opacity-90">
                <Pencil size={12} aria-hidden /> Continue editing
              </button>
              <button type="button" onClick={() => onDelete(d.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--danger)]">
                <Trash2 size={12} aria-hidden /> Delete
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

export function SavedList({ ctx, saved, folders }: {
  ctx: Ctx; saved: Thread[]; folders: { id: number; name: string; count: number }[];
}) {
  const [activeFolder, setActiveFolder] = useState<"all" | "unfiled" | number>("all");
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [folderError, setFolderError] = useState("");

  const createFolder = useMutation({
    mutationFn: () => api.createSaveFolder({ name: folderName }),
    onSuccess: (r) => {
      setFolderName("");
      setFolderError("");
      setCreating(false);
      setActiveFolder(r.folder.id);
      ctx.invalidate();
      ctx.notify(`Folder “${r.folder.name}” created.`);
    },
    onError: (e) => setFolderError(errMsg(e)),
  });

  const deleteFolder = useMutation({
    mutationFn: (folderId: number) => api.deleteSaveFolder({ folderId }),
    onSuccess: () => {
      setActiveFolder("all");
      ctx.invalidate();
      ctx.notify("Folder deleted. Posts kept in All Saved.");
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const moveSave = useMutation({
    mutationFn: ({ threadId, folderId }: { threadId: number; folderId: number | null }) =>
      api.moveSaveToFolder({ threadId, folderId }),
    onSuccess: () => {
      ctx.invalidate();
      ctx.notify("Bookmark updated.");
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  useEffect(() => {
    if (typeof activeFolder === "number" && !folders.some((f) => f.id === activeFolder)) {
      setActiveFolder("all");
    }
  }, [activeFolder, folders]);

  const unfiledCount = saved.filter((t) => t.savedFolderId === null).length;
  const visible = saved.filter((t) => {
    if (activeFolder === "all") return true;
    if (activeFolder === "unfiled") return t.savedFolderId === null;
    return t.savedFolderId === activeFolder;
  });
  const currentFolder = typeof activeFolder === "number" ? folders.find((f) => f.id === activeFolder) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setActiveFolder("all")} aria-pressed={activeFolder === "all"}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${activeFolder === "all" ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
          <Star size={12} aria-hidden /> All ({saved.length})
        </button>
        {folders.length > 0 && (
          <button type="button" onClick={() => setActiveFolder("unfiled")} aria-pressed={activeFolder === "unfiled"}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${activeFolder === "unfiled" ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
            Unfiled ({unfiledCount})
          </button>
        )}
        {folders.map((f) => (
          <button key={f.id} type="button" onClick={() => setActiveFolder(f.id)} aria-pressed={activeFolder === f.id}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${activeFolder === f.id ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
            <Folder size={12} aria-hidden /> {f.name} ({f.count})
          </button>
        ))}
        <button type="button" onClick={() => { setCreating((v) => !v); setFolderError(""); }}
          className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--dim)] hover:border-[var(--accent)] hover:text-[var(--accent)]">
          <FolderPlus size={12} aria-hidden /> New folder
        </button>
      </div>

      {creating && (
        <form className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!folderName.trim()) { setFolderError("Enter a folder name."); return; }
            setFolderError("");
            createFolder.mutate();
          }}>
          <input value={folderName} onChange={(e) => setFolderName(e.target.value)} maxLength={40}
            placeholder="Folder name (e.g. Read later, Recipes)" autoFocus
            className="min-w-44 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm focus:border-[var(--accent)] focus:outline-none" />
          <button type="submit" disabled={createFolder.isPending || !folderName.trim()}
            className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)] hover:opacity-90">
            {createFolder.isPending ? "Creating…" : "Create"}
          </button>
          <button type="button" onClick={() => { setCreating(false); setFolderName(""); setFolderError(""); }}
            className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)]">
            Cancel
          </button>
          {folderError && <p className="w-full text-xs font-medium text-[var(--danger)]">{folderError}</p>}
        </form>
      )}

      {currentFolder && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <Folder size={13} aria-hidden className="text-[var(--accent)]" /> {currentFolder.name}
          </span>
          <button type="button" disabled={deleteFolder.isPending} onClick={() => deleteFolder.mutate(currentFolder.id)}
            className="inline-flex items-center gap-1 font-semibold text-[var(--dim)] hover:text-[var(--danger)]">
            <Trash2 size={12} aria-hidden /> Delete folder
          </button>
        </div>
      )}

      {visible.length === 0 ? (
        <EmptyState
          title={currentFolder ? `Nothing in “${currentFolder.name}” yet` : "Nothing saved yet"}
          body={currentFolder ? "Pick this folder from any saved post below to file it here." : "Click Save on any post to bookmark it here."}
        />
      ) : (
        <div className="space-y-2.5">
          {visible.map((t) => (
            <div key={t.id} className="space-y-1">
              <ThreadCard ctx={ctx} thread={t} />
              {folders.length > 0 && (
                <div className="flex items-center justify-end gap-1.5 px-1 text-xs text-[var(--dim)]">
                  <Folder size={12} aria-hidden />
                  <label htmlFor={`folder-sel-${t.id}`}>Folder:</label>
                  <select id={`folder-sel-${t.id}`}
                    value={t.savedFolderId === null ? "" : String(t.savedFolderId)}
                    disabled={moveSave.isPending}
                    onChange={(e) => moveSave.mutate({
                      threadId: t.id,
                      folderId: e.target.value ? Number(e.target.value) : null,
                    })}
                    className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-xs font-medium text-[var(--text)] focus:border-[var(--accent)] focus:outline-none">
                    <option value="">Unfiled</option>
                    {folders.map((f) => (
                      <option key={f.id} value={String(f.id)}>{f.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SavedView({ ctx }: { ctx: Ctx }) {
  const q = useQuery({
    queryKey: ["profile", ctx.me?.handle ?? ""],
    queryFn: () => api.getProfile({ handle: ctx.me?.handle ?? "" }),
    enabled: !!ctx.me,
  });
  return (
    <div>
      <h1 className="border-b border-[var(--border)] pb-2.5 font-serif-display text-2xl font-bold">Saved</h1>
      <div className="mt-3 space-y-2.5">
        {!ctx.me && (
          <EmptyState title="Nothing saved yet"
            action={<button type="button" onClick={ctx.openProfileForm} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">Sign in</button>} />
        )}
        {ctx.me && q.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">Loading…</p>}
        {q.data && <SavedList ctx={ctx} saved={q.data.saved} folders={q.data.saveFolders} />}
      </div>
    </div>
  );
}

export function AboutView() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const p = window.location.pathname.replace(/\/+$/, "").toLowerCase();
    const targetId = p === "/privacy" ? "privacy" : p === "/terms" ? "terms" : null;
    if (targetId) {
      document.getElementById(targetId)?.scrollIntoView({ behavior: "smooth" });
    }
  }, []);
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex items-center gap-3 border-b border-[var(--border)] pb-3">
          <BanyanMark size={36} />
          <div>
            <h1 className="font-serif-display text-2xl font-bold leading-tight">About Banyan</h1>
            <p className="text-xs font-semibold tracking-wide text-[var(--accent)]">The home of knowledge</p>
          </div>
        </div>
        <div className="mt-4 space-y-3 text-sm leading-relaxed">
          <p>Banyan is a community discussion app. Join boards around the things you care about, post, comment, and vote. Anyone can read; you need a profile to post, comment, vote, or join.</p>
          <p>People are <strong>@usernames</strong>, boards are <strong>b/name</strong>, and <strong>#hashtags</strong> typed in a post link to other posts with the same tag.</p>
          <p><strong>Sorting:</strong> Hot surfaces active high-signal discussions with evergreen time decay, author &amp; board diversity decay, and a gentle lift for new voices. For You is an opt-in personalized tab that shows why every post appears. New shows newest first. Top shows highest score first. Active shows most recent comment first.</p>
          <h2 className="pt-1 font-serif-display text-lg font-bold">Open Web Guarantees</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-[var(--text)]/90">
            <li><strong>Zero login walls &amp; zero app popups:</strong> Every public board and thread is readable logged out on desktop and mobile web.</li>
            <li><strong>Native RSS feeds:</strong> Subscribe to <a href="/all.rss" target="_blank" rel="noreferrer" className="font-semibold text-[var(--accent)] hover:underline">/all.rss</a>, any board (<code className="font-mono text-xs">/b/slug.rss</code>), or any individual thread (<code className="font-mono text-xs">/b/slug/thread/id.rss</code>).</li>
            <li><strong>Public read-only JSON API:</strong> Append <code className="font-mono text-xs">.json</code> to public URLs (<a href="/all.json" target="_blank" rel="noreferrer" className="font-semibold text-[var(--accent)] hover:underline">/all.json</a>, <a href="/boards.json" target="_blank" rel="noreferrer" className="font-semibold text-[var(--accent)] hover:underline">/boards.json</a>, <code className="font-mono text-xs">/b/slug.json</code>, or thread URLs) — no developer approval required.</li>
            <li><strong>Permanent separate Old / Lite view:</strong> Browse <a href="/lite" className="font-semibold text-[var(--accent)] hover:underline">/lite</a> (or <a href="/old" className="font-semibold text-[var(--accent)] hover:underline">/old</a>) for a fast, zero-JavaScript HTML view completely separate from the modern UI.</li>
            <li><strong>Transparent, opt-in ranking:</strong> Author &amp; board diversity decay keeps any one poster from flooding the feed, newer voices get fair discovery, and the opt-in <strong>For You</strong> tab explains every ranking signal with zero black-box engagement traps.</li>
            <li><strong>Transparent moderation:</strong> Public board mod logs and plain-text AutoMod rules you can read in each board&apos;s About tab.</li>
            <li><strong>Open indexing &amp; ActivityPub:</strong> Clean <a href="/sitemap.xml" target="_blank" rel="noreferrer" className="font-semibold text-[var(--accent)] hover:underline">/sitemap.xml</a>, structured forum metadata, and followable boards from Mastodon/Lemmy/Threads.</li>
          </ul>
          <h2 className="pt-1 font-serif-display text-lg font-bold">Rules</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-[var(--text)]/90">
            <li>Be respectful. Disagree with ideas, not people — no harassment or hate.</li>
            <li>No spam, scams, or misleading links.</li>
            <li>Don't post anyone's private information.</li>
            <li>Post on the right board and follow its rules — each board sets its own, listed in its About section.</li>
            <li>Keep it legal, and mark spoilers where a board asks for it.</li>
          </ul>
          <h2 className="pt-1 font-serif-display text-lg font-bold">Open source</h2>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3.5 text-sm text-[var(--text)]/90">
            Banyan is open-source software licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). You can self-host your own instance using local SQLite or Google Cloud Firestore.
          </div>
        </div>
      </div>

      <div id="privacy" className="scroll-mt-20 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] pb-3">
          <h2 className="font-serif-display text-xl font-bold">Privacy Policy</h2>
          <span className="text-xs text-[var(--dim)]">Effective Dec 25, 2026</span>
        </div>
        <div className="mt-4 space-y-3 text-sm leading-relaxed text-[var(--text)]/90">
          <div>
            <h3 className="font-semibold text-[var(--text)]">Information we collect</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li><strong>Account information:</strong> Display name, @username, email address (including via Google Sign-In) or optional contact info kept private, and salted <code className="font-mono text-xs">scrypt</code> password hashes when password sign-in is used. We do not ask for your birthday or government ID.</li>
              <li><strong>Content &amp; profile:</strong> Optional bio, location, avatar, banner, posts, comments, votes, saved items, reports, follows, blocks, and direct messages.</li>
              <li><strong>Session &amp; safety:</strong> One <code className="font-mono text-xs">HttpOnly</code> session cookie to keep you signed in, local browser preferences/drafts/history stored on your device, and temporary rate-limit and automated spam/abuse prevention checks.</li>
            </ul>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">How we use &amp; protect data</h3>
            <p className="mt-1">We use your information only to operate this Banyan instance, authenticate your account, deliver boards and notifications, and keep the platform safe. We never sell personal data, never run third-party ad trackers, and exclude profile pages from search indexing (<code className="font-mono text-xs">noindex, nofollow</code>) and public user RSS feeds by default.</p>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">Public content &amp; service providers</h3>
            <p className="mt-1">This instance uses third-party hosting, authentication, and security providers as configured by its operator to run the service and protect against abuse. Posts and comments published to public boards are intentionally accessible on the open web, including via RSS, JSON, search engines, and ActivityPub.</p>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">Your controls</h3>
            <p className="mt-1">In <strong>Settings</strong>, you can manage profile visibility and direct messages, toggle search-engine indexing, export your data as JSON, or permanently delete your account and posts at any time.</p>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">Children&apos;s privacy, updates &amp; contact</h3>
            <p className="mt-1">Banyan is not intended for children under 13 (or the digital consent age in your country). We may update this policy as the instance evolves and will revise the effective date above. For privacy, data, or removal requests, email <a href="mailto:privacy@example.com" className="font-semibold text-[var(--accent)] hover:underline">privacy@example.com</a>.</p>
          </div>
        </div>
      </div>

      <div id="terms" className="scroll-mt-20 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] pb-3">
          <h2 className="font-serif-display text-xl font-bold">Terms &amp; Conditions</h2>
          <span className="text-xs text-[var(--dim)]">Effective Dec 25, 2026</span>
        </div>
        <div className="mt-4 space-y-3 text-sm leading-relaxed text-[var(--text)]/90">
          <div>
            <h3 className="font-semibold text-[var(--text)]">Acceptance &amp; eligibility</h3>
            <p className="mt-1">By accessing or using this Banyan instance or creating an account, you agree to these Terms &amp; Conditions and our Privacy Policy. You must be at least 13 years old (or the digital consent age in your country) and are responsible for keeping your account credentials secure.</p>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">Conduct &amp; moderation</h3>
            <p className="mt-1">Do not post harassment, threats, doxxing, sexually explicit or non-consensual content, illegal material, spam, scams, malware, or attempt to bypass bans or security limits. Follow individual board rules. Instance and community moderators may remove content, lock threads, or suspend or ban accounts that violate these Terms or board rules, and authors may appeal removals.</p>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">Your content &amp; license</h3>
            <p className="mt-1">You retain ownership of everything you post. Publishing content publicly grants this instance a worldwide, non-exclusive, royalty-free license to host, display, distribute, and syndicate it (including via RSS, JSON, and ActivityPub) while it remains published. You can edit or delete your posts or delete your account anytime in Settings.</p>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">Copyright &amp; takedowns</h3>
            <p className="mt-1">Respect intellectual property rights. If you believe content on this instance infringes your copyright or violates applicable law, email <a href="mailto:contact@example.com" className="font-semibold text-[var(--accent)] hover:underline">contact@example.com</a> with the URL and details for prompt review.</p>
          </div>
          <div>
            <h3 className="font-semibold text-[var(--text)]">Third-party links, disclaimer &amp; contact</h3>
            <p className="mt-1">External links, embeds, and RSS feeds belong to their respective publishers. This service is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo; without warranties of any kind. To the fullest extent permitted by law, the operators are not liable for downtime, data loss, third-party content, or indirect, incidental, or consequential damages. We may update these Terms periodically; continued use constitutes acceptance of the updated Terms. Questions? Email <a href="mailto:contact@example.com" className="font-semibold text-[var(--accent)] hover:underline">contact@example.com</a>.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

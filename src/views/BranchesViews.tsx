import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Globe, History, Info, MessageSquare, Pencil, Plus, Rss, ScrollText, Search, Shield, Tag, Users, X } from "lucide-react";
import { api, type ApiResponse } from "../api";
import type { BranchFlair } from "../api/types";
import { BOARD_CATEGORIES, getBoardCategory, type BoardCategoryId } from "../api/starter-boards";
import {
  bannerStyle, COLOR_PRESETS, errMsg, FIELDS, timeAgo,
  type Branch, type Ctx, type Sort,
} from "../app/shared";
import { readRecentlyVisitedBoards, updateHistoryTitle } from "../app/history";
import { AppLink, EmptyState, SortBar } from "../components/ui";
import { JoinButton, ReportRow, ThreadCard } from "../components/thread";
import { RssManager, RssSection } from "../components/rss";
import { AUTOMOD_TEMPLATE, evaluateAutoMod, parseAutoModRules } from "../lib/automod";
import { FLAIR_COLOR_PRESETS, MAX_BRANCH_FLAIRS, MAX_FLAIR_LABEL_LEN, slugifyFlairId } from "../lib/flairs";

export function BranchesView({ ctx, openBranchForm }: { ctx: Ctx; openBranchForm: () => void }) {
  const [tab, setTab] = useState<"all" | "recent">("all");
  const [category, setCategory] = useState<"all" | BoardCategoryId | "community">("all");
  const [filterText, setFilterText] = useState("");
  const query = filterText.trim().toLowerCase();

  const matchesFilter = (b: Branch) =>
    !query ||
    b.slug.toLowerCase().includes(query) ||
    b.name.toLowerCase().includes(query) ||
    b.description.toLowerCase().includes(query);

  const yours = ctx.me ? ctx.branches.filter((b) => b.joined && matchesFilter(b)) : [];
  const allFiltered = ctx.branches.filter(matchesFilter);
  const communityBoards = allFiltered.filter((b) => getBoardCategory(b.slug) === "community");

  const sections: { id: BoardCategoryId | "community"; label: string; boards: Branch[] }[] = [
    ...BOARD_CATEGORIES.map((c) => {
      const boards = allFiltered.filter((b) => getBoardCategory(b.slug) === c.id);
      if (c.id === "cities") {
        // Keep top metros (NYC, LA, Chicago, ...) first even though lasvegas holds ID 1
        const vegasIdx = boards.findIndex((b) => b.slug === "lasvegas");
        if (vegasIdx === 0 && boards.length > 20) {
          const [vegas] = boards.splice(0, 1);
          if (vegas) boards.splice(Math.min(22, boards.length), 0, vegas);
        }
      }
      return {
        id: c.id as BoardCategoryId | "community",
        label: c.label,
        boards,
      };
    }),
    ...(communityBoards.length > 0
      ? [{ id: "community" as const, label: "Community Created", boards: communityBoards }]
      : []),
  ].filter((sec) => sec.boards.length > 0);

  const visibleSections =
    category === "all" ? sections : sections.filter((sec) => sec.id === category);

  const recentVisits = readRecentlyVisitedBoards(12)
    .map((v) => {
      const branch = ctx.branches.find((b) => b.slug.toLowerCase() === v.slug);
      return branch ? { branch, visitedAt: v.visitedAt } : null;
    })
    .filter((x): x is { branch: Branch; visitedAt: string } => Boolean(x));

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div>
          <h1 className="font-serif-display text-2xl font-bold">Boards</h1>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            {ctx.branches.length} communities organized by topic
          </p>
        </div>
        <button type="button" onClick={openBranchForm} className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
          <Plus size={16} aria-hidden /> Create board
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1" role="tablist" aria-label="Boards sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "all"}
            onClick={() => setTab("all")}
            className={`rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ${tab === "all" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
          >
            All Boards
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "recent"}
            onClick={() => setTab("recent")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ${tab === "recent" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
          >
            <History size={14} aria-hidden />
            Recently Visited
            {recentVisits.length > 0 && (
              <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${tab === "recent" ? "bg-black/20 text-[var(--on-accent)]" : "bg-[var(--surface2)] text-[var(--dim)]"}`}>
                {recentVisits.length}
              </span>
            )}
          </button>
        </div>

        {tab === "recent" ? (
          <AppLink ctx={ctx} view={{ kind: "history" }} className="text-xs font-semibold text-[var(--accent)] hover:underline">
            Full page history →
          </AppLink>
        ) : (
          <div className="relative w-full sm:w-auto sm:min-w-[200px] sm:max-w-xs sm:flex-1">
            <Search size={14} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
            <input
              type="search"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter boards…"
              aria-label="Filter boards"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-8 pr-8 text-[16px] sm:text-sm focus:border-[var(--accent)] focus:outline-none"
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText("")}
                aria-label="Clear filter"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--dim)] hover:text-[var(--text)]"
              >
                <X size={14} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>

      {tab === "recent" ? (
        recentVisits.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title="No recently visited boards yet"
              body="Communities you open will appear here so you can jump right back in."
              action={
                <button type="button" onClick={() => setTab("all")} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                  Browse boards
                </button>
              }
            />
          </div>
        ) : (
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            {recentVisits.map(({ branch, visitedAt }) => (
              <div key={branch.id} className="flex flex-col gap-1">
                <BranchCard ctx={ctx} branch={branch} />
                <span className="px-1 text-[11px] text-[var(--dim)]">Visited {timeAgo(visitedAt)}</span>
              </div>
            ))}
          </div>
        )
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter by topic">
            <button
              type="button"
              onClick={() => setCategory("all")}
              aria-pressed={category === "all"}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${category === "all" ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}
            >
              All ({allFiltered.length})
            </button>
            {sections.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => setCategory(sec.id)}
                aria-pressed={category === sec.id}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${category === sec.id ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}
              >
                {sec.label} ({sec.boards.length})
              </button>
            ))}
          </div>

          {ctx.me && category === "all" && yours.length > 0 && (
            <section className="mt-5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Your Boards</h2>
                <span className="text-xs text-[var(--dim)]">{yours.length} joined</span>
              </div>
              <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                {yours.map((b) => <BranchCard key={`joined-${b.id}`} ctx={ctx} branch={b} />)}
              </div>
            </section>
          )}

          {visibleSections.length === 0 ? (
            <div className="mt-5">
              <EmptyState
                title={`No boards match “${filterText.trim()}”`}
                body="Try a different keyword or start a brand-new board for this topic."
                action={
                  <button type="button" onClick={openBranchForm} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                    Create board
                  </button>
                }
              />
            </div>
          ) : (
            <div className="mt-5 space-y-6">
              {visibleSections.map((sec) => {
                const limitInAll =
                  category === "all" && !query && (sec.id === "cities" || sec.id === "globalcities")
                    ? 12
                    : sec.boards.length;
                const shown = sec.boards.slice(0, limitInAll);
                const hiddenCount = sec.boards.length - shown.length;
                return (
                  <section key={sec.id}>
                    <div className="flex items-center justify-between border-b border-[var(--border)]/60 pb-1.5">
                      <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">{sec.label}</h2>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-[var(--dim)]">{sec.boards.length}</span>
                        {hiddenCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setCategory(sec.id)}
                            className="text-xs font-semibold text-[var(--accent)] hover:underline"
                          >
                            View all →
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                      {shown.map((b) => <BranchCard key={b.id} ctx={ctx} branch={b} />)}
                    </div>
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setCategory(sec.id)}
                        className="mt-2.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 text-center text-xs font-semibold text-[var(--accent)] transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--surface2)]"
                      >
                        Show all {sec.boards.length} {sec.label} (+{hiddenCount} more) →
                      </button>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function BranchCard({ ctx, branch }: { ctx: Ctx; branch: Branch }) {
  const join = useMutation({
    mutationFn: () => api.toggleJoin({ slug: branch.slug }),
    onSuccess: (r) => { ctx.invalidate(); ctx.notify(r.joined ? `Joined b/${branch.slug}.` : `Left b/${branch.slug}.`); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] transition-colors hover:border-[var(--accent)]/40">
      <div className="h-1.5" style={{ background: branch.accent }} aria-hidden />
      <div className="flex flex-1 flex-col p-3.5">
        <div className="flex items-start justify-between gap-2.5">
          <AppLink ctx={ctx} view={{ kind: "branch", slug: branch.slug }} className="min-w-0 text-left">
            <h3 className="flex items-center gap-1.5 truncate text-base font-bold leading-snug hover:text-[var(--accent)]">
              <span className="truncate">{branch.name}</span>
            </h3>
            <p className="text-xs font-semibold" style={{ color: branch.accent }}>b/{branch.slug}</p>
          </AppLink>
          {ctx.canWrite && (
          <button type="button" disabled={join.isPending} aria-pressed={branch.joined}
            onClick={() => ctx.needProfile(() => join.mutate())}
            className={`shrink-0 rounded-lg px-3 py-1 text-xs font-semibold transition-colors ${branch.joined ? "border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)]" : "bg-[var(--accent)] text-[var(--on-accent)] hover:opacity-90"}`}>
            {branch.joined ? "Joined" : "Join"}
          </button>
          )}
        </div>
        {branch.description && <p className="mt-1.5 line-clamp-2 text-sm text-[var(--dim)]">{branch.description}</p>}
        <p className="mt-auto flex items-center gap-3 pt-2.5 text-xs text-[var(--dim)]">
          <span className="inline-flex items-center gap-1"><Users size={13} aria-hidden /> {branch.memberCount} {branch.memberCount === 1 ? "member" : "members"}</span>
          <span className="inline-flex items-center gap-1"><MessageSquare size={13} aria-hidden /> {branch.threadCount} {branch.threadCount === 1 ? "post" : "posts"}</span>
        </p>
      </div>
    </article>
  );
}

export function BranchView({ ctx, slug }: { ctx: Ctx; slug: string }) {
  const [sort, setSort] = useState<Sort>("hot");
  const [showAbout, setShowAbout] = useState(false);
  const [selectedFlairId, setSelectedFlairId] = useState<string>("all");
  const branchQ = useQuery({ queryKey: ["branch", slug], queryFn: () => api.getBranch({ slug }) });
  const feed = useQuery({
    queryKey: ["feed", "branch", slug, sort],
    queryFn: () => api.getFeed({ scope: "branch", branchSlug: slug, sort, limit: 60 }),
  });
  const branch = branchQ.data?.branch ?? ctx.branches.find((b) => b.slug === slug) ?? null;
  useEffect(() => {
    setSelectedFlairId("all");
  }, [slug]);
  useEffect(() => {
    if (!branch) return;
    document.title = `b/${branch.slug} (${branch.name}) — Banyan`;
    updateHistoryTitle(`/b/${encodeURIComponent(branch.slug.toLowerCase())}`, branch.name, `b/${branch.slug}`);
  }, [branch]);
  if (branchQ.isPending && !branch) return <p className="py-16 text-center text-sm text-[var(--dim)]">Loading b/{slug}…</p>;
  if (!branch) return <EmptyState title={`b/${slug} doesn't exist`} />;
  const boardFlairs = branch.flairs ?? [];
  const activeFlairId = selectedFlairId === "all" || boardFlairs.some((f) => f.id === selectedFlairId)
    ? selectedFlairId
    : "all";
  const visibleThreads = (feed.data?.threads ?? []).filter(
    (t) => !t.nsfw && (activeFlairId === "all" || t.flair?.id === activeFlairId),
  );
  return (
    <div>
      <AppLink ctx={ctx} view={{ kind: "branches" }} className="mb-3 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-sm font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
        <ArrowLeft size={15} aria-hidden /> Boards
      </AppLink>
      <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="h-12 sm:h-14" style={bannerStyle(branch.accent, "canopy")} aria-hidden />
        <div className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="flex items-center gap-2 font-serif-display text-2xl font-bold leading-tight">
                <span>{branch.name}</span>
              </h1>
              <p className="text-sm font-semibold" style={{ color: branch.accent }}>b/{branch.slug}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <JoinButton ctx={ctx} branch={branch} />
              <button type="button" onClick={() => ctx.openThreadForm(branch.slug)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                <Plus size={15} aria-hidden /> Post
              </button>
              <button type="button" onClick={() => setShowAbout(!showAbout)} aria-expanded={showAbout}
                className={`inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold hover:bg-[var(--surface2)] ${showAbout ? "bg-[var(--surface2)]" : ""}`}>
                <Info size={14} aria-hidden /> {branch.isMod ? "About & Mod" : "About"}
              </button>
              <a href={`/b/${branch.slug}.rss`} target="_blank" rel="noreferrer"
                title={`Subscribe to b/${branch.slug} RSS`} aria-label={`Subscribe to b/${branch.slug} RSS`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--dim)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)]">
                <Rss size={14} aria-hidden /> RSS
              </a>
              <button
                type="button"
                title={`Follow @${branch.slug}@${typeof window !== "undefined" ? window.location.host : "example.com"} from Mastodon, Lemmy, or Threads`}
                aria-label={`Copy Fediverse handle for b/${branch.slug}`}
                onClick={() => {
                  const host = typeof window !== "undefined" ? window.location.host : "example.com";
                  const handle = `@${branch.slug}@${host}`;
                  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(handle).then(
                      () => ctx.notify(`Copied ${handle} — search it on Mastodon, Lemmy, or Threads to follow.`),
                      () => ctx.notify(`Fediverse handle: ${handle}`),
                    );
                  } else {
                    ctx.notify(`Fediverse handle: ${handle}`);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--dim)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)]"
              >
                <Globe size={14} aria-hidden /> Fediverse
              </button>
            </div>
          </div>
          {branch.description && <p className="mt-2 max-w-2xl text-sm text-[var(--text)]/90">{branch.description}</p>}
          <p className="mt-2 text-xs font-medium text-[var(--dim)]">
            {branch.memberCount} {branch.memberCount === 1 ? "member" : "members"} · {branch.threadCount} {branch.threadCount === 1 ? "post" : "posts"}
          </p>
        </div>
      </div>

      {showAbout && <BranchInfo ctx={ctx} branch={branch} modLog={branchQ.data?.modLog ?? []} />}

      <div className="mt-4 flex items-center justify-between border-b border-[var(--border)] pb-2.5">
        <span className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Threads</span>
        <SortBar sort={sort} setSort={setSort} />
      </div>
      {boardFlairs.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter posts by flair">
          <button
            type="button"
            aria-pressed={activeFlairId === "all"}
            onClick={() => setSelectedFlairId("all")}
            className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${activeFlairId === "all" ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}
          >
            All
          </button>
          {boardFlairs.map((flair) => {
            const active = activeFlairId === flair.id;
            return (
              <button
                key={flair.id}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedFlairId(active ? "all" : flair.id)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${active ? "border-transparent text-white" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]/60"}`}
                style={active ? { backgroundColor: flair.color } : undefined}
              >
                {!active && <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: flair.color }} />}
                {flair.label}
              </button>
            );
          })}
        </div>
      )}
      <div className="mt-3 space-y-2.5">
        {feed.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">Loading posts…</p>}
        {feed.data && visibleThreads.length === 0 && (
          activeFlairId !== "all" ? (
            <EmptyState
              title="No posts with this flair yet"
              action={
                <button type="button" onClick={() => setSelectedFlairId("all")} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-semibold hover:bg-[var(--surface2)]">
                  Show all posts
                </button>
              }
            />
          ) : (
            <EmptyState
              title="No posts yet"
              action={
                <button type="button" onClick={() => ctx.openThreadForm(branch.slug)} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">
                  Start a thread
                </button>
              }
            />
          )
        )}
        {visibleThreads.map((t) => <ThreadCard key={t.id} ctx={ctx} thread={t} />)}
        <RssSection ctx={ctx} branchSlug={branch.slug} />
      </div>
    </div>
  );
}

export function BranchInfo({ ctx, branch, modLog }: {
  ctx: Ctx; branch: Branch;
  modLog: ApiResponse<typeof api, "getBranch">["modLog"];
}) {
  const [editing, setEditing] = useState(false);
  const [description, setDescription] = useState(branch.description);
  const [rules, setRules] = useState(branch.rules);
  const [automodRules, setAutomodRules] = useState(branch.automodRules ?? "");
  const [accent, setAccent] = useState(branch.accent);
  const [flairs, setFlairs] = useState<BranchFlair[]>(branch.flairs ?? []);
  const [newFlairLabel, setNewFlairLabel] = useState("");
  const [newFlairColor, setNewFlairColor] = useState<string>(FLAIR_COLOR_PRESETS[0]);
  const [modHandle, setModHandle] = useState("");
  const [testSample, setTestSample] = useState("");
  const [testAi, setTestAi] = useState(false);
  const queue = useQuery({
    queryKey: ["modqueue", branch.slug],
    queryFn: () => api.getModQueue({ slug: branch.slug }),
    enabled: branch.isMod,
  });
  const parsedAutomod = parseAutoModRules(automodRules);
  const testResult = testSample.trim() || testAi
    ? evaluateAutoMod(automodRules, {
        kind: "thread",
        title: testSample,
        body: testSample,
        aiLabeled: testAi,
        accountAgeHours: 1,
        isMod: false,
      })
    : null;
  const addFlair = () => {
    const label = newFlairLabel.trim().slice(0, MAX_FLAIR_LABEL_LEN);
    if (!label) return;
    if (flairs.length >= MAX_BRANCH_FLAIRS) {
      ctx.notify(`Limit ${MAX_BRANCH_FLAIRS} flairs per board.`);
      return;
    }
    const baseId = slugifyFlairId(label);
    let id = baseId;
    let n = 2;
    const used = new Set(flairs.map((f) => f.id));
    while (used.has(id)) {
      id = `${baseId.slice(0, 28)}-${n++}`;
    }
    setFlairs((prev) => [...prev, { id, label, color: newFlairColor }]);
    setNewFlairLabel("");
  };
  const saveEdit = useMutation({
    mutationFn: () => api.updateBranch({ slug: branch.slug, description, rules, automodRules, accent, flairs }),
    onSuccess: () => { setEditing(false); ctx.invalidate(); ctx.notify("Saved."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const setMod = useMutation({
    mutationFn: ({ handle, add }: { handle: string; add: boolean }) =>
      api.setMod({ slug: branch.slug, handle: handle.trim().replace(/^@/, "").toLowerCase(), add }),
    onSuccess: (_r, vars) => {
      if (vars.add) setModHandle("");
      ctx.invalidate();
      ctx.notify(vars.add ? "Moderator added." : "Moderator removed.");
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  return (
    <section className="mt-4 space-y-4">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="flex items-center gap-2 font-serif-display text-xl font-bold"><ScrollText size={19} aria-hidden /> Rules</h2>
        {branch.rules
          ? <p className="mt-2 whitespace-pre-wrap text-base">{branch.rules}</p>
          : <p className="mt-2 text-base text-[var(--dim)]">No rules yet.</p>}
        {branch.flairs && branch.flairs.length > 0 && !editing && (
          <div className="mt-4">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <Tag size={14} aria-hidden /> Post flairs
            </h3>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {branch.flairs.map((flair) => (
                <span
                  key={flair.id}
                  className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold text-white"
                  style={{ backgroundColor: flair.color }}
                >
                  {flair.label}
                </span>
              ))}
            </div>
          </div>
        )}
        {branch.automodRules && (
          <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--accent)]">Transparent Plain-Text AutoMod Rules</p>
            <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap font-mono text-xs text-[var(--text)]/90">{branch.automodRules}</pre>
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
          <span className="font-semibold text-[var(--text)]">Open Web:</span>
          <a href={`/b/${branch.slug}.rss`} target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">b/{branch.slug}.rss</a>
          <span aria-hidden>·</span>
          <a href={`/b/${branch.slug}.json`} target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">b/{branch.slug}.json</a>
          <span aria-hidden>·</span>
          <a href={`/lite/b/${branch.slug}`} className="text-[var(--accent)] hover:underline">Old / Lite view</a>
        </div>
        <h3 className="mt-4 font-semibold">Moderators</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          {branch.owner ? `@${branch.owner.handle} (owner)` : "No owner listed"}
          {branch.mods.map((m) => ` · @${m.handle}`).join("")}
        </p>
        {branch.isMod && !editing && (
          <button
            type="button"
            onClick={() => {
              setDescription(branch.description);
              setRules(branch.rules);
              setAutomodRules(branch.automodRules ?? "");
              setAccent(branch.accent);
              setFlairs(branch.flairs ?? []);
              setNewFlairLabel("");
              setEditing(true);
            }}
            className="mt-3 rounded-full border border-[var(--accent)] px-4 py-1.5 text-sm font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)]"
          >
            Edit board, flairs &amp; AutoMod
          </button>
        )}
        {editing && (
          <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); saveEdit.mutate(); }}>
            <div>
              <label htmlFor="branch-desc" className="text-sm font-semibold">Description</label>
              <textarea id="branch-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} {...FIELDS.updateBranch.description}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm" />
            </div>
            <div>
              <label htmlFor="branch-rules" className="text-sm font-semibold">Rules</label>
              <textarea id="branch-rules" value={rules} onChange={(e) => setRules(e.target.value)} rows={3} {...FIELDS.updateBranch.rules}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm" />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="branch-new-flair" className="flex items-center gap-1.5 text-sm font-semibold">
                  <Tag size={14} aria-hidden /> Post flairs
                </label>
                <span className="text-xs text-[var(--dim)]">{flairs.length}/{MAX_BRANCH_FLAIRS}</span>
              </div>
              {flairs.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {flairs.map((flair) => (
                    <span
                      key={flair.id}
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold text-white"
                      style={{ backgroundColor: flair.color }}
                    >
                      <span>{flair.label}</span>
                      <button
                        type="button"
                        aria-label={`Remove flair ${flair.label}`}
                        onClick={() => setFlairs((prev) => prev.filter((f) => f.id !== flair.id))}
                        className="rounded-full p-0.5 hover:bg-black/20"
                      >
                        <X size={11} aria-hidden />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  id="branch-new-flair"
                  value={newFlairLabel}
                  maxLength={MAX_FLAIR_LABEL_LEN}
                  onChange={(e) => setNewFlairLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addFlair();
                    }
                  }}
                  placeholder="Add flair (e.g. News, Guide, Question)"
                  className="min-w-[180px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="flex items-center gap-1" role="group" aria-label="Flair color">
                  {FLAIR_COLOR_PRESETS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={`Select color ${color}`}
                      aria-pressed={newFlairColor === color}
                      onClick={() => setNewFlairColor(color)}
                      className={`h-5 w-5 rounded-full transition-transform ${newFlairColor === color ? "scale-110 ring-2 ring-[var(--text)] ring-offset-1 ring-offset-[var(--surface)]" : "opacity-80 hover:opacity-100"}`}
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  disabled={!newFlairLabel.trim() || flairs.length >= MAX_BRANCH_FLAIRS}
                  onClick={addFlair}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--surface2)] disabled:opacity-45"
                >
                  <Plus size={13} aria-hidden /> Add
                </button>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="branch-automod" className="text-sm font-semibold">Plain-text AutoMod rules <span className="font-normal text-[var(--dim)]">(transparent to members)</span></label>
                <button type="button" onClick={() => setAutomodRules((prev) => (prev.trim() ? prev : AUTOMOD_TEMPLATE))}
                  className="text-xs font-semibold text-[var(--accent)] hover:underline">
                  Load template
                </button>
              </div>
              <textarea id="branch-automod" value={automodRules} onChange={(e) => setAutomodRules(e.target.value)} rows={5} {...FIELDS.updateBranch.automodRules}
                placeholder={"block_word: scam, referral link\nflag_word: promo\nblock_domain: bit.ly\nblock_ai: true\nmin_account_age_hours: 12"}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-xs leading-relaxed" />
              {parsedAutomod.errors.length > 0 && (
                <p className="mt-1 text-xs font-medium text-[var(--danger)]">
                  Line {parsedAutomod.errors[0]!.line}: {parsedAutomod.errors[0]!.message}
                </p>
              )}
              <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <p className="text-xs font-semibold text-[var(--dim)]">Test your AutoMod rules live</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <input value={testSample} onChange={(e) => setTestSample(e.target.value)}
                    placeholder="Type a sample post title, comment, or URL…"
                    className="min-w-[200px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs" />
                  <label className="flex items-center gap-1.5 text-xs">
                    <input type="checkbox" checked={testAi} onChange={(e) => setTestAi(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--accent)]" />
                    AI-labeled
                  </label>
                </div>
                {testResult && (
                  <p className={`mt-1.5 text-xs font-semibold ${testResult.action === "block" ? "text-[var(--danger)]" : testResult.action === "flag" ? "text-[var(--marigold)]" : "text-[var(--accent)]"}`}>
                    Result: {testResult.action.toUpperCase()}{testResult.reason ? ` — ${testResult.reason}` : " (passes all rules)"}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <label htmlFor="branch-accent" className="text-sm font-semibold">Color</label>
              <input id="branch-accent" type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="h-10 w-14 rounded-lg border border-[var(--border)] bg-transparent" />
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={saveEdit.isPending || parsedAutomod.errors.length > 0} className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">Save</button>
              <button type="button" onClick={() => setEditing(false)} className="rounded-full px-3 py-2 font-semibold text-[var(--dim)]">Cancel</button>
            </div>
          </form>
        )}
        {branch.isOwner && (
          <form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (modHandle.trim()) setMod.mutate({ handle: modHandle, add: true }); }}>
            <label htmlFor="mod-handle" className="text-sm font-semibold">Add moderator</label>
            <input id="mod-handle" value={modHandle} onChange={(e) => setModHandle(e.target.value)} placeholder="@handle"
              className="min-w-36 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm" />
            <button type="submit" disabled={setMod.isPending || !modHandle.trim()} className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-sm font-semibold text-[var(--on-accent)]">Add</button>
          </form>
        )}
        {branch.isOwner && branch.mods.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {branch.mods.map((m) => (
              <button key={m.id} type="button" disabled={setMod.isPending}
                onClick={() => setMod.mutate({ handle: m.handle, add: false })}
                className="rounded-lg border border-[var(--border)] px-3 py-1 text-xs font-medium hover:bg-[var(--surface2)]">
                Remove @{m.handle} as moderator
              </button>
            ))}
          </div>
        )}
      </div>

      {branch.isMod && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="flex items-center gap-2 font-serif-display text-xl font-bold"><Shield size={19} aria-hidden /> Reports</h2>
          {queue.isPending && <p className="mt-3 text-[var(--dim)]">Loading queue…</p>}
          {queue.data && queue.data.reports.filter((r) => r.status === "open").length === 0 && (
            <p className="mt-3 text-[var(--dim)]">No open reports.</p>
          )}
          <div className="mt-3 space-y-3">
            {queue.data?.reports.map((r) => <ReportRow key={r.id} ctx={ctx} report={r} />)}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="flex items-center gap-2 font-serif-display text-xl font-bold"><Rss size={18} aria-hidden /> RSS Feeds</h2>
        <p className="mt-1 text-xs text-[var(--dim)]">
          Subscribe to this board at <a href={`/api/rss/board/${branch.slug}.xml`} target="_blank" rel="noreferrer" className="font-semibold text-[var(--accent)] hover:underline">/api/rss/board/{branch.slug}.xml</a>
        </p>
        <div className="mt-3"><RssManager ctx={ctx} branchSlug={branch.slug} /></div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="font-serif-display text-xl font-bold">Moderation history</h2>
        {modLog.length === 0 && <p className="mt-3 text-base text-[var(--dim)]">Nothing yet.</p>}
        <ul className="mt-3 space-y-2.5">
          {modLog.map((l) => (
            <li key={l.id} className="text-base">
              <span className="font-semibold capitalize">{l.action}</span>
              {l.targetType && <span className="text-[var(--dim)]"> · {l.targetType === "thread" ? "post" : l.targetType === "branch" ? "board" : l.targetType}{l.targetId ? ` #${l.targetId}` : ""}</span>}
              {l.actorHandle && <span className="text-[var(--dim)]"> · by @{l.actorHandle}</span>}
              <span className="text-[var(--dim)]"> · {timeAgo(l.createdAt)}</span>
              {l.reason && <span className="block text-[var(--dim)]">“{l.reason}”</span>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

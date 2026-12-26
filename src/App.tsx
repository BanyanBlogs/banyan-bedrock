import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, useSpaceViewer } from "./local-sdk";
import {
  Bell, ChevronDown, Clock, Compass, FileText, History, Home, Info, LogOut, Menu, Moon, Pencil, Plus, Search,
  Settings, Shield, Sparkles, Star, Sun, TrendingUp, UserRound, Users, X,
} from "lucide-react";
import { api, apiMode } from "./api";
import { getBoardCategory } from "./api/starter-boards";
import { rssApi } from "./rss-client";
import {
  errMsg, loadDraftsFor, removeDraftById, upsertDraft,
  type Ctx, type Draft, type Sort, type View,
} from "./app/shared";
import { pathToView, viewTitle, viewToPath } from "./app/routing";
import { readRecentlyVisitedBoards, recordHistory, type RecentBoardVisit } from "./app/history";
import { AppLink, Avatar, BanyanMark, BottomTab, EmptyState, MenuItem, PlantStarters, Sheet, SidebarItem } from "./components/ui";
import { FeedView } from "./views/FeedView";
import { BranchesView, BranchView } from "./views/BranchesViews";
import { ThreadView } from "./views/ThreadView";
import { AboutView, DraftsView, HashtagView, HistoryView, ProfileView, SavedView, SearchView } from "./views/ProfileAndDiscoveryViews";

const InboxView = lazy(() => import("./views/InboxView"));
const ModToolsView = lazy(() => import("./views/ModToolsView"));
const SettingsView = lazy(() => import("./views/SettingsView"));
const ProfileForm = lazy(() => import("./components/Forms").then((m) => ({ default: m.ProfileForm })));
const BranchForm = lazy(() => import("./components/Forms").then((m) => ({ default: m.BranchForm })));
const ThreadForm = lazy(() => import("./components/Forms").then((m) => ({ default: m.ThreadForm })));

function ViewLoading() {
  return <p className="py-12 text-center text-sm text-[var(--dim)]">Loading…</p>;
}

export function App() {
  useSpaceViewer();
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>(() =>
    typeof window !== "undefined" ? pathToView(window.location.pathname, window.location.search) : { kind: "feed" },
  );
  const [scope, setScope] = useState<"home" | "open" | "for_you" | "following" | "news">("open");
  const [defaultSort, setDefaultSort] = useState<Sort>(() => {
    try {
      const s = localStorage.getItem("banyan-default-sort");
      return s === "new" || s === "top" || s === "active" || s === "hot" ? s : "hot";
    } catch { return "hot"; }
  });
  const [sort, setSort] = useState<Sort>(defaultSort);
  const [compact, setCompact] = useState<boolean>(() => {
    try { return localStorage.getItem("banyan-density") === "compact"; } catch { return false; }
  });
  const [notice, setNotice] = useState("");
  const [sheet, setSheet] = useState<null | "profile" | "branch" | "thread">(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const [inboxSeenTick, setInboxSeenTick] = useState(0);
  const [threadBranch, setThreadBranch] = useState<string | undefined>(undefined);
  const [threadDraft, setThreadDraft] = useState<{ id?: string; title?: string; body?: string; linkUrl?: string } | null>(null);
  const [draftsTick, setDraftsTick] = useState(0);
  const [recentBoards, setRecentBoards] = useState<RecentBoardVisit[]>(() => readRecentlyVisitedBoards(5));
  const [oled, setOled] = useState<boolean>(() => {
    try { return localStorage.getItem("banyan-theme") === "dark"; } catch { return false; }
  });

  useEffect(() => {
    const onSeen = () => setInboxSeenTick((n) => n + 1);
    window.addEventListener("banyan-inbox-seen", onSeen);
    return () => window.removeEventListener("banyan-inbox-seen", onSeen);
  }, []);

  useEffect(() => {
    try { localStorage.setItem("banyan-theme", oled ? "dark" : "light"); } catch { /* private mode */ }
    document.documentElement.dataset.oled = oled ? "true" : "false";
    const schemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (schemeMeta) schemeMeta.setAttribute("content", oled ? "dark" : "only light");
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute("content", oled ? "#000000" : "#fdfefd");
  }, [oled]);
  useEffect(() => {
    try { localStorage.setItem("banyan-density", compact ? "compact" : "comfortable"); } catch { /* private mode */ }
  }, [compact]);
  useEffect(() => {
    try { localStorage.setItem("banyan-default-sort", defaultSort); } catch { /* private mode */ }
  }, [defaultSort]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 4200);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => { window.scrollTo({ top: 0 }); setAccountMenuOpen(false); }, [view]);
  useEffect(() => {
    if (!accountMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAccountMenuOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [accountMenuOpen]);

  const toggleOnlineHeader = useMutation({
    mutationFn: (showOnline: boolean) => {
      if (!me) throw new Error("Sign in first.");
      return api.saveProfile({
        handle: me.handle,
        name: me.name,
        bio: me.bio,
        location: me.location,
        theme: me.theme,
        pattern: me.pattern,
        hideFromSearch: me.hideFromSearch,
        activityVisibility: me.activityVisibility,
        dmPolicy: me.dmPolicy,
        showOnline,
      });
    },
    onSuccess: (r) => {
      invalidate();
      setNotice(r.profile.showOnline ? "Online status: On" : "Online status: Off");
    },
    onError: (e) => setNotice(errMsg(e)),
  });

  const signOutHeader = useMutation({
    mutationFn: () => api.signOut({}),
    onSuccess: () => {
      void import("./lib/firebase-auth").then((m) => m.signOutFirebase()).catch(() => undefined);
      setAccountMenuOpen(false);
      resetSessionCache();
      setNotice("Signed out.");
      go({ kind: "feed" });
    },
    onError: (e) => setNotice(errMsg(e)),
  });

  const bootstrap = useQuery({ queryKey: ["bootstrap"], queryFn: () => api.bootstrap({}), staleTime: 60_000 });
  const me = bootstrap.data?.me ?? null;
  const branches = bootstrap.data?.branches ?? [];
  const isAnyMod = branches.some((b) => b.isMod);

  const inboxSummaryQ = useQuery({
    queryKey: ["inbox"],
    queryFn: () => api.getInbox({}),
    enabled: !!me,
    staleTime: 60_000,
    refetchInterval: 300_000,
    refetchIntervalInBackground: false,
  });
  const chatsSummaryQ = useQuery({
    queryKey: ["chats"],
    queryFn: () => api.getChats({}),
    enabled: !!me,
    staleTime: 60_000,
    refetchInterval: 300_000,
    refetchIntervalInBackground: false,
  });

  const inboxUnreadCount = useMemo(() => {
    if (!me) return 0;
    const dmUnread = chatsSummaryQ.data?.totalUnread ?? 0;
    let seenAt = 0;
    try {
      seenAt = Number(localStorage.getItem(`banyan-inbox-seen-${me.handle}`) || "0");
    } catch { seenAt = 0; }
    const unreadReplies = (inboxSummaryQ.data?.replies ?? []).filter((r) => +new Date(r.createdAt) > seenAt).length;
    return dmUnread + unreadReplies;
  }, [me, chatsSummaryQ.data?.totalUnread, inboxSummaryQ.data?.replies, inboxSeenTick]);

  const invalidate = () => { void queryClient.invalidateQueries(); };
  const resetSessionCache = () => {
    queryClient.clear();
    void queryClient.invalidateQueries();
  };

  const needProfile = (then: () => void) => {
    if (bootstrap.data && !bootstrap.data.canWrite) {
      setNotice("You have view-only access here.");
      return;
    }
    if (me) { then(); return; }
    setNotice("Sign in to do that.");
    setSheet("profile");
  };

  const myDrafts = useMemo(() => loadDraftsFor(me?.handle), [me?.handle, draftsTick]);
  const refreshDrafts = () => setDraftsTick((n) => n + 1);

  const openThreadForm = (slug?: string, draft?: { id?: string; title?: string; body?: string; linkUrl?: string }) =>
    needProfile(() => { setThreadBranch(slug); setThreadDraft(draft ?? null); setSheet("thread"); });

  // Best-effort sync of localStorage threads to the RSS backend for XML export (only needed in local mode)
  useEffect(() => {
    if (apiMode !== "local" || !bootstrap.data || branches.length === 0) return;
    let cancelled = false;
    void api.getFeed({ scope: "open", sort: "new", limit: 100 }).then((res) => {
      if (cancelled) return;
      const bySlug = new Map<string, typeof res.threads>();
      for (const t of res.threads) {
        if (t.isProfilePost || !t.branchSlug) continue;
        const list = bySlug.get(t.branchSlug) ?? [];
        list.push(t);
        bySlug.set(t.branchSlug, list);
      }
      void rssApi.syncBoards(
        branches.map((b) => ({
          slug: b.slug,
          name: b.name,
          description: b.description,
          threads: (bySlug.get(b.slug) ?? []).filter((t) => !t.nsfw).map((t) => ({
            id: t.id,
            title: t.title,
            body: t.body,
            authorHandle: t.author.handle,
            linkUrl: t.linkUrl,
            createdAt: t.createdAt,
          })),
        })),
      );
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [bootstrap.data, branches]);

  useEffect(() => {
    const onPopState = () => {
      setView(pathToView(window.location.pathname, window.location.search));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const title = viewTitle(view);
    document.title = title;
    const cleanTitle = title.replace(/\s+—\s+Banyan$/, "");
    recordHistory({
      path: viewToPath(view),
      kind: view.kind,
      title: cleanTitle,
      subtitle:
        view.kind === "branch"
          ? `b/${view.slug}`
          : view.kind === "profile"
            ? `@${view.handle}`
            : view.kind === "hashtag"
              ? `#${view.tag}`
              : view.kind === "thread" && view.branchSlug
                ? `b/${view.branchSlug}`
                : undefined,
    });
    setRecentBoards(readRecentlyVisitedBoards(5));
  }, [view]);

  useEffect(() => {
    const syncRecent = () => setRecentBoards(readRecentlyVisitedBoards(5));
    window.addEventListener("banyan:history", syncRecent);
    return () => window.removeEventListener("banyan:history", syncRecent);
  }, []);

  const recentBranchList = useMemo(
    () =>
      recentBoards
        .map((v) => branches.find((b) => b.slug.toLowerCase() === v.slug))
        .filter((b): b is (typeof branches)[number] => Boolean(b)),
    [recentBoards, branches],
  );

  const go = (v: View) => {
    setView(v);
    if (typeof window !== "undefined") {
      const target = viewToPath(v);
      const current = `${window.location.pathname}${window.location.search}`;
      if (target !== current) {
        window.history.pushState(null, "", target);
      }
    }
  };

  const ctx: Ctx = {
    me, branches, go, invalidate, resetSessionCache,
    notify: setNotice,
    needProfile,
    openThreadForm,
    openProfileForm: () => setSheet("profile"),
    canWrite: bootstrap.data?.canWrite ?? true,
    compact,
    oled,
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const activeBoardSlug =
    view.kind === "branch" ? view.slug : view.kind === "thread" ? view.branchSlug : undefined;

  return (
    <div data-oled={oled ? "true" : "false"} className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--surface)" />
      <header className="fixed inset-x-0 top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)] pt-safe">
        <div className="flex h-14 w-full items-center gap-2 px-3 sm:gap-3 lg:px-5">
          <button type="button" onClick={() => setMenuOpen(true)} aria-label="Open menu"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)] lg:hidden">
            <Menu size={20} aria-hidden />
          </button>

          <AppLink ctx={ctx} view={{ kind: "feed" }} ariaLabel="Banyan home"
            className="flex shrink-0 items-center gap-2 rounded-lg px-1 py-1 hover:bg-[var(--surface2)]">
            <BanyanMark size={26} />
            <span className="font-serif-display text-xl font-bold tracking-tight">Banyan</span>
          </AppLink>

          <button type="button" onClick={() => go({ kind: "search" })} aria-label="Search Banyan"
            className="mx-auto flex h-9 min-w-0 max-w-md flex-1 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-left text-sm text-[var(--dim)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--text)]">
            <Search size={15} aria-hidden className="shrink-0 opacity-75" />
            <span className="truncate sm:hidden">Search…</span>
            <span className="hidden truncate sm:inline">Search boards, posts, #tags…</span>
          </button>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {!me && (
              <button type="button" onClick={() => setOled(!oled)} aria-pressed={oled}
                aria-label={oled ? "Switch to light mode" : "Switch to dark mode"}
                title={oled ? "Light mode" : "Dark mode"}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--dim)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                {oled ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
              </button>
            )}

            <button type="button"
              onClick={() => ctx.openThreadForm(activeBoardSlug)}
              className="hidden h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-semibold text-[var(--on-accent)] transition-opacity hover:opacity-90 sm:flex">
              <Plus size={16} aria-hidden /> Create
            </button>

            {me ? (
              <div ref={accountMenuRef} className="relative">
                <button type="button"
                  onClick={() => setAccountMenuOpen((o) => !o)}
                  aria-haspopup="menu" aria-expanded={accountMenuOpen}
                  aria-label={`Account menu for @${me.handle}`}
                  className="flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 text-sm font-semibold transition-colors hover:bg-[var(--surface2)] sm:px-2.5">
                  <Avatar profile={me} size={22} showStatus />
                  <span className="hidden max-w-28 truncate md:inline">@{me.handle}</span>
                  <ChevronDown size={14} aria-hidden className={`text-[var(--dim)] transition-transform ${accountMenuOpen ? "rotate-180" : ""}`} />
                </button>

                {accountMenuOpen && (
                  <div role="menu" aria-label="Account"
                    className="absolute right-0 top-full z-50 mt-2 w-60 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-xl">
                    <button type="button" role="menuitem"
                      onClick={() => { setAccountMenuOpen(false); go({ kind: "profile", handle: me.handle }); }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--surface2)]">
                      <Avatar profile={me} size={30} showStatus />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-[var(--text)]">View Profile</span>
                        <span className="block truncate text-xs text-[var(--dim)]">@{me.handle}</span>
                      </span>
                    </button>

                    <button type="button" role="menuitem"
                      onClick={() => { setAccountMenuOpen(false); setSheet("profile"); }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
                      <Pencil size={16} aria-hidden className="text-[var(--dim)]" /> Edit Profile
                    </button>

                    <button type="button" role="menuitem"
                      onClick={() => { setAccountMenuOpen(false); go({ kind: "drafts" }); }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
                      <FileText size={16} aria-hidden className="text-[var(--dim)]" />
                      <span className="flex-1">Drafts</span>
                      {myDrafts.length > 0 && (
                        <span className="rounded-md bg-[var(--surface2)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--dim)]">
                          {myDrafts.length}
                        </span>
                      )}
                    </button>

                    <button type="button" role="menuitem"
                      onClick={() => { setAccountMenuOpen(false); go({ kind: "saved" }); }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
                      <Star size={16} aria-hidden className="text-[var(--dim)]" /> Saved
                    </button>

                    <button type="button" role="menuitem"
                      onClick={() => { setAccountMenuOpen(false); go({ kind: "history" }); }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
                      <History size={16} aria-hidden className="text-[var(--dim)]" /> Recently Visited
                    </button>

                    <div className="my-1.5 border-t border-[var(--border)]" aria-hidden />

                    <button type="button" role="menuitemcheckbox" aria-checked={me.showOnline}
                      disabled={toggleOnlineHeader.isPending}
                      onClick={() => toggleOnlineHeader.mutate(!me.showOnline)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
                      <span aria-hidden className={`ml-0.5 mr-0.5 h-3 w-3 rounded-full ${me.showOnline ? "bg-emerald-500" : "border border-[var(--dim)] bg-transparent"}`} />
                      <span className="flex-1">Online Status</span>
                      <span className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${me.showOnline ? "bg-emerald-500" : "bg-[var(--border)]"}`}>
                        <span className={`h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${me.showOnline ? "translate-x-4" : "translate-x-0"}`} />
                      </span>
                    </button>

                    <button type="button" role="menuitemcheckbox" aria-checked={oled}
                      onClick={() => setOled(!oled)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
                      {oled ? <Sun size={16} aria-hidden className="text-[var(--dim)]" /> : <Moon size={16} aria-hidden className="text-[var(--dim)]" />}
                      <span className="flex-1">Dark Mode</span>
                      <span className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${oled ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}>
                        <span className={`h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${oled ? "translate-x-4" : "translate-x-0"}`} />
                      </span>
                    </button>

                    <button type="button" role="menuitem"
                      onClick={() => { setAccountMenuOpen(false); go({ kind: "settings" }); }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
                      <Settings size={16} aria-hidden className="text-[var(--dim)]" /> Settings
                    </button>

                    {isAnyMod && (
                      <button type="button" role="menuitem"
                        onClick={() => { setAccountMenuOpen(false); go({ kind: "mod" }); }}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--accent)] transition-colors hover:bg-[var(--surface2)]">
                        <Shield size={16} aria-hidden /> Moderation
                      </button>
                    )}

                    <div className="my-1.5 border-t border-[var(--border)]" aria-hidden />

                    <button type="button" role="menuitem" disabled={signOutHeader.isPending}
                      onClick={() => signOutHeader.mutate()}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--danger)]">
                      <LogOut size={16} aria-hidden className="text-[var(--dim)]" /> Log Out
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button type="button"
                onClick={() => ctx.canWrite ? setSheet("profile") : setNotice("You have view-only access here.")}
                aria-label="Sign in or create profile"
                className="flex h-9 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 text-sm font-semibold transition-colors hover:bg-[var(--surface2)] sm:px-2.5">
                <UserRound size={16} aria-hidden className="text-[var(--dim)]" />
                <span className="hidden sm:inline">Sign in</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="flex w-full px-3 pb-28 pt-[calc(4.5rem+env(safe-area-inset-top,0px))] sm:px-4 lg:px-0 lg:pb-12 lg:pt-[calc(3.5rem+env(safe-area-inset-top,0px))]">
        <aside aria-label="Sidebar" className="hidden w-60 shrink-0 border-r border-[var(--border)] lg:block">
          <div className="sticky top-14 max-h-[calc(100vh-3.5rem)] space-y-3 overflow-y-auto px-3 py-4">
            <nav aria-label="Primary" className="space-y-0.5">
              <SidebarItem icon={<Home size={16} aria-hidden />} label="Home"
                active={view.kind === "feed" && scope !== "for_you" && (sort === "hot" || sort === "new")}
                onClick={() => { setScope("open"); setSort("hot"); go({ kind: "feed" }); }} />
              <SidebarItem icon={<Sparkles size={16} aria-hidden />} label="For You"
                active={view.kind === "feed" && scope === "for_you"}
                onClick={() => { setScope("for_you"); go({ kind: "feed" }); }} />
              <SidebarItem icon={<TrendingUp size={16} aria-hidden />} label="Popular"
                active={view.kind === "feed" && scope !== "for_you" && sort === "top"}
                onClick={() => { setScope("open"); setSort("top"); go({ kind: "feed" }); }} />
              <SidebarItem icon={<Clock size={16} aria-hidden />} label="Active"
                active={view.kind === "feed" && scope !== "for_you" && sort === "active"}
                onClick={() => { setScope("open"); setSort("active"); go({ kind: "feed" }); }} />
              <SidebarItem icon={<Compass size={16} aria-hidden />} label="Boards"
                active={view.kind === "branches"}
                onClick={() => go({ kind: "branches" })} />
              <SidebarItem
                icon={
                  <span className="relative inline-flex">
                    <Bell size={16} aria-hidden />
                    {inboxUnreadCount > 0 && (
                      <span className="absolute -right-1.5 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[9px] font-bold text-[var(--on-accent)]">
                        {inboxUnreadCount > 9 ? "9+" : inboxUnreadCount}
                      </span>
                    )}
                  </span>
                }
                label="Inbox"
                active={view.kind === "inbox"}
                onClick={() => go({ kind: "inbox" })} />
              <SidebarItem icon={<History size={16} aria-hidden />} label="Recently Visited"
                active={view.kind === "history"}
                onClick={() => go({ kind: "history" })} />
              {me && (
                <SidebarItem icon={<Star size={16} aria-hidden />} label="Saved"
                  active={view.kind === "saved"}
                  onClick={() => go({ kind: "saved" })} />
              )}
              {isAnyMod && (
                <SidebarItem icon={<Shield size={16} aria-hidden />} label="Moderation"
                  active={view.kind === "mod"}
                  onClick={() => go({ kind: "mod" })} />
              )}
              <SidebarItem icon={<Settings size={16} aria-hidden />} label="Settings"
                active={view.kind === "settings"}
                onClick={() => go({ kind: "settings" })} />
              <SidebarItem icon={<Info size={16} aria-hidden />} label="About"
                active={view.kind === "about"}
                onClick={() => go({ kind: "about" })} />
              <a href="/lite"
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--dim)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                <FileText size={16} aria-hidden />
                <span>Old / Lite view</span>
              </a>
            </nav>

            {recentBranchList.length > 0 && (
              <div className="border-t border-[var(--border)] pt-3">
                <div className="mb-1.5 flex items-center justify-between px-2.5">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Recently Visited</h2>
                  <button type="button" onClick={() => go({ kind: "history" })}
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline">
                    All
                  </button>
                </div>
                <div className="space-y-0.5">
                  {recentBranchList.map((b) => {
                    const isActive = view.kind === "branch" && view.slug === b.slug;
                    return (
                      <AppLink key={`recent-${b.id}`} ctx={ctx} view={{ kind: "branch", slug: b.slug }}
                        ariaCurrent={isActive ? "page" : undefined}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${isActive ? "bg-[var(--surface2)] font-semibold text-[var(--text)]" : "text-[var(--text)]/85 hover:bg-[var(--surface2)]/70"}`}>
                        <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold text-white" style={{ background: b.accent }}>
                          {b.name.trim()[0]?.toUpperCase() ?? "b"}
                        </span>
                        <span className="min-w-0 flex-1 truncate">b/{b.slug}</span>
                      </AppLink>
                    );
                  })}
                </div>
              </div>
            )}

            {branches.length > 0 && (
              <div className="border-t border-[var(--border)] pt-3">
                <div className="mb-1.5 flex items-center justify-between px-2.5">
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
                    {me && branches.some((b) => b.joined) ? "Your boards" : "Featured boards"}
                  </h2>
                  <button type="button" onClick={() => needProfile(() => setSheet("branch"))}
                    aria-label="Start a board" title="Start a board"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                    <Plus size={14} aria-hidden />
                  </button>
                </div>
                <div className="space-y-0.5">
                  {(me && branches.some((b) => b.joined)
                    ? branches.filter((b) => b.joined)
                    : branches.filter((b) => getBoardCategory(b.slug) === "featured").length > 0
                      ? branches.filter((b) => getBoardCategory(b.slug) === "featured")
                      : branches.slice(0, 8)
                  ).map((b) => {
                    const isActive = view.kind === "branch" && view.slug === b.slug;
                    return (
                      <AppLink key={b.id} ctx={ctx} view={{ kind: "branch", slug: b.slug }}
                        ariaCurrent={isActive ? "page" : undefined}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${isActive ? "bg-[var(--surface2)] font-semibold text-[var(--text)]" : "text-[var(--text)]/85 hover:bg-[var(--surface2)]/70"}`}>
                        <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold text-white" style={{ background: b.accent }}>
                          {b.name.trim()[0]?.toUpperCase() ?? "b"}
                        </span>
                        <span className="min-w-0 flex-1 truncate">b/{b.slug}</span>
                        <span className="shrink-0 text-[11px] text-[var(--dim)]">{b.threadCount}</span>
                      </AppLink>
                    );
                  })}
                </div>

                {branches.length > 8 && (
                  <button
                    type="button"
                    onClick={() => go({ kind: "branches" })}
                    className="mt-2 flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--surface2)]/70"
                  >
                    <span>Browse all {branches.length} boards</span>
                    <span aria-hidden>→</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </aside>

        <main className="min-w-0 flex-1 lg:px-6 lg:py-4">
          <div className="w-full max-w-5xl">
          {bootstrap.isPending && <p className="py-16 text-center text-sm text-[var(--dim)]">Loading…</p>}
          {bootstrap.error && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <p className="font-semibold">Banyan couldn't load.</p>
              <p className="mt-1 text-sm text-[var(--dim)]">{errMsg(bootstrap.error)}</p>
              <button type="button" onClick={() => void bootstrap.refetch()} className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">Try again</button>
            </div>
          )}
          {bootstrap.data && branches.length === 0 && (
            <EmptyState
              title="No boards yet"
              body=""
              action={<PlantStarters ctx={ctx} />}
            />
          )}
          {bootstrap.data && branches.length > 0 && (
            <>
              {view.kind === "feed" && (
                <FeedView ctx={ctx} scope={scope} setScope={setScope} sort={sort} setSort={setSort} />
              )}
              {view.kind === "branches" && <BranchesView ctx={ctx} openBranchForm={() => needProfile(() => setSheet("branch"))} />}
              {view.kind === "branch" && <BranchView key={view.slug} ctx={ctx} slug={view.slug} />}
              {view.kind === "thread" && <ThreadView key={view.id} ctx={ctx} id={view.id} />}
              {view.kind === "profile" && <ProfileView key={view.handle} ctx={ctx} handle={view.handle} />}
              {view.kind === "search" && <SearchView ctx={ctx} />}
              {view.kind === "hashtag" && <HashtagView key={view.tag} ctx={ctx} tag={view.tag} />}
              {view.kind === "saved" && <SavedView key={me?.id ?? "anon"} ctx={ctx} />}
              {view.kind === "history" && <HistoryView ctx={ctx} />}
              {view.kind === "drafts" && (
                <DraftsView
                  key={me?.id ?? "anon"}
                  ctx={ctx}
                  drafts={myDrafts}
                  onDelete={(id) => { removeDraftById(id); refreshDrafts(); setNotice("Draft deleted."); }}
                />
              )}
              {view.kind === "inbox" && <Suspense fallback={<ViewLoading />}><InboxView key={me?.id ?? "anon"} ctx={ctx} initialTab={view.tab} initialChatHandle={view.chatHandle} /></Suspense>}
              {view.kind === "mod" && <Suspense fallback={<ViewLoading />}><ModToolsView key={me?.id ?? "anon"} ctx={ctx} /></Suspense>}
              {view.kind === "settings" && (
                <Suspense fallback={<ViewLoading />}><SettingsView
                  key={me?.id ?? "anon"}
                  ctx={ctx}
                  oled={oled}
                  setOled={setOled}
                  compact={compact}
                  setCompact={setCompact}
                  defaultSort={defaultSort}
                  setDefaultSort={(s) => { setDefaultSort(s); setSort(s); }}
                /></Suspense>
              )}
              {view.kind === "about" && <AboutView />}
            </>
          )}
          </div>
        </main>
      </div>

      {menuOpen && (
        <div className="fixed inset-0 z-50 bg-black/50" role="dialog" aria-modal="true" aria-label="Menu"
          onClick={() => setMenuOpen(false)}>
          <div className="drawer-in h-full w-72 max-w-[85vw] overflow-y-auto border-r border-[var(--border)] bg-[var(--surface)] px-3 pb-safe pt-safe shadow-xl"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[var(--border)] px-1 py-3">
              <span className="flex items-center gap-2"><BanyanMark size={26} /><span className="font-serif-display text-xl font-bold">Banyan</span></span>
              <button type="button" onClick={() => setMenuOpen(false)} aria-label="Close menu"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--dim)] hover:bg-[var(--surface2)]">
                <X size={18} aria-hidden />
              </button>
            </div>
            <nav aria-label="Menu" className="space-y-0.5 py-3">
              <MenuItem icon={<Sparkles size={18} aria-hidden />} label="For You"
                onClick={() => { setMenuOpen(false); setScope("for_you"); go({ kind: "feed" }); }} />
              <MenuItem icon={<TrendingUp size={18} aria-hidden />} label="Popular"
                onClick={() => { setMenuOpen(false); setScope("open"); setSort("top"); go({ kind: "feed" }); }} />
              <MenuItem icon={<Clock size={18} aria-hidden />} label="Latest"
                onClick={() => { setMenuOpen(false); setScope("open"); setSort("new"); go({ kind: "feed" }); }} />
              <MenuItem icon={<Compass size={18} aria-hidden />} label="Explore Boards"
                onClick={() => { setMenuOpen(false); go({ kind: "branches" }); }} />
              <MenuItem icon={<History size={18} aria-hidden />} label="Recently Visited"
                onClick={() => { setMenuOpen(false); go({ kind: "history" }); }} />
              <MenuItem icon={<Plus size={18} aria-hidden />} label="Start a Board"
                onClick={() => { setMenuOpen(false); needProfile(() => setSheet("branch")); }} />
              {recentBranchList.length > 0 && (<>
              <div className="my-2.5 border-t border-[var(--border)]" aria-hidden />
              <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
                <h2 className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Recently Visited</h2>
                <button type="button" onClick={() => { setMenuOpen(false); go({ kind: "history" }); }}
                  className="text-[11px] font-semibold text-[var(--accent)] hover:underline">
                  All
                </button>
              </div>
              {recentBranchList.map((b) => (
                <AppLink key={`drawer-recent-${b.id}`} ctx={ctx} view={{ kind: "branch", slug: b.slug }}
                  onNavigate={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium hover:bg-[var(--surface2)]">
                  <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white" style={{ background: b.accent }}>
                    {b.name.trim()[0]?.toUpperCase() ?? "b"}
                  </span>
                  <span className="min-w-0 truncate">b/{b.slug}</span>
                </AppLink>
              ))}
              </>)}
              {me && (<>
              <div className="my-2.5 border-t border-[var(--border)]" aria-hidden />
              <h2 className="px-2.5 pb-1 pt-1 text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Your Boards</h2>
              {branches.filter((b) => b.joined).length === 0 && (
                <p className="px-2.5 py-1.5 text-sm text-[var(--dim)]">You haven't joined any yet.</p>
              )}
              {branches.filter((b) => b.joined).map((b) => (
                <AppLink key={b.id} ctx={ctx} view={{ kind: "branch", slug: b.slug }}
                  onNavigate={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium hover:bg-[var(--surface2)]">
                  <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white" style={{ background: b.accent }}>
                    {b.name.trim()[0]?.toUpperCase() ?? "b"}
                  </span>
                  <span className="min-w-0 truncate">b/{b.slug}</span>
                </AppLink>
              ))}
              </>)}
              {branches.some((b) => !b.joined) && (<>
              <div className="my-2.5 border-t border-[var(--border)]" aria-hidden />
              <h2 className="px-2.5 pb-1 pt-1 text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Featured Boards</h2>
              {branches.filter((b) => !b.joined && getBoardCategory(b.slug) === "featured").map((b) => (
                <AppLink key={b.id} ctx={ctx} view={{ kind: "branch", slug: b.slug }}
                  onNavigate={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium hover:bg-[var(--surface2)]">
                  <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white" style={{ background: b.accent }}>
                    {b.name.trim()[0]?.toUpperCase() ?? "b"}
                  </span>
                  <span className="min-w-0 truncate">b/{b.slug} <span className="text-[var(--dim)]">· {b.name}</span></span>
                </AppLink>
              ))}
              {branches.length > 8 && (
                <button type="button" onClick={() => { setMenuOpen(false); go({ kind: "branches" }); }}
                  className="mt-1 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--surface2)]">
                  <span>Browse all {branches.length} boards</span>
                  <span aria-hidden>→</span>
                </button>
              )}
              </>)}
              <div className="my-2.5 border-t border-[var(--border)]" aria-hidden />
              {me && (
                <MenuItem icon={<Star size={18} aria-hidden />} label="Saved"
                  onClick={() => { setMenuOpen(false); go({ kind: "saved" }); }} />
              )}
              <button type="button" onClick={() => setOled(!oled)} aria-pressed={oled}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-sm font-medium hover:bg-[var(--surface2)]">
                {oled ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
                <span className="flex-1">Dark mode</span>
                <span className="text-xs font-semibold text-[var(--dim)]">{oled ? "On" : "Off"}</span>
              </button>
              {isAnyMod && (
                <MenuItem icon={<Shield size={18} aria-hidden />} label="Moderation"
                  onClick={() => { setMenuOpen(false); go({ kind: "mod" }); }} />
              )}
              <MenuItem icon={<Settings size={18} aria-hidden />} label="Settings"
                onClick={() => { setMenuOpen(false); go({ kind: "settings" }); }} />
              <MenuItem icon={<Info size={18} aria-hidden />} label="About"
                onClick={() => { setMenuOpen(false); go({ kind: "about" }); }} />
              <a href="/lite"
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-sm font-medium text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                <FileText size={18} aria-hidden />
                <span>Old / Lite view</span>
              </a>
            </nav>
          </div>
        </div>
      )}

      {!sheet && !menuOpen && (
      <nav aria-label="Main" className="bottom-safe-float pointer-events-none fixed inset-x-3 z-30 mx-auto max-w-md lg:hidden">
        <div className="liquid-glass-bar pointer-events-auto grid grid-cols-5 items-center gap-0.5 rounded-[28px] p-1.5">
          <BottomTab label="Home" active={view.kind === "feed"} onClick={() => go({ kind: "feed" })} icon={<Home size={19} aria-hidden />} />
          <BottomTab label="Boards" active={view.kind === "branches" || view.kind === "branch"} onClick={() => go({ kind: "branches" })} icon={<Users size={19} aria-hidden />} />
          <BottomTab label="Post" active={false} ariaLabel="Create post"
            onClick={() => ctx.openThreadForm(activeBoardSlug)}
            icon={<span className="liquid-glass-fab flex h-6 items-center justify-center rounded-full px-3 text-[var(--on-accent)]"><Plus size={16} strokeWidth={2.5} aria-hidden /></span>} />
          <BottomTab label="Inbox" active={view.kind === "inbox"} onClick={() => go({ kind: "inbox" })}
            icon={
              <span className="relative inline-flex">
                <Bell size={19} aria-hidden />
                {inboxUnreadCount > 0 && (
                  <span className="absolute -right-1.5 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[9px] font-bold text-[var(--on-accent)]">
                    {inboxUnreadCount > 9 ? "9+" : inboxUnreadCount}
                  </span>
                )}
              </span>
            } />
          <BottomTab label="You" active={view.kind === "profile" && !!me && view.handle === me.handle}
            onClick={() => me ? go({ kind: "profile", handle: me.handle }) : (ctx.canWrite ? setSheet("profile") : setNotice("You have view-only access here."))}
            icon={me ? <Avatar profile={me} size={20} /> : <UserRound size={19} aria-hidden />} />
        </div>
      </nav>
      )}

      {notice && (
        <div role="status" className="fixed inset-x-3 bottom-24 z-40 mx-auto max-w-md rounded-2xl border border-[var(--accent)]/40 bg-[var(--surface2)] px-4 py-2.5 text-center text-sm font-semibold text-[var(--text)] shadow-xl backdrop-blur-md lg:bottom-6">
          {notice}
        </div>
      )}

      {sheet === "profile" && (
        <Sheet title={me ? "Edit profile" : "Welcome to Banyan"} compact onClose={() => setSheet(null)}>
          <Suspense fallback={<ViewLoading />}><ProfileForm ctx={ctx} hasAccounts={(bootstrap.data?.totalProfiles ?? 0) > 0}
            onOpenSettings={() => { setSheet(null); go({ kind: "settings" }); }}
            onDone={() => {
              setSheet(null);
              resetSessionCache();
            }} /></Suspense>
        </Sheet>
      )}
      {sheet === "branch" && (
        <Sheet title="Create board" onClose={() => setSheet(null)}>
          <Suspense fallback={<ViewLoading />}><BranchForm ctx={ctx} onDone={(slug) => { setSheet(null); invalidate(); go({ kind: "branch", slug }); }} /></Suspense>
        </Sheet>
      )}
      {sheet === "thread" && (
        <Sheet title={threadDraft?.id ? "Edit draft" : "New post"} onClose={() => { setSheet(null); setThreadDraft(null); }}>
          <Suspense fallback={<ViewLoading />}><ThreadForm
            ctx={ctx}
            initialBranch={threadBranch}
            draftId={threadDraft?.id}
            initialTitle={threadDraft?.title}
            initialBody={threadDraft?.body}
            initialLinkUrl={threadDraft?.linkUrl}
            onSaveDraft={(d) => {
              if (!me) return;
              upsertDraft({ ...d, handle: me.handle });
              refreshDrafts();
              setSheet(null);
              setThreadDraft(null);
              setNotice("Draft saved.");
            }}
            onDone={(id, postedBranch, usedDraftId) => {
              if (usedDraftId) { removeDraftById(usedDraftId); refreshDrafts(); }
              setSheet(null); setThreadDraft(null); invalidate();
              go({ kind: "thread", id, branchSlug: postedBranch && postedBranch !== "@me" ? postedBranch : undefined });
            }} /></Suspense>
        </Sheet>
      )}
    </div>
  );
}

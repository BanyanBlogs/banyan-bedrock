import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Ban, Pin, Shield } from "lucide-react";
import { api } from "../api";
import { errMsg, QUICK_BAN_REASONS, timeAgo, type Ctx } from "../app/shared";
import { Avatar, EmptyState } from "../components/ui";
import { ReportRow, ThreadCard } from "../components/thread";

export function ModToolsView({ ctx }: { ctx: Ctx }) {
  const [tab, setTab] = useState<"queue" | "bans" | "pinned" | "log">("queue");
  const [boardFilter, setBoardFilter] = useState<string>("all");
  const [banBoard, setBanBoard] = useState<string>("");
  const [banHandle, setBanHandle] = useState("");
  const [banReason, setBanReason] = useState("");
  const [banError, setBanError] = useState("");

  const q = useQuery({ queryKey: ["mod-dashboard"], queryFn: () => api.getModDashboard({}) });

  useEffect(() => {
    const first = q.data?.boards[0];
    if (!banBoard && first) setBanBoard(first.slug);
  }, [banBoard, q.data?.boards]);

  const banMut = useMutation({
    mutationFn: () => api.banUser({ slug: banBoard, handle: banHandle, reason: banReason }),
    onSuccess: () => {
      setBanHandle(""); setBanReason(""); setBanError("");
      ctx.invalidate();
      ctx.notify("User banned from board.");
    },
    onError: (e) => setBanError(errMsg(e)),
  });

  const unbanMut = useMutation({
    mutationFn: ({ slug, profileId }: { slug: string; profileId: number }) => api.unbanUser({ slug, profileId }),
    onSuccess: () => { ctx.invalidate(); ctx.notify("User unbanned."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const unpinMut = useMutation({
    mutationFn: (threadId: number) => api.setThreadModFlags({ threadId, pinned: false }),
    onSuccess: () => { ctx.invalidate(); ctx.notify("Post unpinned."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  if (q.isPending) return <p className="py-16 text-center text-sm text-[var(--dim)]">Loading Mod Tools…</p>;
  if (!q.data?.isMod) {
    return (
      <EmptyState
        title="Moderator access required"
        body="Create a board or be added as a moderator to access Mod Tools."
      />
    );
  }

  const filterSlug = <T extends { branchSlug: string }>(list: T[]) =>
    boardFilter === "all" ? list : list.filter((x) => x.branchSlug === boardFilter);

  const reports = filterSlug(q.data.reports);
  const openReports = reports.filter((r) => r.status === "open");
  const bans = filterSlug(q.data.bans);
  const pinned = filterSlug(q.data.pinned);
  const logs = filterSlug(q.data.modLog);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5">
        <div>
          <h1 className="flex items-center gap-2 font-serif-display text-2xl font-bold">
            <Shield size={22} aria-hidden className="text-[var(--accent)]" /> Moderation
          </h1>
          <p className="mt-0.5 text-xs text-[var(--dim)]">Keep your boards friendly and safe. Every action saves a short reason so everyone knows why.</p>
        </div>
        {q.data.boards.length > 1 && (
          <select value={boardFilter} onChange={(e) => setBoardFilter(e.target.value)} aria-label="Filter by board"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold focus:border-[var(--accent)] focus:outline-none">
            <option value="all">All my boards ({q.data.boards.length})</option>
            {q.data.boards.map((b) => (
              <option key={b.id} value={b.slug}>b/{b.slug}</option>
            ))}
          </select>
        )}
      </div>

      {/* Overview stats */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Needs review</p>
          <p className={`mt-1 text-2xl font-bold tabular-nums ${openReports.length > 0 ? "text-[var(--danger)]" : ""}`}>{openReports.length}</p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Blocked members</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{bans.length}</p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Pinned posts</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{pinned.length}</p>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">Past actions</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{logs.length}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 sm:grid-cols-4" role="tablist" aria-label="Moderation sections">
        {([
          { id: "queue", label: `Reports (${openReports.length})` },
          { id: "bans", label: `Blocked (${bans.length})` },
          { id: "pinned", label: `Pinned (${pinned.length})` },
          { id: "log", label: "History" },
        ] as const).map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors sm:text-sm ${tab === t.id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Queue tab */}
      {tab === "queue" && (
        <div className="space-y-2.5">
          {reports.length === 0 ? (
            <EmptyState title="All caught up!" body="Nobody has reported anything in your boards." />
          ) : (
            reports.map((r) => <ReportRow key={r.id} ctx={ctx} report={r} branchSlug={r.branchSlug} />)
          )}
        </div>
      )}

      {/* Bans tab */}
      {tab === "bans" && (
        <div className="space-y-3">
          <form className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!banHandle.trim()) { setBanError("Type a @username."); return; }
              if (banReason.trim().length < 3) { setBanError("Pick a reason below or write a short note."); return; }
              setBanError("");
              banMut.mutate();
            }}>
            <div>
              <h2 className="text-sm font-bold">Block someone from a board</h2>
              <p className="text-xs text-[var(--dim)]">They can still read, but won&apos;t be able to post or reply in that board.</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_BAN_REASONS.map((preset) => (
                <button key={preset} type="button" onClick={() => { setBanReason(preset); setBanError(""); }}
                  className={`rounded-md border px-2 py-1 text-xs font-medium ${banReason === preset ? "border-[var(--danger)] bg-[var(--danger)]/10 text-[var(--danger)]" : "border-[var(--border)] bg-[var(--bg)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
                  {preset}
                </button>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <select value={banBoard} onChange={(e) => setBanBoard(e.target.value)} aria-label="Board"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm">
                {q.data.boards.map((b) => (
                  <option key={b.id} value={b.slug}>b/{b.slug}</option>
                ))}
              </select>
              <input value={banHandle} onChange={(e) => setBanHandle(e.target.value)} placeholder="@username"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm" />
              <input value={banReason} onChange={(e) => setBanReason(e.target.value)} placeholder="Short reason"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm" />
            </div>
            {banError && <p className="text-xs font-medium text-[var(--danger)]">{banError}</p>}
            <button type="submit" disabled={banMut.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--danger)] px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90">
              <Ban size={13} aria-hidden /> {banMut.isPending ? "Blocking…" : "Block from board"}
            </button>
          </form>

          {bans.length === 0 ? (
            <EmptyState title="No one is blocked" body="If someone is causing trouble in a board, you can block them above." />
          ) : (
            <div className="space-y-2">
              {bans.map((b) => (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar profile={b.profile} size={32} />
                    <div className="min-w-0">
                      <p className="text-sm font-bold">
                        @{b.profile.handle} <span className="font-normal text-[var(--dim)]">in b/{b.branchSlug}</span>
                      </p>
                      <p className="text-xs text-[var(--dim)]">
                        “{b.reason}” · by {b.bannedBy ? `@${b.bannedBy}` : "a moderator"} · {timeAgo(b.createdAt)}
                      </p>
                    </div>
                  </div>
                  <button type="button" disabled={unbanMut.isPending}
                    onClick={() => unbanMut.mutate({ slug: b.branchSlug, profileId: b.profile.id })}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--surface2)]">
                    Allow again
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Pinned tab */}
      {tab === "pinned" && (
        <div className="space-y-2.5">
          {pinned.length === 0 ? (
            <EmptyState title="No pinned posts" body="Click … on any post and choose “Pin to top” to keep important announcements at the top of a board." />
          ) : (
            pinned.map((t) => (
              <div key={t.id} className="space-y-1">
                <ThreadCard ctx={ctx} thread={t} />
                <div className="flex justify-end px-1">
                  <button type="button" disabled={unpinMut.isPending} onClick={() => unpinMut.mutate(t.id)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--dim)] hover:text-[var(--danger)]">
                    <Pin size={12} aria-hidden /> Unpin from b/{t.branchSlug}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Mod Log tab */}
      {tab === "log" && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          {logs.length === 0 ? (
            <p className="py-6 text-center text-sm text-[var(--dim)]">Nothing recorded yet.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)]/70">
              {logs.map((l) => (
                <li key={l.id} className="py-2.5 text-sm">
                  <span className="font-semibold capitalize">{l.action}</span>
                  <span className="text-[var(--dim)]"> in b/{l.branchSlug}</span>
                  {l.targetType && (
                    <span className="text-[var(--dim)]"> · {l.targetType === "thread" ? "post" : l.targetType === "branch" ? "board" : l.targetType}{l.targetId ? ` #${l.targetId}` : ""}</span>
                  )}
                  {l.actorHandle && <span className="text-[var(--dim)]"> · by @{l.actorHandle}</span>}
                  <span className="text-[var(--dim)]"> · {timeAgo(l.createdAt)}</span>
                  {l.reason && <p className="mt-0.5 text-xs text-[var(--dim)]">“{l.reason}”</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
export default ModToolsView;

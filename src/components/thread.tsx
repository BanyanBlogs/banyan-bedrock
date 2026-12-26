import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown, ArrowUp, Ban, ExternalLink, Eye, EyeOff, Flag, Folder, Link2, Lock, MessageSquare,
  Pencil, Pin, Plus, Share2, Shield, Sparkles, Star, Tag, Trash2, Unlock, UserRound,
} from "lucide-react";
import { api, type ApiResponse } from "../api";
import {
  errMsg, FIELDS, QUICK_BAN_REASONS, QUICK_REASONS, QUICK_RESOLVE_NOTES, timeAgo,
  type Branch, type Ctx, type Thread,
} from "../app/shared";
import { absoluteUrl, threadPath } from "../app/routing";
import { AppLink, Avatar, MarkdownText, OverflowMenu, RichText } from "./ui";
import { parseVideoEmbed, VideoPlayer } from "./video";

export function QuickPostBox({ ctx }: { ctx: Ctx }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const post = useMutation({
    mutationFn: () => {
      const trimmed = text.trim();
      const urlMatch = trimmed.match(/https?:\/\/[^\s]+/i);
      const detectedVideoUrl = urlMatch && parseVideoEmbed(urlMatch[0]) ? urlMatch[0] : undefined;
      return api.createThread({ branchSlug: "@me", title: "", body: trimmed, linkUrl: detectedVideoUrl });
    },
    onSuccess: () => {
      setText("");
      setError("");
      ctx.invalidate();
      ctx.notify("Posted to your profile.");
    },
    onError: (e) => setError(errMsg(e)),
  });

  if (!ctx.canWrite) return null;

  return (
    <form className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        ctx.needProfile(() => post.mutate());
      }}>
      <div className="flex items-start gap-2.5">
        {ctx.me ? (
          <Avatar profile={ctx.me} size={32} showStatus />
        ) : (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[32%] bg-[var(--surface2)] text-[var(--dim)]">
            <UserRound size={16} aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <textarea
            rows={text.includes("\n") || text.length > 90 ? 3 : 1}
            value={text}
            maxLength={500}
            onChange={(e) => { setText(e.target.value); if (error) setError(""); }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim() && !post.isPending) {
                e.preventDefault();
                ctx.needProfile(() => post.mutate());
              }
            }}
            placeholder={ctx.me ? `Share a quick thought as @${ctx.me.handle}… (#hashtags work)` : "Share a quick thought…"}
            className={`w-full resize-none bg-transparent py-1 text-[16px] leading-relaxed placeholder:text-[var(--dim)] focus:outline-none sm:text-sm ${text.includes("\n") || text.length > 90 ? "overflow-y-auto" : "overflow-hidden"}`}
          />
          {error && <p className="mt-1 text-xs font-medium text-[var(--danger)]">{error}</p>}
          <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-[var(--border)]/60 pt-2">
            <div className="flex items-center gap-2 text-xs text-[var(--dim)]">
              <button type="button" onClick={() => ctx.openThreadForm()}
                className="font-semibold hover:text-[var(--accent)]">
                + Full board thread
              </button>
              {text.length > 0 && <span className="tabular-nums">{text.length}/500</span>}
            </div>
            <button type="submit" disabled={post.isPending || !text.trim()}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1 text-xs font-semibold text-[var(--on-accent)] hover:opacity-90">
              {post.isPending ? "Posting…" : "Post"}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}

export function VoteButtons({ ctx, targetType, targetId, score, myVote, disabled, layout = "row" }: {
  ctx: Ctx; targetType: "thread" | "comment"; targetId: number; score: number; myVote: number; disabled?: boolean; layout?: "row" | "column";
}) {
  const vote = useMutation({
    mutationFn: (value: 1 | -1) => api.vote({ targetType, targetId, value }),
    onSuccess: () => ctx.invalidate(),
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const cast = (value: 1 | -1) => ctx.needProfile(() => vote.mutate(value));
  const off = disabled || !ctx.canWrite;
  if (layout === "column") {
    return (
      <div className="flex flex-col items-center gap-0.5">
        <button type="button" disabled={off || vote.isPending} onClick={() => cast(1)}
          aria-label="Upvote" aria-pressed={myVote === 1}
          className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${myVote === 1 ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--accent)]"}`}>
          <ArrowUp size={16} aria-hidden />
        </button>
        <span className={`min-w-6 text-center text-xs font-bold tabular-nums ${myVote === 1 ? "text-[var(--accent)]" : myVote === -1 ? "text-[var(--bark)]" : "text-[var(--text)]"}`} aria-label={`Score ${score}`}>
          {score}
        </span>
        <button type="button" disabled={off || vote.isPending} onClick={() => cast(-1)}
          aria-label="Downvote" aria-pressed={myVote === -1}
          className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${myVote === -1 ? "bg-[var(--bark)] text-white" : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--bark)]"}`}>
          <ArrowDown size={16} aria-hidden />
        </button>
      </div>
    );
  }
  return (
    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5">
      <button type="button" disabled={off || vote.isPending} onClick={() => cast(1)}
        aria-label="Upvote" aria-pressed={myVote === 1}
        className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${myVote === 1 ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--accent)]"}`}>
        <ArrowUp size={14} aria-hidden />
      </button>
      <span className={`min-w-5 px-0.5 text-center text-xs font-bold tabular-nums ${myVote === 1 ? "text-[var(--accent)]" : myVote === -1 ? "text-[var(--bark)]" : "text-[var(--text)]"}`} aria-label={`Score ${score}`}>
        {score}
      </span>
      <button type="button" disabled={off || vote.isPending} onClick={() => cast(-1)}
        aria-label="Downvote" aria-pressed={myVote === -1}
        className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${myVote === -1 ? "bg-[var(--bark)] text-white" : "text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--bark)]"}`}>
        <ArrowDown size={14} aria-hidden />
      </button>
    </div>
  );
}

export function RemovedBanner({ ctx, targetType, targetId, reason, removedBy, isAuthor, isMod }: {
  ctx: Ctx; targetType: "thread" | "comment"; targetId: number;
  reason: string; removedBy: string | null; isAuthor: boolean; isMod: boolean;
}) {
  const [appealing, setAppealing] = useState(false);
  const [text, setText] = useState("");
  const appeal = useMutation({
    mutationFn: () => api.appeal({ targetType, targetId, reason: text.trim() }),
    onSuccess: () => { setAppealing(false); setText(""); ctx.notify("Appeal sent."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const restore = useMutation({
    mutationFn: () => api.moderate({ targetType, targetId, action: "restore", reason: "Restored after review" }),
    onSuccess: () => { ctx.invalidate(); ctx.notify("Restored."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  return (
    <div className="rounded-xl border border-[var(--danger)]/40 bg-[var(--surface2)] px-3 py-2.5 text-sm">
      <p className="flex items-center gap-1.5 font-semibold"><Shield size={15} aria-hidden /> Removed by {removedBy ? `@${removedBy}` : "a moderator"}</p>
      <p className="mt-0.5 text-[var(--dim)]">Reason: {reason}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {isAuthor && !appealing && (
          <button type="button" onClick={() => setAppealing(true)} className="rounded-full border border-[var(--accent)] px-3 py-1 font-semibold text-[var(--accent)]">Appeal</button>
        )}
        {isMod && (
          <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()} className="rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-[var(--on-accent)]">Restore</button>
        )}
      </div>
      {appealing && (
        <form className="mt-2" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) appeal.mutate(); }}>
          <label className="sr-only" htmlFor={`appeal-${targetType}-${targetId}`}>Why should this be restored?</label>
          <textarea id={`appeal-${targetType}-${targetId}`} value={text} onChange={(e) => setText(e.target.value)}
            rows={3} {...FIELDS.appeal.reason} placeholder="Why should this be restored?"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2" />
          <div className="mt-2 flex gap-2">
            <button type="submit" disabled={appeal.isPending || text.trim().length < 3} className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)]">Send appeal</button>
            <button type="button" onClick={() => setAppealing(false)} className="rounded-full px-3 py-1.5 font-semibold text-[var(--dim)]">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

export function ReportOrRemove({ ctx, targetType, targetId, isMod, onDone }: {
  ctx: Ctx; targetType: "thread" | "comment"; targetId: number; isMod: boolean; onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const submit = useMutation({
    mutationFn: async () => isMod
      ? await api.moderate({ targetType, targetId, action: "remove", reason: reason.trim() })
      : await api.report({ targetType, targetId, reason: reason.trim() }),
    onSuccess: () => {
      ctx.invalidate(); onDone();
      ctx.notify(isMod ? "Removed." : "Report sent.");
    },
    onError: (e) => setError(errMsg(e)),
  });
  return (
    <form className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3" onSubmit={(e) => {
      e.preventDefault();
      if (reason.trim().length < 3) { setError("Pick a reason above or write a short note."); return; }
      submit.mutate();
    }}>
      <label className="text-xs font-bold" htmlFor={`rr-${targetType}-${targetId}`}>
        {isMod ? "Why are you removing this?" : "What's wrong with this?"}
      </label>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {QUICK_REASONS.map((preset) => (
          <button key={preset} type="button" onClick={() => { setReason(preset); setError(""); }}
            className={`rounded-md border px-2 py-1 text-xs font-medium transition-colors ${reason === preset ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
            {preset}
          </button>
        ))}
      </div>
      <textarea id={`rr-${targetType}-${targetId}`} value={reason} onChange={(e) => setReason(e.target.value)}
        rows={2} {...FIELDS.report.reason}
        placeholder="Or write a short reason (shown to the author)"
        className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm" />
      {error && <p className="mt-1 text-xs text-[var(--danger)]">{error}</p>}
      <div className="mt-2 flex gap-2">
        <button type="submit" disabled={submit.isPending} className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold ${isMod ? "bg-[var(--danger)] text-white" : "bg-[var(--accent)] text-[var(--on-accent)]"}`}>
          {isMod ? "Remove it" : "Send report"}
        </button>
        <button type="button" onClick={onDone} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface)]">Cancel</button>
      </div>
    </form>
  );
}

export function ThreadCard({ ctx, thread, full = false }: { ctx: Ctx; thread: Thread; full?: boolean }) {
  const [showReport, setShowReport] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(thread.title);
  const [editBody, setEditBody] = useState(thread.body);
  const [editAi, setEditAi] = useState(Boolean(thread.aiLabeled));
  const [editFlairId, setEditFlairId] = useState<string | null>(thread.flair?.id ?? null);
  const [showModFlair, setShowModFlair] = useState(false);
  const [showBan, setShowBan] = useState(false);
  const [banReason, setBanReason] = useState("");
  const [showWhy, setShowWhy] = useState(false);
  const branch = ctx.branches.find((b) => b.slug === thread.branchSlug);
  const boardFlairs = !thread.isProfilePost ? (branch?.flairs ?? []) : [];
  const isAuthor = ctx.me?.id === thread.author.id;
  const isMod = branch?.isMod ?? (thread.isProfilePost && !!ctx.me?.isSpaceOwner);
  const editPost = useMutation({
    mutationFn: () => api.editThread({
      threadId: thread.id,
      title: thread.isProfilePost ? editTitle : editTitle.trim(),
      body: editBody,
      aiLabeled: editAi,
      flairId: !thread.isProfilePost ? editFlairId : undefined,
    }),
    onSuccess: () => {
      setEditing(false);
      ctx.invalidate();
      ctx.notify("Post updated.");
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const deletePost = useMutation({
    mutationFn: () => api.deleteThread({ threadId: thread.id }),
    onSuccess: () => {
      setConfirmDelete(false);
      ctx.invalidate();
      ctx.notify("Post deleted.");
      if (full) {
        ctx.go(thread.isProfilePost ? { kind: "profile", handle: thread.author.handle } : { kind: "branch", slug: thread.branchSlug });
      }
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const save = useMutation({
    mutationFn: () => api.toggleSave({ threadId: thread.id }),
    onSuccess: (r) => { ctx.invalidate(); ctx.notify(r.saved ? "Saved." : "Removed from Saved."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const join = useMutation({
    mutationFn: () => api.toggleJoin({ slug: thread.branchSlug }),
    onSuccess: (r) => { ctx.invalidate(); ctx.notify(r.joined ? `Joined b/${thread.branchSlug}.` : `Left b/${thread.branchSlug}.`); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const modFlags = useMutation({
    mutationFn: (flags: { pinned?: boolean; locked?: boolean; lockedReason?: string; flairId?: string | null }) =>
      api.setThreadModFlags({ threadId: thread.id, ...flags }),
    onSuccess: (_r, flags) => {
      ctx.invalidate();
      if (flags.pinned !== undefined) ctx.notify(flags.pinned ? "Post pinned." : "Post unpinned.");
      else if (flags.locked !== undefined) ctx.notify(flags.locked ? "Comments locked." : "Comments unlocked.");
      else if (flags.flairId !== undefined) {
        setShowModFlair(false);
        ctx.notify(flags.flairId ? "Flair updated." : "Flair removed.");
      }
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const banAuthor = useMutation({
    mutationFn: () => api.banUser({ slug: thread.branchSlug, handle: thread.author.handle, reason: banReason }),
    onSuccess: () => {
      setShowBan(false); setBanReason("");
      ctx.invalidate();
      ctx.notify(`Banned @${thread.author.handle} from b/${thread.branchSlug}.`);
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const canonicalPath = threadPath(thread.id, thread.isProfilePost ? undefined : thread.branchSlug);
  const threadView = { kind: "thread" as const, id: thread.id, branchSlug: thread.isProfilePost ? undefined : thread.branchSlug };
  const share = async () => {
    const url = absoluteUrl(canonicalPath);
    const where = thread.isProfilePost ? `@${thread.author.handle}` : `b/${thread.branchSlug}`;
    const title = `${thread.title || "Post"} — ${where} on Banyan`;
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title, url });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(url);
      ctx.notify("Link copied.");
    } catch {
      ctx.notify(url);
    }
  };
  const removed = !!thread.removedReason;
  return (
    <article className={`flex rounded-xl border border-[var(--border)] bg-[var(--surface)] transition-colors ${full ? "" : "hover:border-[var(--accent)]/40"}`}>
      <div className="hidden w-11 shrink-0 flex-col items-center rounded-l-xl border-r border-[var(--border)]/60 bg-[var(--bg)]/45 py-2.5 sm:flex">
        <VoteButtons ctx={ctx} targetType="thread" targetId={thread.id} score={thread.score} myVote={thread.myVote} disabled={removed} layout="column" />
      </div>

      <div className={`min-w-0 flex-1 ${ctx.compact && !full ? "p-2.5 sm:px-3.5 sm:py-2" : "p-3 sm:px-4 sm:py-3"}`}>
        {!full && thread.rankReason && (
          <div className="mb-1.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--dim)]">
              <span className="inline-flex items-center gap-1 font-medium text-[var(--accent)]">
                <Sparkles size={11} aria-hidden />
                <span>{thread.rankReason}</span>
              </span>
              <button
                type="button"
                onClick={() => setShowWhy((v) => !v)}
                aria-expanded={showWhy}
                className="rounded px-1 py-0.5 text-[10px] font-semibold text-[var(--dim)] underline-offset-2 hover:bg-[var(--surface2)] hover:text-[var(--text)] hover:underline"
              >
                {showWhy ? "Hide" : "Why?"}
              </button>
            </div>
            {showWhy && (
              <div className="mt-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)]/70 px-2.5 py-2 text-[11px] text-[var(--dim)]">
                <p className="font-semibold text-[var(--text)]">Why you&apos;re seeing this</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {(thread.rankSignals && thread.rankSignals.length > 0 ? thread.rankSignals : [thread.rankReason]).map((sig) => (
                    <li key={sig}>{sig}</li>
                  ))}
                </ul>
                <p className="mt-1 text-[10px] opacity-85">
                  Balanced with author &amp; board diversity decay so no single voice or board floods your feed.
                </p>
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--dim)]">
          {thread.isProfilePost ? (
            <AppLink ctx={ctx} view={{ kind: "profile", handle: thread.author.handle }}
              className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[var(--text)] hover:text-[var(--accent)]">
              <Avatar profile={thread.author} size={16} />
              <span className="truncate">@{thread.author.handle}</span>
            </AppLink>
          ) : (
            <>
              <AppLink ctx={ctx} view={{ kind: "branch", slug: thread.branchSlug }}
                className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[var(--text)] hover:text-[var(--accent)]">
                <span aria-hidden className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[9px] font-bold text-white" style={{ background: thread.branchAccent }}>
                  {thread.branchName.trim()[0]?.toUpperCase() ?? "b"}
                </span>
                <span className="truncate">b/{thread.branchSlug}</span>
              </AppLink>
              <span aria-hidden>·</span>
              <AppLink ctx={ctx} view={{ kind: "profile", handle: thread.author.handle }}
                className="inline-flex items-center gap-1 hover:text-[var(--text)] hover:underline">
                <Avatar profile={thread.author} size={16} />
                <span>@{thread.author.handle}</span>
              </AppLink>
            </>
          )}
          <span aria-hidden>·</span>
          <AppLink ctx={ctx} view={threadView} className="shrink-0 hover:underline">
            <span>{timeAgo(thread.createdAt)}</span>
          </AppLink>
          {thread.editedAt && <span className="italic">(edited)</span>}
          {thread.flair && (
            <span
              className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide text-white"
              style={{ backgroundColor: thread.flair.color }}
            >
              {thread.flair.label}
            </span>
          )}
          {thread.pinned && (
            <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--accent)]">
              <Pin size={10} aria-hidden /> Pinned
            </span>
          )}
          {thread.locked && (
            <span className="inline-flex items-center gap-0.5 rounded bg-[var(--marigold)]/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--marigold)]">
              <Lock size={10} aria-hidden /> Locked
            </span>
          )}
          {thread.aiLabeled && (
            <span className="rounded bg-[var(--surface2)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--dim)]">
              AI-assisted
            </span>
          )}
          {!thread.isProfilePost && ctx.canWrite && branch && !branch.joined && (
            <>
              <span aria-hidden>·</span>
              <button type="button" disabled={join.isPending}
                onClick={() => ctx.needProfile(() => join.mutate())}
                className="shrink-0 font-semibold text-[var(--accent)] hover:underline">
                Join
              </button>
            </>
          )}
        </div>

        {removed && thread.removedReason && (
          <div className="mt-2">
            <RemovedBanner ctx={ctx} targetType="thread" targetId={thread.id} reason={thread.removedReason}
              removedBy={thread.removedBy} isAuthor={ctx.me?.id === thread.author.id} isMod={isMod} />
          </div>
        )}

        {editing ? (
          <form className="mt-2.5 space-y-2.5" onSubmit={(e) => { e.preventDefault(); editPost.mutate(); }}>
            {!thread.isProfilePost && (
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} {...FIELDS.createThread.title}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm font-bold focus:border-[var(--accent)] focus:outline-none" />
            )}
            {boardFlairs.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Edit post flair">
                <span className="text-xs font-semibold text-[var(--dim)]">Flair:</span>
                {boardFlairs.map((flair) => {
                  const active = editFlairId === flair.id;
                  return (
                    <button
                      key={flair.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setEditFlairId(active ? null : flair.id)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors ${active ? "border-transparent text-white" : "border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]/60"}`}
                      style={active ? { backgroundColor: flair.color } : undefined}
                    >
                      {!active && <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: flair.color }} />}
                      {flair.label}
                    </button>
                  );
                })}
              </div>
            )}
            <textarea value={editBody} onChange={(e) => setEditBody(e.target.value)} rows={5} {...FIELDS.createThread.body}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--dim)]">
                <input type="checkbox" checked={editAi} onChange={(e) => setEditAi(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--accent)]" />
                AI-assisted / AI-generated
              </label>
              <div className="flex gap-2">
                <button type="submit" disabled={editPost.isPending} className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)]">
                  {editPost.isPending ? "Saving…" : "Save changes"}
                </button>
                <button type="button" onClick={() => setEditing(false)} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)]">
                  Cancel
                </button>
              </div>
            </div>
          </form>
        ) : thread.title ? (
          <>
            <h3 className={`mt-1.5 font-bold leading-snug tracking-tight ${full ? "font-serif-display text-2xl sm:text-[26px]" : "text-[17px] sm:text-[18px]"}`}>
              <RichText ctx={ctx} text={thread.title}
                plainHref={full ? undefined : canonicalPath}
                onPlainClick={full ? undefined : () => ctx.go(threadView)} />
            </h3>

            {thread.body && !(ctx.compact && !full) && (
              full ? (
                <div className="mt-2 text-[var(--text)]/95">
                  <MarkdownText ctx={ctx} text={thread.body} />
                </div>
              ) : (
                <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-sm leading-relaxed text-[var(--text)]/90">
                  <RichText ctx={ctx} text={thread.body} />
                </p>
              )
            )}
          </>
        ) : thread.body ? (
          full ? (
            <div className="mt-2 text-[var(--text)]">
              <MarkdownText ctx={ctx} text={thread.body} className="text-base" />
            </div>
          ) : (
            <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed text-[var(--text)]">
              <RichText ctx={ctx} text={thread.body}
                plainHref={canonicalPath}
                onPlainClick={() => ctx.go(threadView)} />
            </p>
          )
        ) : null}
        {(() => {
          const video = parseVideoEmbed(thread.linkUrl, ctx.oled);
          if (video) {
            return (
              <VideoPlayer
                embed={video}
                title={thread.title || "Attached video"}
              />
            );
          }
          if (!thread.linkUrl) return null;
          return (
            <a href={thread.linkUrl} target="_blank" rel="noreferrer"
              className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] hover:border-[var(--accent)]/50">
              <ExternalLink size={13} aria-hidden className="shrink-0" />
              <span className="truncate">{thread.linkUrl.replace(/^https?:\/\//, "")}</span>
            </a>
          );
        })()}
        {thread.imageUrl && (
          <img src={thread.imageUrl} alt={`Image attached to \u201c${thread.title}\u201d`}
            className="mt-2.5 max-h-[480px] w-full rounded-lg border border-[var(--border)] object-cover" loading="lazy" />
        )}

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <div className="sm:hidden">
            <VoteButtons ctx={ctx} targetType="thread" targetId={thread.id} score={thread.score} myVote={thread.myVote} disabled={removed} />
          </div>
          <AppLink ctx={ctx} view={threadView}
            ariaLabel={`${thread.commentCount} ${thread.commentCount === 1 ? "comment" : "comments"}`}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-[var(--dim)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]">
            <MessageSquare size={14} aria-hidden />
            <span>{thread.commentCount}</span>
            <span className="hidden min-[420px]:inline">{thread.commentCount === 1 ? "comment" : "comments"}</span>
          </AppLink>
          {ctx.canWrite && (
            <button type="button" disabled={save.isPending}
              onClick={() => ctx.needProfile(() => save.mutate())}
              className={`hidden h-7 items-center gap-1.5 rounded-md px-2 text-xs font-semibold transition-colors hover:bg-[var(--surface2)] sm:inline-flex ${thread.saved ? "text-[var(--accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
              <Star size={14} aria-hidden fill={thread.saved ? "currentColor" : "none"} />
              <span>{thread.saved ? "Saved" : "Save"}</span>
            </button>
          )}
          <button type="button" onClick={() => void share()} aria-label="Share post"
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-[var(--dim)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]">
            <Share2 size={14} aria-hidden /> Share
          </button>
          <span className="ml-auto shrink-0">
            <OverflowMenu iconOnly items={[
              ...(ctx.canWrite ? [{
                label: thread.saved ? "Remove from Saved" : "Save post",
                icon: <Star size={15} aria-hidden fill={thread.saved ? "currentColor" : "none"} />,
                onClick: () => ctx.needProfile(() => save.mutate()),
              }] : []),
              { label: "Copy post link", icon: <Link2 size={15} aria-hidden />, onClick: () => void share() },
              ...(isAuthor && !removed && ctx.canWrite ? [{
                label: "Edit post",
                icon: <Pencil size={15} aria-hidden />,
                onClick: () => {
                  setEditTitle(thread.title);
                  setEditBody(thread.body);
                  setEditAi(Boolean(thread.aiLabeled));
                  setEditFlairId(thread.flair?.id ?? null);
                  setEditing(true);
                },
              }] : []),
              ...(isAuthor && ctx.canWrite ? [{
                label: "Delete post",
                icon: <Trash2 size={15} aria-hidden />,
                onClick: () => setConfirmDelete(true),
              }] : []),
              ...(!removed && ctx.canWrite && !isAuthor ? [{
                label: isMod ? "Remove post" : "Report post",
                icon: isMod ? <Shield size={15} aria-hidden /> : <Flag size={15} aria-hidden />,
                onClick: () => ctx.needProfile(() => setShowReport(true)),
              }] : []),
              ...(isMod && !removed && boardFlairs.length > 0 ? [{
                label: thread.flair ? "Change flair" : "Set flair",
                icon: <Tag size={15} aria-hidden />,
                onClick: () => setShowModFlair((v) => !v),
              }] : []),
              ...(isMod && !removed && !thread.isProfilePost ? [{
                label: thread.pinned ? "Unpin from top" : "Pin to top",
                icon: <Pin size={15} aria-hidden />,
                onClick: () => modFlags.mutate({ pinned: !thread.pinned }),
              }] : []),
              ...(isMod && !removed ? [{
                label: thread.locked ? "Turn on replies" : "Turn off replies",
                icon: thread.locked ? <Unlock size={15} aria-hidden /> : <Lock size={15} aria-hidden />,
                onClick: () => modFlags.mutate({ locked: !thread.locked }),
              }] : []),
              ...(isMod && !thread.isProfilePost && ctx.me?.id !== thread.author.id ? [{
                label: `Block @${thread.author.handle} here`,
                icon: <Ban size={15} aria-hidden />,
                onClick: () => setShowBan(true),
              }] : []),
            ]} />
          </span>
        </div>
        {showModFlair && boardFlairs.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs">
            <span className="font-semibold text-[var(--dim)]">Set flair:</span>
            {boardFlairs.map((flair) => {
              const active = thread.flair?.id === flair.id;
              return (
                <button
                  key={flair.id}
                  type="button"
                  disabled={modFlags.isPending}
                  onClick={() => modFlags.mutate({ flairId: active ? null : flair.id })}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors ${active ? "border-transparent text-white" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]/60"}`}
                  style={active ? { backgroundColor: flair.color } : undefined}
                >
                  {!active && <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: flair.color }} />}
                  {flair.label}
                </button>
              );
            })}
            {thread.flair && (
              <button
                type="button"
                disabled={modFlags.isPending}
                onClick={() => modFlags.mutate({ flairId: null })}
                className="rounded-md px-2 py-0.5 text-[11px] font-semibold text-[var(--danger)] hover:bg-[var(--surface2)]"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowModFlair(false)}
              className="ml-auto rounded-md px-2 py-0.5 text-[11px] font-semibold text-[var(--dim)] hover:bg-[var(--surface2)]"
            >
              Done
            </button>
          </div>
        )}
        {confirmDelete && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 px-3 py-2.5 text-xs">
            <span className="font-semibold text-[var(--danger)]">Delete this post permanently?</span>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={() => setConfirmDelete(false)}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1 font-semibold hover:bg-[var(--surface2)]">
                Cancel
              </button>
              <button type="button" disabled={deletePost.isPending} onClick={() => deletePost.mutate()}
                className="rounded-lg bg-[var(--danger)] px-3 py-1 font-semibold text-white hover:opacity-90">
                {deletePost.isPending ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        )}
        {showReport && (
          <ReportOrRemove ctx={ctx} targetType="thread" targetId={thread.id} isMod={isMod} onDone={() => setShowReport(false)} />
        )}
        {showBan && (
          <form className="mt-3 rounded-xl border border-[var(--danger)]/40 bg-[var(--surface2)] p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (banReason.trim().length < 3) { ctx.notify("Pick a reason or write a short note."); return; }
              banAuthor.mutate();
            }}>
            <label htmlFor={`ban-th-${thread.id}`} className="text-xs font-bold text-[var(--danger)]">
              Stop @{thread.author.handle} from posting in b/{thread.branchSlug}
            </label>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {QUICK_BAN_REASONS.map((preset) => (
                <button key={preset} type="button" onClick={() => setBanReason(preset)}
                  className={`rounded-md border px-2 py-1 text-xs font-medium ${banReason === preset ? "border-[var(--danger)] bg-[var(--danger)]/10 text-[var(--danger)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"}`}>
                  {preset}
                </button>
              ))}
            </div>
            <input id={`ban-th-${thread.id}`} value={banReason} onChange={(e) => setBanReason(e.target.value)}
              placeholder="Or type a short reason"
              className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm" />
            <div className="mt-2 flex gap-2">
              <button type="submit" disabled={banAuthor.isPending || banReason.trim().length < 3}
                className="rounded-lg bg-[var(--danger)] px-3.5 py-1 text-xs font-semibold text-white">
                {banAuthor.isPending ? "Blocking…" : "Block from board"}
              </button>
              <button type="button" onClick={() => { setShowBan(false); setBanReason(""); }}
                className="rounded-lg px-3 py-1 text-xs font-semibold text-[var(--dim)]">Cancel</button>
            </div>
          </form>
        )}
      </div>
    </article>
  );
}

export function JoinButton({ ctx, branch }: { ctx: Ctx; branch: Branch }) {
  const join = useMutation({
    mutationFn: () => api.toggleJoin({ slug: branch.slug }),
    onSuccess: (r) => { ctx.invalidate(); ctx.notify(r.joined ? `Joined b/${branch.slug}.` : `Left b/${branch.slug}.`); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  if (!ctx.canWrite) return null;
  return (
    <button type="button" disabled={join.isPending} aria-pressed={branch.joined}
      onClick={() => ctx.needProfile(() => join.mutate())}
      className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors ${branch.joined ? "border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)]" : "border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface2)]"}`}>
      {branch.joined ? "Joined" : "Join"}
    </button>
  );
}

export function ReportRow({ ctx, report, branchSlug }: { ctx: Ctx; report: ApiResponse<typeof api, "getModQueue">["reports"][number]; branchSlug?: string }) {
  const [note, setNote] = useState("");
  const resolve = useMutation({
    mutationFn: (status: "resolved" | "dismissed") => api.resolveReport({ reportId: report.id, status, note: note.trim() }),
    onSuccess: () => { ctx.invalidate(); ctx.notify("Saved."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const what = report.targetType === "thread" ? "a post" : "a comment";
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
      <p className="text-xs text-[var(--dim)]">
        <strong className="text-[var(--text)]">@{report.reporter.handle}</strong>{" "}
        {report.kind === "appeal" ? `asked to restore ${what}` : `reported ${what}`}
        {branchSlug ? ` in b/${branchSlug}` : ""} · {timeAgo(report.createdAt)} ·{" "}
        <span className={`font-semibold ${report.status === "open" ? "text-[var(--danger)]" : "text-[var(--accent)]"}`}>
          {report.status === "open" ? "Needs review" : report.status === "resolved" ? "Handled" : "Ignored"}
        </span>
      </p>
      <p className="mt-1.5 text-sm">“{report.reason}”</p>
      {report.resolutionNote && <p className="mt-1 text-xs text-[var(--dim)]">Note: {report.resolutionNote}</p>}
      {report.status === "open" && (
        <div className="mt-2.5 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {QUICK_RESOLVE_NOTES.map((preset) => (
              <button key={preset} type="button" onClick={() => setNote(preset)}
                className={`rounded-md border px-2 py-1 text-xs font-medium ${note === preset ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--border)] bg-[var(--bg)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
                {preset}
              </button>
            ))}
          </div>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => e.preventDefault()}>
            <label className="sr-only" htmlFor={`note-${report.id}`}>Short note</label>
            <input id={`note-${report.id}`} value={note} onChange={(e) => setNote(e.target.value)} {...FIELDS.resolveReport.note}
              placeholder="Pick a note above or write your own"
              className="min-w-48 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm" />
            <button type="button" disabled={resolve.isPending || note.trim().length < 3} onClick={() => resolve.mutate("resolved")}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)]">Mark handled</button>
            <button type="button" disabled={resolve.isPending || note.trim().length < 3} onClick={() => resolve.mutate("dismissed")}
              className="rounded-lg border border-[var(--border)] px-3.5 py-1.5 text-xs font-semibold hover:bg-[var(--surface2)]">Ignore</button>
          </form>
        </div>
      )}
    </div>
  );
}

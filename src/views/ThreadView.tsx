import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft, Check, ChevronDown, ChevronRight, Flag, Link2, Lock, MessageSquare, Pencil, Rss, Shield, Trash2,
} from "lucide-react";
import { api } from "../api";
import { errMsg, FIELDS, timeAgo, type Comment, type Ctx } from "../app/shared";
import { absoluteUrl, threadPath } from "../app/routing";
import { updateHistoryTitle } from "../app/history";
import { AppLink, Avatar, EmptyState, MarkdownText, OverflowMenu } from "../components/ui";
import { RemovedBanner, ReportOrRemove, ThreadCard, VoteButtons } from "../components/thread";

type CommentSort = "best" | "top" | "new" | "old";

function sortComments(list: Comment[], sort: CommentSort): Comment[] {
  const copy = [...list];
  if (sort === "new") {
    copy.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  } else if (sort === "old") {
    copy.sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
  } else if (sort === "top") {
    copy.sort((a, b) => b.score - a.score || +new Date(a.createdAt) - +new Date(b.createdAt));
  } else {
    // "best": balances score + slight recency tie-breaker
    copy.sort((a, b) => b.score - a.score || +new Date(b.createdAt) - +new Date(a.createdAt));
  }
  return copy;
}

function countDescendants(all: Comment[], id: number): number {
  let count = 0;
  for (const c of all) {
    if (c.parentId === id) {
      count += 1 + countDescendants(all, c.id);
    }
  }
  return count;
}

export function ThreadView({ ctx, id }: { ctx: Ctx; id: number }) {
  const q = useQuery({ queryKey: ["thread", id], queryFn: () => api.getThread({ id }) });
  const [body, setBody] = useState("");
  const [commentSort, setCommentSort] = useState<CommentSort>("best");
  const [error, setError] = useState("");
  const comment = useMutation({
    mutationFn: () => api.createComment({ threadId: id, parentId: null, body: body.trim(), aiLabeled: false }),
    onSuccess: () => { setBody(""); setError(""); ctx.invalidate(); },
    onError: (e) => setError(errMsg(e)),
  });
  const loadedThread = q.data?.thread ?? null;
  useEffect(() => {
    if (!loadedThread) return;
    const where = loadedThread.isProfilePost ? `@${loadedThread.author.handle}` : `b/${loadedThread.branchSlug}`;
    const displayTitle = loadedThread.title || loadedThread.body.slice(0, 60) || "Post";
    document.title = `${displayTitle} — ${where} — Banyan`;
    const canonical = threadPath(loadedThread.id, loadedThread.isProfilePost ? undefined : loadedThread.branchSlug);
    if (typeof window !== "undefined" && window.location.pathname !== canonical) {
      window.history.replaceState(null, "", `${canonical}${window.location.hash}`);
    }
    updateHistoryTitle(canonical, displayTitle, where);
    // Scroll to #comment-:id permalink if present
    if (typeof window !== "undefined" && window.location.hash.startsWith("#comment-")) {
      const targetId = window.location.hash.slice(1);
      requestAnimationFrame(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
  }, [loadedThread]);

  const allComments = q.data?.comments ?? [];
  const roots = useMemo(
    () => sortComments(allComments.filter((c) => c.parentId === null), commentSort),
    [allComments, commentSort],
  );

  if (q.isPending) return <p className="py-16 text-center text-[var(--dim)]">Loading…</p>;
  if (!loadedThread) return <EmptyState title="Post not found" />;
  const thread = loadedThread;
  const branch = q.data?.branch ?? null;
  const canonicalPath = threadPath(thread.id, thread.isProfilePost ? undefined : thread.branchSlug);
  const backView = thread.isProfilePost
    ? ({ kind: "profile", handle: thread.author.handle } as const)
    : ({ kind: "branch", slug: thread.branchSlug } as const);
  const backLabel = thread.isProfilePost ? `@${thread.author.handle}` : `b/${thread.branchSlug}`;
  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <AppLink ctx={ctx} view={backView}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-sm font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
          <ArrowLeft size={15} aria-hidden /> {backLabel}
        </AppLink>
        {!thread.nsfw && !thread.removedReason && (
          <a href={`${canonicalPath}.rss`} target="_blank" rel="noreferrer"
            title="Subscribe to new comments on this thread via RSS"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--dim)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)]">
            <Rss size={12} aria-hidden /> Thread RSS
          </a>
        )}
      </div>
      <ThreadCard ctx={ctx} thread={thread} full />

      <section className="mt-5">
        {thread.locked && (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-[var(--marigold)]/40 bg-[var(--surface)] px-4 py-3 text-sm">
            <Lock size={16} aria-hidden className="shrink-0 text-[var(--marigold)]" />
            <span>
              <strong>Comments are locked.</strong>{" "}
              {thread.lockedReason && <span className="text-[var(--dim)]">{thread.lockedReason}</span>}
            </span>
          </div>
        )}
        {!thread.removedReason && !thread.locked && ctx.canWrite && (
          <form className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!body.trim()) { setError("Write something first."); return; }
              ctx.needProfile(() => comment.mutate());
            }}>
            <label htmlFor="new-comment" className="sr-only">
              {ctx.me ? `Reply as @${ctx.me.handle}` : "Write a reply"}
            </label>
            <textarea id="new-comment" value={body} onChange={(e) => setBody(e.target.value)} rows={2} {...FIELDS.createComment.body}
              placeholder="Write a reply…"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none" />
            {error && <p className="mt-1 text-xs text-[var(--danger)]">{error}</p>}
            <div className="mt-2 flex justify-end">
              <button type="submit" disabled={comment.isPending}
                className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                {ctx.me ? "Reply" : "Sign in to reply"}
              </button>
            </div>
          </form>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
          <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--dim)]">
            {thread.commentCount} {thread.commentCount === 1 ? "Comment" : "Comments"}
          </h2>
          {allComments.length > 1 && (
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5" role="group" aria-label="Sort comments">
              {(["best", "top", "new", "old"] as CommentSort[]).map((s) => (
                <button key={s} type="button" onClick={() => setCommentSort(s)} aria-pressed={commentSort === s}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-semibold capitalize transition-colors ${commentSort === s ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 sm:px-4">
          {roots.length === 0 && !thread.removedReason && (
            <p className="py-6 text-center text-sm text-[var(--dim)]">
              No comments yet. Be the first to reply.
            </p>
          )}
          <div className="divide-y divide-[var(--border)]/70">
            {roots.map((c) => (
              <div key={c.id} className="py-3">
                <CommentNode
                  ctx={ctx}
                  comment={c}
                  all={allComments}
                  depth={0}
                  isMod={branch?.isMod ?? false}
                  locked={thread.locked}
                  canonicalPath={canonicalPath}
                  commentSort={commentSort}
                />
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

export function CommentNode({
  ctx,
  comment,
  all,
  depth,
  isMod,
  locked = false,
  canonicalPath,
  commentSort = "best",
}: {
  ctx: Ctx;
  comment: Comment;
  all: Comment[];
  depth: number;
  isMod: boolean;
  locked?: boolean;
  canonicalPath: string;
  commentSort?: CommentSort;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editBody, setEditBody] = useState(comment.body);
  const [showReport, setShowReport] = useState(false);
  const [body, setBody] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const isAuthor = ctx.me?.id === comment.author.id;
  const children = useMemo(
    () => sortComments(all.filter((c) => c.parentId === comment.id), commentSort),
    [all, comment.id, commentSort],
  );
  const hiddenCount = useMemo(() => countDescendants(all, comment.id), [all, comment.id]);

  const reply = useMutation({
    mutationFn: () => api.createComment({ threadId: comment.threadId, parentId: comment.id, body: body.trim(), aiLabeled: false }),
    onSuccess: () => { setBody(""); setReplying(false); ctx.invalidate(); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const saveEdit = useMutation({
    mutationFn: () => api.editComment({ commentId: comment.id, body: editBody.trim(), aiLabeled: false }),
    onSuccess: () => { setEditing(false); ctx.invalidate(); ctx.notify("Comment updated."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  const deleteComment = useMutation({
    mutationFn: () => api.deleteComment({ commentId: comment.id }),
    onSuccess: () => { ctx.invalidate(); ctx.notify("Comment deleted."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const copyPermalink = () => {
    const url = `${absoluteUrl(canonicalPath)}#comment-${comment.id}`;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(url).then(() => {
        setCopiedLink(true);
        ctx.notify("Comment link copied.");
        setTimeout(() => setCopiedLink(false), 1800);
      });
    } else {
      ctx.notify(url);
    }
  };

  const removed = !!comment.removedReason;
  return (
    <div
      id={`comment-${comment.id}`}
      className={depth > 0 ? "ml-2 border-l-2 border-[var(--border)] pl-3 transition-colors hover:border-[var(--accent)]/60 sm:ml-3 sm:pl-4" : ""}
    >
      <article className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--dim)]">
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? `Expand comment by @${comment.author.handle}` : `Collapse comment by @${comment.author.handle}`}
            title={collapsed ? "Expand thread" : "Collapse thread"}
            className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--accent)]"
          >
            {collapsed ? <ChevronRight size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
          </button>
          <button type="button" onClick={() => ctx.go({ kind: "profile", handle: comment.author.handle })}
            className="inline-flex items-center gap-1.5 font-semibold text-[var(--text)] hover:text-[var(--accent)]">
            <Avatar profile={comment.author} size={18} /> @{comment.author.handle}
          </button>
          <span aria-hidden>·</span>
          <a href={`${canonicalPath}#comment-${comment.id}`}
            onClick={(e) => { e.preventDefault(); copyPermalink(); }}
            title="Copy permalink to this comment"
            className="hover:underline">
            {timeAgo(comment.createdAt)}
          </a>
          {comment.editedAt && <span className="italic">(edited)</span>}
          {comment.aiLabeled && (
            <span className="rounded bg-[var(--surface2)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--dim)]">
              AI-assisted
            </span>
          )}
          {collapsed && (
            <button type="button" onClick={() => setCollapsed(false)}
              className="ml-1 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent)] hover:underline">
              +{hiddenCount + 1} collapsed
            </button>
          )}
        </div>

        {!collapsed && (
          <>
            {removed && comment.removedReason ? (
              <div className="mt-1.5">
                <RemovedBanner ctx={ctx} targetType="comment" targetId={comment.id} reason={comment.removedReason}
                  removedBy={comment.removedBy} isAuthor={ctx.me?.id === comment.author.id} isMod={isMod} />
              </div>
            ) : editing ? (
              <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); if (editBody.trim()) saveEdit.mutate(); }}>
                <textarea value={editBody} onChange={(e) => setEditBody(e.target.value)} rows={2} {...FIELDS.createComment.body}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none" />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setEditing(false)} className="rounded-lg px-3 py-1 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)]">Cancel</button>
                  <button type="submit" disabled={saveEdit.isPending || !editBody.trim()} className="rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-[var(--on-accent)]">Save</button>
                </div>
              </form>
            ) : (
              <div className="mt-1.5 text-[var(--text)]/95">
                <MarkdownText ctx={ctx} text={comment.body} />
              </div>
            )}

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <VoteButtons ctx={ctx} targetType="comment" targetId={comment.id} score={comment.score} myVote={comment.myVote} disabled={removed} />
              {!removed && ctx.canWrite && !locked && (
                <button type="button" onClick={() => ctx.needProfile(() => setReplying(!replying))}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-[var(--dim)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                  <MessageSquare size={13} aria-hidden /> Reply
                </button>
              )}
              <button type="button" onClick={copyPermalink}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-semibold text-[var(--dim)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                {copiedLink ? <Check size={13} aria-hidden /> : <Link2 size={13} aria-hidden />}
                <span>{copiedLink ? "Copied" : "Link"}</span>
              </button>
              {!removed && ctx.canWrite && (
                <OverflowMenu iconOnly items={[
                  ...(isAuthor && comment.body !== "[deleted]" ? [{
                    label: "Edit comment",
                    icon: <Pencil size={15} aria-hidden />,
                    onClick: () => { setEditBody(comment.body); setEditing(true); },
                  }, {
                    label: "Delete comment",
                    icon: <Trash2 size={15} aria-hidden />,
                    onClick: () => deleteComment.mutate(),
                  }] : []),
                  ...(!isAuthor ? [{
                    label: isMod ? "Remove comment" : "Report comment",
                    icon: isMod ? <Shield size={15} aria-hidden /> : <Flag size={15} aria-hidden />,
                    onClick: () => ctx.needProfile(() => setShowReport(true)),
                  }] : []),
                ]} />
              )}
            </div>

            {replying && (
              <form className="mt-2" onSubmit={(e) => { e.preventDefault(); if (body.trim()) reply.mutate(); }}>
                <label className="sr-only" htmlFor={`reply-${comment.id}`}>Reply to @{comment.author.handle}</label>
                <textarea id={`reply-${comment.id}`} value={body} onChange={(e) => setBody(e.target.value)} rows={2} {...FIELDS.createComment.body}
                  placeholder={`Reply to @${comment.author.handle}…`}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none" />
                <div className="mt-1.5 flex justify-end gap-2">
                  <button type="button" onClick={() => setReplying(false)} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)]">Cancel</button>
                  <button type="submit" disabled={reply.isPending || !body.trim()} className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)]">Reply</button>
                </div>
              </form>
            )}
            {showReport && (
              <ReportOrRemove ctx={ctx} targetType="comment" targetId={comment.id} isMod={isMod} onDone={() => setShowReport(false)} />
            )}
          </>
        )}
      </article>
      {!collapsed && children.length > 0 && (
        <div className="mt-3 space-y-3">
          {children.map((c) => (
            <CommentNode
              key={c.id}
              ctx={ctx}
              comment={c}
              all={all}
              depth={depth + 1}
              isMod={isMod}
              locked={locked}
              canonicalPath={canonicalPath}
              commentSort={commentSort}
            />
          ))}
        </div>
      )}
    </div>
  );
}

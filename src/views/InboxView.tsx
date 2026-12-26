import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Ban, Bell, MessageSquare, Plus, Send } from "lucide-react";
import { api } from "../api";
import { errMsg, timeAgo, type Ctx } from "../app/shared";
import { Avatar, EmptyState, RichText } from "../components/ui";

export function InboxView({ ctx, initialTab, initialChatHandle }: {
  ctx: Ctx; initialTab?: "replies" | "chat"; initialChatHandle?: string;
}) {
  const [tab, setTab] = useState<"replies" | "chat">(initialTab ?? (initialChatHandle ? "chat" : "replies"));
  const [activePeer, setActivePeer] = useState<string | null>(initialChatHandle ?? null);
  const [startingNew, setStartingNew] = useState(false);
  const [newHandle, setNewHandle] = useState("");
  const [draftMsg, setDraftMsg] = useState("");
  const [chatError, setChatError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
    if (initialChatHandle) {
      setTab("chat");
      setActivePeer(initialChatHandle);
    }
  }, [initialTab, initialChatHandle]);

  const repliesQ = useQuery({ queryKey: ["inbox"], queryFn: () => api.getInbox({}), enabled: !!ctx.me });
  const chatsQ = useQuery({ queryKey: ["chats"], queryFn: () => api.getChats({}), enabled: !!ctx.me });
  const msgsQ = useQuery({
    queryKey: ["chat-messages", activePeer],
    queryFn: () => api.getChatMessages({ handle: activePeer ?? "" }),
    enabled: !!ctx.me && !!activePeer && tab === "chat",
  });

  useEffect(() => {
    if (!ctx.me || tab !== "replies" || !repliesQ.data) return;
    try {
      localStorage.setItem(`banyan-inbox-seen-${ctx.me.handle}`, String(Date.now()));
      window.dispatchEvent(new Event("banyan-inbox-seen"));
    } catch { /* ignore */ }
  }, [ctx.me, tab, repliesQ.data?.replies.length]);

  useEffect(() => {
    if (msgsQ.data) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [msgsQ.data?.messages.length, activePeer]);

  const sendMut = useMutation({
    mutationFn: () => api.sendMessage({ handle: activePeer ?? "", body: draftMsg }),
    onSuccess: () => {
      setDraftMsg("");
      setChatError("");
      ctx.invalidate();
    },
    onError: (e) => setChatError(errMsg(e)),
  });

  const blockMut = useMutation({
    mutationFn: (handle: string) => api.toggleBlockUser({ handle }),
    onSuccess: (r, handle) => {
      ctx.invalidate();
      ctx.notify(r.blocked ? `Blocked @${handle}.` : `Unblocked @${handle}.`);
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const startChat = (handle: string) => {
    const clean = handle.trim().toLowerCase().replace(/^@/, "");
    if (!clean) return;
    setActivePeer(clean);
    setStartingNew(false);
    setNewHandle("");
    setChatError("");
  };

  const unreadTotal = chatsQ.data?.totalUnread ?? 0;
  const replyCount = repliesQ.data?.replies.length ?? 0;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5">
        <h1 className="font-serif-display text-2xl font-bold">Inbox</h1>
        {ctx.me && (
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5" role="tablist" aria-label="Inbox sections">
            <button type="button" role="tab" aria-selected={tab === "replies"}
              onClick={() => setTab("replies")}
              className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${tab === "replies" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
              Replies {replyCount > 0 ? `(${replyCount})` : ""}
            </button>
            <button type="button" role="tab" aria-selected={tab === "chat"}
              onClick={() => setTab("chat")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition-colors ${tab === "chat" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
              Chat
              {unreadTotal > 0 && (
                <span className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${tab === "chat" ? "bg-white/25 text-white" : "bg-[var(--accent)] text-[var(--on-accent)]"}`}>
                  {unreadTotal}
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      {!ctx.me && (
        <div className="mt-3">
          <EmptyState title="Sign in to see your inbox"
            body={ctx.canWrite ? "Replies, @mentions, and direct messages will show up here." : "You have view-only access here."}
            action={ctx.canWrite ? <button type="button" onClick={ctx.openProfileForm} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]">Sign in</button> : undefined} />
        </div>
      )}

      {ctx.me && tab === "replies" && (
        <div className="mt-3 space-y-2.5">
          {repliesQ.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">Loading…</p>}
          {repliesQ.error && <p className="py-10 text-center text-sm text-[var(--danger)]">Couldn't load your inbox. {errMsg(repliesQ.error)}</p>}
          {repliesQ.data && repliesQ.data.replies.length === 0 && (
            <EmptyState title="No replies or mentions yet" body="When someone replies to your post or mentions @you, it will show up here." />
          )}
          {repliesQ.data?.replies.map((r) => (
            <button key={r.id} type="button" onClick={() => ctx.go({ kind: "thread", id: r.threadId, branchSlug: r.branchSlug && r.branchSlug !== "profile" ? r.branchSlug : undefined })}
              className="block w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left transition-colors hover:border-[var(--accent)]/40">
              <span className="flex items-center gap-2 text-xs text-[var(--dim)]">
                <Avatar profile={r.author} size={20} />
                <span>
                  <strong className="text-[var(--text)]">@{r.author.handle}</strong>{" "}
                  {r.kind === "mention" ? "mentioned you in a comment" : `replied to your ${r.kind}`} · {timeAgo(r.createdAt)}
                </span>
              </span>
              <span className="mt-1.5 block whitespace-pre-wrap text-sm leading-relaxed">{r.body}</span>
              <span className="mt-1.5 block truncate text-xs font-medium text-[var(--dim)]">b/{r.branchSlug} · {r.threadTitle}</span>
            </button>
          ))}
        </div>
      )}

      {ctx.me && tab === "chat" && (
        <div className="mt-3 grid min-h-[440px] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] sm:grid-cols-[240px_1fr]">
          {/* Conversations sidebar */}
          <div className={`flex flex-col border-[var(--border)] sm:border-r ${activePeer ? "hidden sm:flex" : "flex"}`}>
            <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2.5">
              <span className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Messages</span>
              <button type="button" onClick={() => setStartingNew((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2 py-1 text-[11px] font-semibold text-[var(--on-accent)] hover:opacity-90">
                <Plus size={12} aria-hidden /> New
              </button>
            </div>

            {startingNew && (
              <div className="border-b border-[var(--border)] bg-[var(--bg)] p-2.5">
                <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); startChat(newHandle); }}>
                  <input value={newHandle} onChange={(e) => setNewHandle(e.target.value)}
                    placeholder="@username" autoFocus
                    className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs focus:border-[var(--accent)] focus:outline-none" />
                  <button type="submit" disabled={!newHandle.trim()}
                    className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-[var(--on-accent)]">
                    Go
                  </button>
                </form>
                {chatsQ.data && chatsQ.data.people.length > 0 && (
                  <div className="mt-2 space-y-0.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--dim)]">People</p>
                    {chatsQ.data.people.slice(0, 6).map((p) => (
                      <button key={p.id} type="button" onClick={() => startChat(p.handle)}
                        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-[var(--surface2)]">
                        <Avatar profile={p} size={20} />
                        <span className="truncate font-medium">@{p.handle}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex-1 divide-y divide-[var(--border)]/60 overflow-y-auto">
              {chatsQ.data && chatsQ.data.conversations.length === 0 && !startingNew && (
                <div className="p-5 text-center">
                  <p className="text-sm font-semibold">No chats yet</p>
                  <p className="mt-1 text-xs text-[var(--dim)]">Click New above or Message on anyone&apos;s profile.</p>
                </div>
              )}
              {chatsQ.data?.conversations.map((c) => {
                const selected = activePeer === c.peer.handle;
                return (
                  <button key={c.peer.id} type="button" onClick={() => setActivePeer(c.peer.handle)}
                    className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors ${selected ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface2)]/60"}`}>
                    <Avatar profile={c.peer} size={32} showStatus />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-xs font-bold">@{c.peer.handle}</span>
                        <span className="shrink-0 text-[10px] text-[var(--dim)]">{timeAgo(c.lastMessage.createdAt)}</span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-[var(--dim)]">
                        {c.lastMessage.fromMe ? "You: " : ""}{c.lastMessage.body}
                      </p>
                    </div>
                    {c.unreadCount > 0 && (
                      <span className="mt-1 shrink-0 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--on-accent)]">
                        {c.unreadCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active conversation pane */}
          <div className={`flex flex-col ${activePeer ? "flex" : "hidden sm:flex"}`}>
            {!activePeer ? (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                <MessageSquare size={28} aria-hidden className="text-[var(--dim)] opacity-60" />
                <p className="mt-2 text-sm font-semibold">Select a conversation</p>
                <p className="mt-1 max-w-xs text-xs text-[var(--dim)]">Pick an existing chat on the left or click New to message any @username.</p>
              </div>
            ) : msgsQ.error ? (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                <p className="text-sm font-semibold text-[var(--danger)]">{errMsg(msgsQ.error)}</p>
                <button type="button" onClick={() => setActivePeer(null)}
                  className="mt-3 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--surface2)]">
                  Back
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <button type="button" onClick={() => setActivePeer(null)} aria-label="Back to conversations"
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--dim)] hover:bg-[var(--surface2)] sm:hidden">
                      <ArrowLeft size={16} aria-hidden />
                    </button>
                    {msgsQ.data?.peer && (
                      <button type="button" onClick={() => ctx.go({ kind: "profile", handle: msgsQ.data.peer.handle })}
                        className="flex min-w-0 items-center gap-2 text-left hover:opacity-85">
                        <Avatar profile={msgsQ.data.peer} size={28} showStatus />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-bold leading-tight">{msgsQ.data.peer.name}</span>
                          <span className="block truncate text-[11px] text-[var(--dim)]">@{msgsQ.data.peer.handle}</span>
                        </span>
                      </button>
                    )}
                  </div>
                  {msgsQ.data?.peer && (
                    <button type="button" disabled={blockMut.isPending}
                      onClick={() => blockMut.mutate(msgsQ.data.peer.handle)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors ${msgsQ.data.isBlocked ? "border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)]" : "border-[var(--border)] text-[var(--dim)] hover:text-[var(--danger)]"}`}>
                      <Ban size={12} aria-hidden /> {msgsQ.data.isBlocked ? "Unblock" : "Block"}
                    </button>
                  )}
                </div>

                <div className="flex-1 space-y-2 overflow-y-auto p-3" style={{ maxHeight: "360px" }}>
                  {msgsQ.isPending && <p className="py-8 text-center text-xs text-[var(--dim)]">Loading messages…</p>}
                  {msgsQ.data && msgsQ.data.messages.length === 0 && (
                    <p className="py-10 text-center text-xs text-[var(--dim)]">Say hi to @{msgsQ.data.peer.handle}!</p>
                  )}
                  {msgsQ.data?.messages.map((m) => (
                    <div key={m.id} className={`flex flex-col ${m.fromMe ? "items-end" : "items-start"}`}>
                      <div className={`max-w-[80%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${m.fromMe ? "rounded-br-sm bg-[var(--accent)] text-[var(--on-accent)]" : "rounded-bl-sm bg-[var(--surface2)] text-[var(--text)]"}`}>
                        {m.body}
                      </div>
                      <span className="mt-0.5 px-1 text-[10px] text-[var(--dim)]">
                        {timeAgo(m.createdAt)}{m.fromMe && m.readAt ? " · Read" : ""}
                      </span>
                    </div>
                  ))}
                  <div ref={endRef} />
                </div>

                <div className="border-t border-[var(--border)] p-2.5">
                  {msgsQ.data?.isBlocked ? (
                    <p className="py-1.5 text-center text-xs text-[var(--dim)]">You blocked @{msgsQ.data.peer.handle}. Unblock them to message.</p>
                  ) : msgsQ.data?.blockedByPeer ? (
                    <p className="py-1.5 text-center text-xs text-[var(--dim)]">@{msgsQ.data.peer.handle} isn&apos;t accepting messages right now.</p>
                  ) : (
                    <form className="flex items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!draftMsg.trim()) return;
                        sendMut.mutate();
                      }}>
                      <textarea rows={1} value={draftMsg}
                        onChange={(e) => setDraftMsg(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            if (draftMsg.trim() && !sendMut.isPending) sendMut.mutate();
                          }
                        }}
                        placeholder={`Message @${activePeer}…`}
                        maxLength={2000}
                        className="max-h-28 min-w-0 flex-1 resize-none rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[16px] focus:border-[var(--accent)] focus:outline-none sm:text-sm" />
                      <button type="submit" disabled={sendMut.isPending || !draftMsg.trim()}
                        aria-label="Send message"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--on-accent)] hover:opacity-90">
                        <Send size={15} aria-hidden />
                      </button>
                    </form>
                  )}
                  {chatError && <p className="mt-1 text-xs font-medium text-[var(--danger)]">{chatError}</p>}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
export default InboxView;

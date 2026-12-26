import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { MoreHorizontal, Plus, X } from "lucide-react";
import { api } from "../api";
import { errMsg, type Ctx, type Profile, type Sort, type View } from "../app/shared";
import { isPlainLeftClick, tagPath, viewToPath } from "../app/routing";

export function AppLink({
  view,
  ctx,
  className,
  ariaLabel,
  ariaCurrent,
  onNavigate,
  children,
}: {
  view: View;
  ctx: Ctx;
  className?: string;
  ariaLabel?: string;
  ariaCurrent?: "page" | undefined;
  onNavigate?: () => void;
  children: ReactNode;
}) {
  const href = viewToPath(view);
  return (
    <a
      href={href}
      aria-label={ariaLabel}
      aria-current={ariaCurrent}
      className={className}
      onClick={(e) => {
        if (!isPlainLeftClick(e)) return;
        e.preventDefault();
        onNavigate?.();
        ctx.go(view);
      }}
    >
      {children}
    </a>
  );
}

export function BanyanMark({ size = 34 }: { size?: number }) {
  // Original skinny bare-branch tree: tall thin trunk, wide irregular
  // leafless canopy, small flared root base. --text keeps it a dark
  // silhouette in light mode and readable on OLED black.
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Banyan tree logo">
      <g stroke="var(--text)" fill="none" strokeLinecap="round">
        <path d="M32 27 C26 23 19 19 12 17 L4 14" strokeWidth="3.2" />
        <path d="M32 25 C27 18 22 12 16 8 L8 4" strokeWidth="3" />
        <path d="M32 24 C31.5 17 30.5 10 28 3" strokeWidth="3" />
        <path d="M33 24 C38 17 44 11 51 7 L59 3" strokeWidth="3" />
        <path d="M33 27 C40 24 48 22 55 21 L61 19" strokeWidth="3.2" />
        <path d="M31.5 31 C27 29.5 22 28.5 17 28" strokeWidth="2.4" />
        <path d="M33 31 C38 29.5 43 28.5 48 27.5" strokeWidth="2.4" />
        <path d="M13 17 L9 9" strokeWidth="2" />
        <path d="M19 19.5 L16 11" strokeWidth="2" />
        <path d="M22 13 L21 5" strokeWidth="2" />
        <path d="M30.5 13 L25 7" strokeWidth="2" />
        <path d="M31.5 16 L37 8" strokeWidth="2" />
        <path d="M43 12.5 L45 4" strokeWidth="2" />
        <path d="M49 22 L53 15" strokeWidth="2" />
        <path d="M55 21 L58 26" strokeWidth="1.8" />
      </g>
      <path
        d="M31.4 23.5 L33.6 23.5 C33.3 33 33.4 43 34.4 51.5 L39 58 L32 55.6 L25 58 L29.6 51.5 C30.6 43 30.8 33 31.4 23.5 Z"
        fill="var(--text)"
      />
    </svg>
  );
}

export function Avatar({ profile, size = 36, showStatus = false }: { profile: Profile; size?: number; showStatus?: boolean }) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => { setImgFailed(false); }, [profile.avatarUrl]);
  const dotSize = size >= 48 ? 12 : size >= 28 ? 9 : 7;
  const imgEl = profile.avatarUrl && !imgFailed ? (
    <img
      src={profile.avatarUrl}
      alt=""
      aria-hidden
      onError={() => setImgFailed(true)}
      className="inline-block shrink-0 object-cover"
      style={{
        width: size, height: size,
        borderRadius: "32% 32% 32% 32% / 32% 32% 32% 32%",
      }}
    />
  ) : (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center font-bold text-white"
      style={{
        width: size, height: size, background: profile.accent,
        borderRadius: "32% 32% 32% 32% / 32% 32% 32% 32%",
        fontSize: size * 0.44,
      }}
    >
      {(profile.name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
  if (!showStatus || !profile.showOnline) return imgEl;
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      {imgEl}
      <span
        aria-label="Online"
        title="Online"
        className="absolute -bottom-0.5 -right-0.5 rounded-full bg-emerald-500 ring-2 ring-[var(--surface)]"
        style={{ width: dotSize, height: dotSize }}
      />
    </span>
  );
}

export function SidebarItem({ icon, label, active, onClick }: { icon: ReactNode; label: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? "page" : undefined}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${active ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]" : "font-medium text-[var(--text)]/85 hover:bg-[var(--surface2)]/80 hover:text-[var(--text)]"}`}>
      {icon}
      <span>{label}</span>
    </button>
  );
}

export function BottomTab({ label, icon, active, onClick, ariaLabel }: { label: string; icon: ReactNode; active: boolean; onClick: () => void; ariaLabel?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={ariaLabel} aria-current={active ? "page" : undefined}
      className={`relative z-10 flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-[22px] px-1 py-1.5 text-[11px] font-semibold leading-tight transition-all duration-200 active:scale-95 ${active ? "liquid-glass-pill text-[var(--accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
      <span className="flex h-6 items-center justify-center">{icon}</span>
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

export function MenuItem({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-sm font-medium hover:bg-[var(--surface2)]">
      {icon}{label}
    </button>
  );
}

export function Sheet({ title, onClose, compact = false, children }: { title: string; onClose: () => void; compact?: boolean; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center overflow-hidden bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label={title}
      onClick={onClose}>
      <div className={`max-h-[92dvh] w-full ${compact ? "max-w-md" : "max-w-lg"} overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-2xl border border-[var(--border)] bg-[var(--surface)] p-5 pb-24 shadow-xl sm:rounded-2xl sm:pb-5`}
        onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
          <h2 className="min-w-0 truncate font-serif-display text-xl font-bold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
            <X size={18} aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center">
      <div className="flex justify-center opacity-80"><BanyanMark size={38} /></div>
      <h2 className="mt-2.5 font-serif-display text-xl font-bold">{title}</h2>
      {body ? <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--dim)]">{body}</p> : null}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function PlantStarters({ ctx }: { ctx: Ctx }) {
  const plant = useMutation({
    mutationFn: () => api.ensureStarterBranches({}),
    onSuccess: () => { ctx.invalidate(); ctx.notify("Starter boards created."); },
    onError: (e) => ctx.notify(errMsg(e)),
  });
  return (
    <button type="button" disabled={plant.isPending} onClick={() => plant.mutate()}
      className="flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
      <Plus size={16} aria-hidden /> {plant.isPending ? "Creating…" : "Create starter boards"}
    </button>
  );
}

export function SortBar({ sort, setSort }: { sort: Sort; setSort: (s: Sort) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5" role="group" aria-label="Sort posts">
      {(["hot", "new", "top", "active"] as Sort[]).map((s) => (
        <button key={s} type="button" onClick={() => setSort(s)} aria-pressed={sort === s}
          className={`rounded-md px-2.5 py-1 text-xs font-semibold capitalize transition-colors sm:px-3 ${sort === s ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
          {s}
        </button>
      ))}
    </div>
  );
}

export function OverflowMenu({ items, iconOnly = false }: { items: { label: string; icon: ReactNode; onClick: () => void }[]; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const toggle = () => {
    if (!open && ref.current && typeof window !== "undefined") {
      const rect = ref.current.getBoundingClientRect();
      const estimatedHeight = items.length * 40 + 16;
      const bottomSafeReserve = window.innerWidth < 1024 ? 112 : 16;
      const spaceBelow = window.innerHeight - rect.bottom - bottomSafeReserve;
      setOpenUp(spaceBelow < estimatedHeight && rect.top > estimatedHeight);
    }
    setOpen((v) => !v);
  };
  if (items.length === 0) return null;
  return (
    <span ref={ref} className="relative inline-flex">
      <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open}
        aria-label={iconOnly ? "More options" : undefined}
        className={`flex items-center gap-1 rounded-md text-xs font-semibold text-[var(--dim)] transition-colors hover:bg-[var(--surface2)] hover:text-[var(--text)] ${iconOnly ? "h-7 w-7 justify-center" : "px-2 py-1"}`}>
        <MoreHorizontal size={iconOnly ? 16 : 15} aria-hidden />{!iconOnly && "More"}
      </button>
      {open && (
        <span
          role="menu"
          className={`absolute right-0 z-40 block max-h-[60vh] w-48 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xl ${openUp ? "bottom-full mb-1" : "top-full mt-1"}`}
        >
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem"
              onClick={() => { setOpen(false); item.onClick(); }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-[var(--text)] hover:bg-[var(--surface2)]">
              {item.icon}{item.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

// Renders text with #hashtags and @mentions as tappable links.
const TAG_OR_MENTION_RE = /(^|[\s([{"'“])((?:#(?=[A-Za-z0-9_]*[A-Za-z_])[A-Za-z0-9_]{2,30})|(?:@[A-Za-z0-9_]{3,24}))/g;
export function RichText({ ctx, text, onPlainClick, plainHref }: { ctx: Ctx; text: string; onPlainClick?: () => void; plainHref?: string }) {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  const plain = (s: string) => {
    if (!s) return;
    if (plainHref && onPlainClick) {
      nodes.push(
        <a
          key={key++}
          href={plainHref}
          onClick={(e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            onPlainClick();
          }}
          className="min-h-0 text-left hover:underline"
        >
          {s}
        </a>,
      );
    } else if (onPlainClick) {
      nodes.push(<button key={key++} type="button" onClick={onPlainClick} className="min-h-0 text-left">{s}</button>);
    } else {
      nodes.push(<span key={key++}>{s}</span>);
    }
  };
  for (const m of text.matchAll(TAG_OR_MENTION_RE)) {
    const idx = m.index ?? 0;
    const prefix = m[1] ?? "";
    const token = m[2] ?? "";
    plain(text.slice(last, idx) + prefix);
    if (token.startsWith("#")) {
      const cleanTag = token.slice(1).toLowerCase();
      nodes.push(
        <a
          key={key++}
          href={tagPath(cleanTag)}
          onClick={(e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            ctx.go({ kind: "hashtag", tag: cleanTag });
          }}
          aria-label={`Posts tagged ${token.toLowerCase()}`}
          className="min-h-0 font-semibold text-[var(--accent)] hover:underline"
        >
          {token}
        </a>,
      );
    } else {
      const handle = token.slice(1).toLowerCase();
      nodes.push(
        <a
          key={key++}
          href={`/u/${encodeURIComponent(handle)}`}
          onClick={(e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            ctx.go({ kind: "profile", handle });
          }}
          className="min-h-0 font-semibold text-[var(--accent)] hover:underline"
        >
          {token}
        </a>,
      );
    }
    last = idx + prefix.length + token.length;
  }
  plain(text.slice(last));
  return <>{nodes}</>;
}

// Safe inline markdown renderer (bold, italic, inline code, https links, #hashtags, @mentions — zero raw HTML)
const INLINE_MD_RE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
function renderInlineMarkdown(ctx: Ctx, line: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(INLINE_MD_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      out.push(<RichText key={`${keyPrefix}-t-${k++}`} ctx={ctx} text={line.slice(last, idx)} />);
    }
    if (m[1]) {
      out.push(
        <code key={`${keyPrefix}-c-${k++}`} className="rounded bg-[var(--surface2)] px-1.5 py-0.5 font-mono text-[0.85em]">
          {m[1].slice(1, -1)}
        </code>,
      );
    } else if (m[2]) {
      out.push(<strong key={`${keyPrefix}-b-${k++}`}><RichText ctx={ctx} text={m[2].slice(2, -2)} /></strong>);
    } else if (m[3]) {
      out.push(<em key={`${keyPrefix}-i-${k++}`}><RichText ctx={ctx} text={m[3].slice(1, -1)} /></em>);
    } else if (m[4] && m[5] && m[6]) {
      out.push(
        <a key={`${keyPrefix}-l-${k++}`} href={m[6]} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline decoration-[var(--accent)]/50 hover:decoration-[var(--accent)]">
          {m[5]}
        </a>,
      );
    }
    last = idx + m[0].length;
  }
  if (last < line.length) {
    out.push(<RichText key={`${keyPrefix}-e-${k++}`} ctx={ctx} text={line.slice(last)} />);
  }
  return out;
}

export function MarkdownText({ ctx, text, className = "" }: { ctx: Ctx; text: string; className?: string }) {
  // Split fenced code blocks first so markdown inside code fences is preserved verbatim
  const segments = text.split(/(```[\s\S]*?```)/g);
  return (
    <div className={`space-y-2 text-sm leading-relaxed ${className}`}>
      {segments.map((seg, sIdx) => {
        if (seg.startsWith("```") && seg.endsWith("```") && seg.length >= 6) {
          const inner = seg.slice(3, -3).replace(/^[a-zA-Z0-9_-]*\n/, "");
          return (
            <pre key={`code-${sIdx}`} className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-xs leading-relaxed">
              <code>{inner}</code>
            </pre>
          );
        }
        const trimmed = seg.trim();
        if (!trimmed) return null;
        const blocks = trimmed.split(/\n{2,}/);
        return blocks.map((block, bIdx) => {
          const lines = block.split("\n");
          if (lines.every((l) => l.trim().startsWith(">"))) {
            return (
              <blockquote key={`q-${sIdx}-${bIdx}`} className="border-l-2 border-[var(--accent)]/60 pl-3 text-[var(--dim)] italic">
                {lines.map((l, li) => (
                  <p key={li}>{renderInlineMarkdown(ctx, l.replace(/^\s*>\s?/, ""), `q-${sIdx}-${bIdx}-${li}`)}</p>
                ))}
              </blockquote>
            );
          }
          if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
            return (
              <ul key={`ul-${sIdx}-${bIdx}`} className="list-disc space-y-1 pl-5">
                {lines.map((l, li) => (
                  <li key={li}>{renderInlineMarkdown(ctx, l.replace(/^\s*[-*]\s+/, ""), `ul-${sIdx}-${bIdx}-${li}`)}</li>
                ))}
              </ul>
            );
          }
          return (
            <p key={`p-${sIdx}-${bIdx}`} className="whitespace-pre-wrap">
              {lines.map((l, li) => (
                <span key={li}>
                  {li > 0 && "\n"}
                  {renderInlineMarkdown(ctx, l, `p-${sIdx}-${bIdx}-${li}`)}
                </span>
              ))}
            </p>
          );
        });
      })}
    </div>
  );
}

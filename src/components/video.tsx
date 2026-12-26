import { useState } from "react";
import { ExternalLink, Eye } from "lucide-react";

export type VideoEmbed =
  | { kind: "iframe"; src: string; provider: string }
  | { kind: "social"; src: string; provider: "X" | "Threads"; originalUrl: string }
  | { kind: "video"; src: string };

export function parseVideoEmbed(rawUrl: string | null | undefined, dark = false): VideoEmbed | null {
  if (!rawUrl) return null;
  let u: URL;
  try { u = new URL(rawUrl); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  // YouTube (watch, youtu.be, shorts, embed)
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
    let id = "";
    if (host === "youtu.be") {
      id = u.pathname.slice(1).split("/")[0] ?? "";
    } else if (u.pathname === "/watch") {
      id = u.searchParams.get("v") ?? "";
    } else {
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
      if (m) id = m[1] ?? "";
    }
    if (/^[A-Za-z0-9_-]{11}$/.test(id)) {
      return { kind: "iframe", src: `https://www.youtube-nocookie.com/embed/${id}`, provider: "YouTube" };
    }
  }
  // Vimeo
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = u.pathname.match(/\/(?:video\/)?(\d{6,12})(?:\/|$)/);
    if (m && m[1]) {
      return { kind: "iframe", src: `https://player.vimeo.com/video/${m[1]}?dnt=1`, provider: "Vimeo" };
    }
  }
  // X / Twitter
  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") {
    const m = u.pathname.match(/\/status(?:es)?\/(\d{10,25})/);
    if (m && m[1]) {
      return {
        kind: "social",
        provider: "X",
        src: `https://platform.twitter.com/embed/Tweet.html?id=${m[1]}&dnt=true&theme=${dark ? "dark" : "light"}`,
        originalUrl: u.toString(),
      };
    }
  }
  // Threads
  if (host === "threads.net" || host === "threads.com") {
    const m = u.pathname.match(/^\/(@[A-Za-z0-9._]+)\/post\/([A-Za-z0-9_-]+)/);
    if (m && m[1] && m[2]) {
      return {
        kind: "social",
        provider: "Threads",
        src: `https://www.threads.net/${m[1]}/post/${m[2]}/embed`,
        originalUrl: u.toString(),
      };
    }
  }
  // Direct HTML5 video URL
  if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(u.pathname)) {
    return { kind: "video", src: u.toString() };
  }
  return null;
}

export function VideoPlayer({ embed, title }: {
  embed: VideoEmbed; title: string;
}) {
  const [loadedSocial, setLoadedSocial] = useState(false);

  if (embed.kind === "social") {
    if (!loadedSocial) {
      return (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-[var(--text)]">Embedded {embed.provider} post</p>
            <p className="truncate text-[11px] text-[var(--dim)]">Click to load media from {embed.provider} (connects to {embed.provider})</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={() => setLoadedSocial(true)}
              className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--on-accent)] hover:opacity-90">
              Load {embed.provider} embed
            </button>
            <a href={embed.originalUrl} target="_blank" rel="noreferrer"
              aria-label={`Open on ${embed.provider}`}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-xs font-semibold text-[var(--dim)] hover:text-[var(--text)]">
              <ExternalLink size={12} aria-hidden /> Open
            </a>
          </div>
        </div>
      );
    }
    return (
      <div className="mt-2.5 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg)]">
        <iframe
          src={embed.src}
          title={title || `${embed.provider} post`}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="autoplay; encrypted-media; picture-in-picture"
          allowFullScreen
          className="h-[460px] w-full border-0"
        />
        <div className="flex items-center justify-between border-t border-[var(--border)] px-3 py-1.5 text-[11px] text-[var(--dim)]">
          <span>Embedded from {embed.provider}</span>
          <a href={embed.originalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline">
            Open on {embed.provider} <ExternalLink size={11} aria-hidden />
          </a>
        </div>
      </div>
    );
  }
  if (embed.kind === "iframe") {
    return (
      <div className="mt-2.5 overflow-hidden rounded-lg border border-[var(--border)] bg-black">
        <iframe
          src={embed.src}
          title={title || `${embed.provider} video`}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          className="aspect-video w-full border-0"
        />
      </div>
    );
  }
  return (
    <video
      src={embed.src}
      controls
      playsInline
      preload="metadata"
      className="mt-2.5 max-h-[480px] w-full rounded-lg border border-[var(--border)] bg-black"
    />
  );
}

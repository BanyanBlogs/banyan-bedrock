import type { MouseEvent } from "react";
import type { View } from "./shared";

export function branchPath(slug: string): string {
  return `/b/${encodeURIComponent(slug.toLowerCase())}`;
}

export function threadPath(id: number, branchSlug?: string | null): string {
  const cleanSlug = branchSlug?.trim().toLowerCase();
  return cleanSlug ? `/b/${encodeURIComponent(cleanSlug)}/thread/${id}` : `/thread/${id}`;
}

export function profilePath(handle: string): string {
  return `/u/${encodeURIComponent(handle.toLowerCase())}`;
}

export function tagPath(tag: string): string {
  return `/tag/${encodeURIComponent(tag.replace(/^#+/, "").toLowerCase())}`;
}

export function viewToPath(view: View): string {
  switch (view.kind) {
    case "feed":
      return "/";
    case "branches":
      return "/boards";
    case "branch":
      return branchPath(view.slug);
    case "thread":
      return threadPath(view.id, view.branchSlug);
    case "profile":
      return profilePath(view.handle);
    case "search":
      return "/search";
    case "hashtag":
      return tagPath(view.tag);
    case "saved":
      return "/saved";
    case "drafts":
      return "/drafts";
    case "history":
      return "/history";
    case "inbox": {
      const params = new URLSearchParams();
      if (view.tab) params.set("tab", view.tab);
      if (view.chatHandle) params.set("with", view.chatHandle);
      const qs = params.toString();
      return qs ? `/inbox?${qs}` : "/inbox";
    }
    case "mod":
      return "/mod";
    case "settings":
      return "/settings";
    case "about":
      return "/about";
  }
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function pathToView(pathname: string, search = ""): View {
  const clean = (pathname || "/").replace(/\/+$/, "") || "/";

  if (clean === "/") return { kind: "feed" };
  if (clean === "/boards" || clean === "/communities") return { kind: "branches" };
  if (clean === "/search") return { kind: "search" };
  if (clean === "/saved") return { kind: "saved" };
  if (clean === "/drafts") return { kind: "drafts" };
  if (clean === "/history") return { kind: "history" };
  if (clean === "/mod" || clean === "/moderation") return { kind: "mod" };
  if (clean === "/settings") return { kind: "settings" };
  if (clean === "/about" || clean === "/privacy" || clean === "/terms") return { kind: "about" };

  if (clean === "/inbox") {
    const params = new URLSearchParams(search);
    const tabParam = params.get("tab");
    const chatHandle = params.get("with") || undefined;
    const tab = tabParam === "chat" || chatHandle ? "chat" : tabParam === "replies" ? "replies" : undefined;
    return { kind: "inbox", tab, chatHandle };
  }

  // /b/:slug/thread/:id
  const boardThreadMatch = clean.match(/^\/b\/([^/]+)\/thread\/(\d+)$/i);
  if (boardThreadMatch?.[1] && boardThreadMatch[2]) {
    const id = Number(boardThreadMatch[2]);
    if (Number.isInteger(id) && id > 0) {
      return { kind: "thread", id, branchSlug: safeDecode(boardThreadMatch[1]).toLowerCase() };
    }
  }

  // /thread/:id or /p/:id
  const threadMatch = clean.match(/^\/(?:thread|p)\/(\d+)$/i);
  if (threadMatch?.[1]) {
    const id = Number(threadMatch[1]);
    if (Number.isInteger(id) && id > 0) {
      return { kind: "thread", id };
    }
  }

  // /b/:slug
  const branchMatch = clean.match(/^\/b\/([^/]+)$/i);
  if (branchMatch?.[1]) {
    return { kind: "branch", slug: safeDecode(branchMatch[1]).toLowerCase() };
  }

  // /u/:handle, /@:handle, /profile/:handle
  const profileMatch = clean.match(/^\/(?:u\/|profile\/|@)([^/]+)$/i);
  if (profileMatch?.[1]) {
    return { kind: "profile", handle: safeDecode(profileMatch[1]).replace(/^@/, "").toLowerCase() };
  }

  // /tag/:tag or /hashtag/:tag
  const tagMatch = clean.match(/^\/(?:tag|hashtag)\/([^/]+)$/i);
  if (tagMatch?.[1]) {
    return { kind: "hashtag", tag: safeDecode(tagMatch[1]).replace(/^#+/, "").toLowerCase() };
  }

  return { kind: "feed" };
}

export function viewTitle(view: View): string {
  switch (view.kind) {
    case "feed":
      return "Banyan — the home of knowledge";
    case "branches":
      return "Boards — Banyan";
    case "branch":
      return `b/${view.slug} — Banyan`;
    case "thread":
      return view.branchSlug ? `Post in b/${view.branchSlug} — Banyan` : "Post — Banyan";
    case "profile":
      return `@${view.handle} — Banyan`;
    case "search":
      return "Search — Banyan";
    case "hashtag":
      return `#${view.tag} — Banyan`;
    case "saved":
      return "Saved — Banyan";
    case "drafts":
      return "Drafts — Banyan";
    case "history":
      return "History — Banyan";
    case "inbox":
      return "Inbox — Banyan";
    case "mod":
      return "Moderation — Banyan";
    case "settings":
      return "Settings — Banyan";
    case "about":
      return "About — Banyan";
  }
}

export function absoluteUrl(path: string): string {
  if (typeof window === "undefined") return path;
  return `${window.location.origin}${path.startsWith("/") ? path : `/${path}`}`;
}

export function isPlainLeftClick(e: MouseEvent): boolean {
  return !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

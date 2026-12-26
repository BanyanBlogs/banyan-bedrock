export type RssFeedSource = {
  id: string;
  label: string;
  url: string;
  branchSlug: string;
  createdAt: string;
};

export type RssItem = {
  id: string;
  title: string;
  link: string;
  summary: string;
  author: string;
  imageUrl?: string | null;
  publishedAt: string;
  feedId: string;
  feedLabel: string;
  branchSlug: string;
};

export type RssItemsResponse = {
  items: RssItem[];
  errors: { feedId: string; label: string; error: string }[];
  feedCount: number;
};

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const rssApi = {
  listFeeds(branchSlug?: string) {
    const qs = branchSlug ? `?branch=${encodeURIComponent(branchSlug)}` : "";
    return jsonFetch<{ feeds: RssFeedSource[] }>(`/api/rss/feeds${qs}`);
  },
  addFeed(input: { url: string; branchSlug: string; label?: string }) {
    return jsonFetch<{ feed: RssFeedSource; duplicate?: boolean; previewCount?: number }>(
      "/api/rss/feeds",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  deleteFeed(id: string) {
    return jsonFetch<{ ok: boolean }>(`/api/rss/feeds?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  getItems(branchSlug?: string, { limit = 30, refresh = false } = {}) {
    const params = new URLSearchParams();
    if (branchSlug) params.set("branch", branchSlug);
    params.set("limit", String(limit));
    if (refresh) params.set("refresh", "1");
    return jsonFetch<RssItemsResponse>(`/api/rss/items?${params.toString()}`);
  },
  syncBoards(
    boards: {
      slug: string;
      name: string;
      description: string;
      threads: {
        id: number;
        title: string;
        body: string;
        authorHandle: string;
        linkUrl: string | null;
        createdAt: string;
      }[];
    }[],
  ) {
    return fetch("/api/rss/sync", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ boards }),
    }).catch(() => undefined);
  },
};

import type { IncomingMessage, ServerResponse } from "node:http";
import type { ExportedBoard, RssFeedRecord, SessionUser } from "./store/types.js";

export const MAX_FEED_BYTES: number;
export const DEFAULT_FEEDS: RssFeedRecord[];

export function isPrivateIp(rawIp: string): boolean;
export function isSafeRemoteUrl(rawUrl: string): boolean;
export function assertSafeRemoteUrl(
  rawUrl: string,
  options?: { lookupFn?: (host: string, opts: { all: true; verbatim: true }) => Promise<{ address: string; family: number }[]> },
): Promise<URL>;

export function parseFeedXml(
  xml: string,
  fallbackUrl?: string,
): {
  feedTitle: string;
  feedLink: string;
  items: {
    id: string;
    title: string;
    link: string;
    summary: string;
    author: string;
    imageUrl: string | null;
    publishedAt: string;
  }[];
};

export function fetchFeed(
  url: string,
  options?: {
    force?: boolean;
    fetchFn?: typeof fetch;
    lookupFn?: (host: string, opts: { all: true; verbatim: true }) => Promise<{ address: string; family: number }[]>;
    maxBytes?: number;
  },
): Promise<ReturnType<typeof parseFeedXml>>;

export function createRssHandler(options?: {
  getSessionUser?: ((req: IncomingMessage) => Promise<SessionUser | null>) | null;
  feedStore?: {
    list(): Promise<RssFeedRecord[]>;
    add(feed: RssFeedRecord): Promise<RssFeedRecord>;
    remove(id: string): Promise<boolean>;
  };
  getExportedBoards?: ((slug?: string) => Promise<Map<string, ExportedBoard>>) | null;
  allowedOrigins?: string[];
  trustProxy?: boolean;
  fetchFn?: typeof fetch;
  lookupFn?: (host: string, opts: { all: true; verbatim: true }) => Promise<{ address: string; family: number }[]>;
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<boolean>;

import type { IncomingMessage, ServerResponse } from "node:http";

export type RateLimitRule = {
  max: number;
  windowMs: number;
};

type Bucket = {
  count: number;
  resetAt: number;
};

export function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      const first = xff.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = req.headers["x-real-ip"];
    if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

export class IpRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private ops = 0;

  check(
    req: IncomingMessage,
    res: ServerResponse,
    bucketName: string,
    rule: RateLimitRule,
    trustProxy: boolean,
  ): boolean {
    if (process.env.DISABLE_RATE_LIMIT === "1") return true;

    const now = Date.now();
    this.ops++;
    if (this.ops % 500 === 0 && this.buckets.size > 1000) {
      for (const [k, b] of this.buckets) {
        if (b.resetAt <= now) this.buckets.delete(k);
      }
    }

    const ip = getClientIp(req, trustProxy);
    const key = `${bucketName}:${ip}`;
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + rule.windowMs };
      this.buckets.set(key, bucket);
    }

    bucket.count++;
    const remaining = Math.max(0, rule.max - bucket.count);
    res.setHeader("X-RateLimit-Limit", String(rule.max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > rule.max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.statusCode = 429;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(
        JSON.stringify({
          error: `Too many requests. Please wait ${retryAfterSec}s and try again.`,
          retryAfter: retryAfterSec,
        }),
      );
      return false;
    }

    return true;
  }
}

export const RPC_RATE_LIMITS: Record<string, RateLimitRule> = {
  auth: { max: 25, windowMs: 5 * 60_000 },
  write: { max: 60, windowMs: 5 * 60_000 },
  interact: { max: 180, windowMs: 5 * 60_000 },
  read: { max: 240, windowMs: 60_000 },
};

export const PUBLIC_API_RATE_LIMIT: RateLimitRule = {
  max: 120,
  windowMs: 60_000,
};

const AUTH_ACTIONS = new Set(["signIn", "saveProfile", "signInWithGoogle", "deleteAccount"]);
const WRITE_ACTIONS = new Set([
  "createBranch",
  "updateBranch",
  "createThread",
  "editThread",
  "openOrCreateRssThread",
  "deleteThread",
  "createComment",
  "editComment",
  "deleteComment",
  "report",
  "appeal",
  "moderate",
  "resolveReport",
  "setMod",
  "setThreadModFlags",
  "banUser",
  "unbanUser",
  "sendMessage",
]);
const INTERACT_ACTIONS = new Set([
  "vote",
  "toggleSave",
  "toggleJoin",
  "toggleFollow",
  "toggleBlock",
  "createSaveFolder",
  "deleteSaveFolder",
  "moveSaveToFolder",
  "markRead",
]);

export function classifyRpcAction(action: string): "auth" | "write" | "interact" | "read" {
  if (AUTH_ACTIONS.has(action)) return "auth";
  if (WRITE_ACTIONS.has(action)) return "write";
  if (INTERACT_ACTIONS.has(action)) return "interact";
  return "read";
}

import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  clearSessionCookie,
  getSessionTokenFromReq,
  hashSessionToken,
  setSessionCookie,
} from "./auth.js";
import { createActivityPubController, type ActivityPubOptions } from "./activitypub/index.js";
import { handleOpenWebRoutes } from "./open-web.js";
import { classifyRpcAction, IpRateLimiter, RPC_RATE_LIMITS } from "./rate-limit.js";
import { renderPageHtml } from "./ssr.js";
import { HttpError, type BanyanStore, type SessionContext } from "./store/types.js";
import type { BanyanActionName } from "../src/api/types.js";
import { createRssHandler } from "./rss-lib.mjs";

const MAX_RPC_BODY_BYTES = 8 * 1024 * 1024; // allows cropped base64 avatar/banner/post images

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff2": "font/woff2",
};

function readJsonBody(req: IncomingMessage, maxBytes = MAX_RPC_BODY_BYTES): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        reject(new HttpError(413, "Request payload too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new HttpError(400, "Expected JSON object body."));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new HttpError(400, "Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

const STATIC_ASSET_EXTS = new Set([
  ".js", ".mjs", ".css", ".map", ".json", ".svg", ".png", ".jpg", ".jpeg",
  ".webp", ".gif", ".ico", ".txt", ".xml", ".woff", ".woff2", ".ttf", ".eot", ".pdf",
]);

function serveStaticAsset(distDir: string, reqPath: string, res: ServerResponse): boolean {
  let cleanPath: string;
  try {
    cleanPath = decodeURIComponent(reqPath.split("?")[0] || "/");
  } catch {
    res.statusCode = 400;
    res.end("Bad Request");
    return true;
  }
  if (cleanPath === "/") return false;
  const relative = cleanPath.replace(/^\/+/, "");
  const distRoot = path.resolve(distDir);
  const resolved = path.resolve(distRoot, relative);
  if (resolved !== distRoot && !resolved.startsWith(`${distRoot}${path.sep}`)) {
    res.statusCode = 403;
    res.end("Forbidden");
    return true;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }

  const ext = path.extname(resolved).toLowerCase();
  if (ext === ".html") return false;
  res.statusCode = 200;
  res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
  if (cleanPath.startsWith("/assets/")) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    res.setHeader("Cache-Control", "public, max-age=3600");
  }
  fs.createReadStream(resolved).pipe(res);
  return true;
}

export type BanyanAppOptions = {
  store: BanyanStore;
  distDir?: string | null;
  allowedOrigins?: string[];
  trustProxy?: boolean;
  activityPub?: Omit<ActivityPubOptions, "store" | "trustProxy">;
};

export function createBanyanApp(options: BanyanAppOptions) {
  const { store, distDir = null, allowedOrigins, trustProxy, activityPub } = options;
  const rateLimiter = new IpRateLimiter();

  const ap = createActivityPubController({
    store,
    trustProxy,
    ...activityPub,
  });

  const rssHandler = createRssHandler({
    feedStore: store.rssFeeds,
    getExportedBoards: (slug?: string) => store.getExportedBoards(slug),
    getSessionUser: async (req: IncomingMessage) => {
      const token = getSessionTokenFromReq(req);
      if (!token) return null;
      return store.resolveSession(token);
    },
    allowedOrigins,
    trustProxy,
  });

  const actionSet = new Set<string>(Object.keys(store.actions));
  let cachedIndexHtml: string | null = null;

  function getIndexHtml(): string | null {
    if (!distDir) return null;
    if (cachedIndexHtml !== null) return cachedIndexHtml;
    const indexPath = path.join(distDir, "index.html");
    if (!fs.existsSync(indexPath)) return null;
    cachedIndexHtml = fs.readFileSync(indexPath, "utf8");
    return cachedIndexHtml;
  }

  return async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    next?: () => void,
  ): Promise<boolean> {
    const rawUrl = req.url || "/";
    const forwardedHost =
      trustProxy && req.headers["x-forwarded-host"]
        ? String(req.headers["x-forwarded-host"]).split(",")[0]?.trim()
        : "";
    const host = forwardedHost || req.headers.host || "localhost:8080";
    const proto =
      trustProxy && req.headers["x-forwarded-proto"]
        ? String(req.headers["x-forwarded-proto"]).split(",")[0]?.trim() || "http"
        : "http";
    const origin = (process.env.CANONICAL_ORIGIN || "").replace(/\/+$/, "") || `${proto}://${host}`;
    const url = new URL(rawUrl, origin);
    const pathname = url.pathname;

    // Security headers on all responses
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

    // Health check endpoint (used by Cloud Run & tests)
    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, { ok: true, driver: store.driverName });
      return true;
    }

    // Open-web endpoints: /sitemap.xml, *.rss (global/board/thread), *.json (public read-only API), /lite (zero-JS HTML)
    if (
      await handleOpenWebRoutes({
        req,
        res,
        pathname,
        url,
        origin,
        store,
        rateLimiter,
        trustProxy: Boolean(trustProxy),
      })
    ) {
      return true;
    }

    // ActivityPub Level 1 (WebFinger, NodeInfo, Board Group Actors, Outbox, Notes, Follow/Undo Inbox)
    if (
      pathname === "/.well-known/webfinger" ||
      pathname === "/.well-known/nodeinfo" ||
      pathname === "/api/ap/nodeinfo/2.0" ||
      pathname.startsWith("/ap/")
    ) {
      if (await ap.handleRequest(req, res)) {
        return true;
      }
    }

    // Transparent Firebase Auth reverse proxy when FIREBASE_AUTH_HOST is configured
    if (
      process.env.FIREBASE_AUTH_HOST &&
      (pathname.startsWith("/__/auth/") || pathname.startsWith("/__/firebase/")) &&
      (req.method === "GET" || req.method === "HEAD" || req.method === "POST")
    ) {
      try {
        const upstreamHost = process.env.FIREBASE_AUTH_HOST
          .replace(/^https?:\/\//i, "")
          .replace(/\/.*$/, "");
        const targetUrl = `https://${upstreamHost}${pathname}${url.search}`;
        const forwardHeaders: Record<string, string> = {};
        for (const name of ["accept", "accept-language", "content-type", "cookie", "user-agent"] as const) {
          const val = req.headers[name];
          if (typeof val === "string") forwardHeaders[name] = val;
        }
        let bodyBuf: Buffer | undefined;
        if (req.method === "POST") {
          const chunks: Buffer[] = [];
          let total = 0;
          await new Promise<void>((resolve, reject) => {
            req.on("data", (c: Buffer) => {
              total += c.byteLength;
              if (total > 256 * 1024) {
                reject(new HttpError(413, "Auth payload too large."));
                req.destroy();
                return;
              }
              chunks.push(c);
            });
            req.on("end", () => resolve());
            req.on("error", reject);
          });
          bodyBuf = Buffer.concat(chunks);
        }
        const upstream = await fetch(targetUrl, {
          method: req.method,
          headers: forwardHeaders,
          body: bodyBuf ? new Uint8Array(bodyBuf) : undefined,
          redirect: "manual",
        });
        res.statusCode = upstream.status;
        for (const h of ["content-type", "cache-control", "location", "content-security-policy", "x-frame-options", "vary"]) {
          const val = upstream.headers.get(h);
          if (val) res.setHeader(h, val);
        }
        const setCookies = typeof upstream.headers.getSetCookie === "function" ? upstream.headers.getSetCookie() : [];
        if (setCookies.length > 0) {
          res.setHeader("Set-Cookie", setCookies);
        }
        const payload = req.method === "HEAD" ? Buffer.alloc(0) : Buffer.from(await upstream.arrayBuffer());
        res.end(payload);
        return true;
      } catch {
        sendJson(res, 502, { error: "Could not reach Firebase Authentication service." });
        return true;
      }
    }

    // RPC action endpoints: POST /api/rpc/:action
    if (pathname.startsWith("/api/rpc/")) {
      if (req.method === "OPTIONS") {
        res.statusCode = 204;
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.end();
        return true;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Use POST for RPC actions." });
        return true;
      }
      const actionName = pathname.slice("/api/rpc/".length);
      if (!actionSet.has(actionName)) {
        sendJson(res, 404, { error: `Unknown action: ${actionName}` });
        return true;
      }

      const tier = classifyRpcAction(actionName);
      if (!rateLimiter.check(req, res, `rpc-${tier}`, RPC_RATE_LIMITS[tier]!, Boolean(trustProxy))) {
        return true;
      }

      try {
        const body = await readJsonBody(req);
        const rawToken = getSessionTokenFromReq(req);
        const sessionUser = rawToken ? await store.resolveSession(rawToken) : null;
        let pendingNewToken: string | null = null;
        let shouldClearCookie = false;

        const ctx: SessionContext = {
          profileId: sessionUser?.id ?? null,
          sessionTokenHash: rawToken ? hashSessionToken(rawToken) : null,
          setSessionToken(newRawToken: string) {
            pendingNewToken = newRawToken;
            shouldClearCookie = false;
          },
          clearSessionToken() {
            pendingNewToken = null;
            shouldClearCookie = true;
          },
        };

        const actionFn = store.actions[actionName as BanyanActionName] as (
          args: Record<string, unknown>,
          ctx: SessionContext,
        ) => Promise<unknown>;
        const result = await actionFn(body, ctx);

        if (pendingNewToken) {
          setSessionCookie(res, req, pendingNewToken);
        } else if (shouldClearCookie) {
          clearSessionCookie(res, req);
        }

        // Fire-and-forget ActivityPub delivery to remote board followers on new public board posts
        if (
          actionName === "createThread" &&
          sessionUser &&
          result &&
          typeof result === "object" &&
          "id" in result &&
          typeof (result as { id?: unknown }).id === "number" &&
          typeof body.branchSlug === "string" &&
          body.branchSlug.trim() &&
          body.branchSlug !== "@me" &&
          !body.nsfw
        ) {
          void ap
            .deliverThread(req, {
              id: (result as { id: number }).id,
              branchSlug: body.branchSlug.trim().toLowerCase(),
              title: typeof body.title === "string" ? body.title : "",
              body: typeof body.body === "string" ? body.body : "",
              authorHandle: sessionUser.handle,
              linkUrl: typeof body.linkUrl === "string" && body.linkUrl.trim() ? body.linkUrl.trim() : null,
              nsfw: Boolean(body.nsfw),
              createdAt: new Date().toISOString(),
            })
            .catch(() => undefined);
        }

        sendJson(res, 200, result);
        return true;
      } catch (err) {
        if (err instanceof HttpError) {
          sendJson(res, err.status, { error: err.message });
          return true;
        }
        const msg = err instanceof Error ? err.message : "Unexpected server error.";
        sendJson(res, 400, { error: msg });
        return true;
      }
    }

    // RSS endpoints (/api/rss/*)
    if (pathname.startsWith("/api/rss")) {
      return Boolean(await rssHandler(req, res));
    }

    // Production static assets + Server-Side Rendered page routes
    if (distDir && (req.method === "GET" || req.method === "HEAD")) {
      if (serveStaticAsset(distDir, pathname, res)) {
        return true;
      }
      // Missing static asset with a known static file extension -> 404 (don't serve HTML for missing .js/.png,
      // while allowing dots in usernames/tags like /u/maya.lin or /tag/node.js to reach SSR)
      const isAppRoutePrefix = /^\/(b|u|@|profile|tag|hashtag|thread|p)\//i.test(pathname);
      const reqExt = path.extname(pathname).toLowerCase();
      if (!isAppRoutePrefix && reqExt && STATIC_ASSET_EXTS.has(reqExt)) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Not found");
        return true;
      }
      const templateHtml = getIndexHtml();
      if (templateHtml) {
        const rawToken = getSessionTokenFromReq(req);
        const sessionUser = rawToken ? await store.resolveSession(rawToken) : null;
        const rendered = await renderPageHtml({
          templateHtml,
          pathname,
          origin,
          store,
          sessionProfileId: sessionUser?.id ?? null,
        });
        res.statusCode = rendered.status;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Vary", "Cookie");
        if (!sessionUser && rendered.status === 200) {
          res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=60");
        } else {
          res.setHeader("Cache-Control", "private, no-store");
        }
        if (rendered.noindex) {
          res.setHeader("X-Robots-Tag", rendered.noindexHeader || "noindex, nofollow");
        }
        res.end(req.method === "HEAD" ? undefined : rendered.html);
        return true;
      }
    }

    if (typeof next === "function") {
      next();
      return false;
    }

    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Not found." }));
    return true;
  };
}

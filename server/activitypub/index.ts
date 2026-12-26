import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { assertSafeRemoteUrl } from "../rss-lib.mjs";
import type { ActivityPubActorKey, BanyanStore, ExportedBoard } from "../store/types.js";

export const AP_CONTENT_TYPE = "application/activity+json; charset=utf-8";
export const JRD_CONTENT_TYPE = "application/jrd+json; charset=utf-8";
const MAX_INBOX_BYTES = 256 * 1024;
const DELIVERY_TIMEOUT_MS = 8_000;
const SIGNATURE_MAX_SKEW_MS = 15 * 60 * 1000;

type LookupFn = (
  host: string,
  opts: { all: true; verbatim: true },
) => Promise<{ address: string; family: number }[]>;

export type ActivityPubOptions = {
  store: BanyanStore;
  trustProxy?: boolean;
  /** Optional explicit public origin (e.g. https://banyanboards.com). Falls back to env PUBLIC_ORIGIN / request host. */
  publicOrigin?: string;
  fetchFn?: typeof fetch;
  lookupFn?: LookupFn;
  /** Defaults to true; tests may disable only when testing unsigned rejection separately. */
  requireHttpSignature?: boolean;
};

export type PublishThreadInput = {
  id: number;
  branchSlug: string;
  title: string;
  body: string;
  authorHandle: string;
  linkUrl: string | null;
  nsfw?: boolean;
  createdAt: string;
};

export type ActivityPubController = {
  handleRequest: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  deliverThread: (req: IncomingMessage, thread: PublishThreadInput) => Promise<{ delivered: number; failed: number }>;
  resolveOrigin: (req: IncomingMessage) => string;
};

function escHtml(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const HASHTAG_RE = /(?:^|[\s([{"'“])#(?=[A-Za-z0-9_]*[A-Za-z_])([A-Za-z0-9_]{2,30})/g;
function extractHashtags(...texts: string[]): string[] {
  const tags = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(HASHTAG_RE)) {
      if (m[1]) tags.add(m[1].toLowerCase());
      if (tags.size >= 10) return [...tags];
    }
  }
  return [...tags];
}

function sendApJson(res: ServerResponse, status: number, body: unknown, contentType = AP_CONTENT_TYPE): void {
  res.statusCode = status;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "public, max-age=60");
  res.end(JSON.stringify(body));
}

function prefersHtml(req: IncomingMessage): boolean {
  const accept = String(req.headers.accept || "").toLowerCase();
  if (!accept) return false;
  if (accept.includes("application/activity+json") || accept.includes("application/ld+json")) return false;
  return accept.includes("text/html");
}

function readRawBody(req: IncomingMessage, maxBytes = MAX_INBOX_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.byteLength;
      if (total > maxBytes) {
        reject(new Error("Payload too large."));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function sha256DigestHeader(body: string): string {
  return `SHA-256=${crypto.createHash("sha256").update(body, "utf8").digest("base64")}`;
}

export function signHttpRequest(args: {
  method: string;
  url: URL;
  body?: string;
  keyId: string;
  privateKeyPem: string;
  date?: string;
}): Record<string, string> {
  const method = args.method.toLowerCase();
  const requestTarget = `${method} ${args.url.pathname}${args.url.search}`;
  const host = args.url.host;
  const date = args.date ?? new Date().toUTCString();
  const hasBody = typeof args.body === "string";
  const digest = hasBody ? sha256DigestHeader(args.body!) : undefined;

  const headerNames = hasBody ? ["(request-target)", "host", "date", "digest"] : ["(request-target)", "host", "date"];
  const lines = [
    `(request-target): ${requestTarget}`,
    `host: ${host}`,
    `date: ${date}`,
    ...(digest ? [`digest: ${digest}`] : []),
  ];
  const signingString = lines.join("\n");
  const sig = crypto.sign("sha256", Buffer.from(signingString, "utf8"), args.privateKeyPem).toString("base64");

  return {
    Host: host,
    Date: date,
    ...(digest ? { Digest: digest } : {}),
    Signature: `keyId="${args.keyId}",algorithm="rsa-sha256",headers="${headerNames.join(" ")}",signature="${sig}"`,
  };
}

function parseSignatureHeader(raw: string): { keyId: string; headers: string[]; signature: string } | null {
  const params: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)="((?:\\.|[^"\\])*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m[1] && m[2] !== undefined) {
      params[m[1]] = m[2].replace(/\\"/g, '"');
    }
  }
  if (!params.keyId || !params.signature) return null;
  const headers = (params.headers || "date")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return { keyId: params.keyId, headers, signature: params.signature };
}

async function getOrCreateActorKey(store: BanyanStore, actorKey: string): Promise<ActivityPubActorKey> {
  const existing = await store.activityPub.getActorKey(actorKey);
  if (existing) return existing;
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const created: ActivityPubActorKey = {
    actorKey,
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
    createdAt: new Date().toISOString(),
  };
  return store.activityPub.saveActorKey(created);
}

export function buildBoardActor(origin: string, board: ExportedBoard, publicKeyPem: string) {
  const slug = board.slug.toLowerCase();
  const actorId = `${origin}/ap/boards/${encodeURIComponent(slug)}`;
  const boardUrl = `${origin}/b/${encodeURIComponent(slug)}`;
  return {
    "@context": [
      "https://www.w3.org/ns/activitystreams",
      "https://w3id.org/security/v1",
      {
        discoverable: "toot:discoverable",
        indexable: "toot:indexable",
        toot: "http://joinmastodon.org/ns#",
      },
    ],
    id: actorId,
    type: "Group",
    preferredUsername: slug,
    name: board.name,
    summary: board.description
      ? `<p>${escHtml(board.description)}</p><p>Community board on Banyan Boards — the home of knowledge.</p>`
      : `<p>b/${escHtml(slug)} on Banyan Boards — the home of knowledge.</p>`,
    url: boardUrl,
    inbox: `${actorId}/inbox`,
    outbox: `${actorId}/outbox`,
    followers: `${actorId}/followers`,
    manuallyApprovesFollowers: false,
    discoverable: true,
    indexable: true,
    icon: {
      type: "Image",
      mediaType: "image/png",
      url: `${origin}/logo-dark.png`,
    },
    publicKey: {
      id: `${actorId}#main-key`,
      owner: actorId,
      publicKeyPem,
    },
  };
}

export function buildThreadNote(origin: string, thread: PublishThreadInput) {
  const slug = thread.branchSlug.toLowerCase();
  const actorId = `${origin}/ap/boards/${encodeURIComponent(slug)}`;
  const noteId = `${origin}/ap/threads/${thread.id}`;
  const canonicalUrl = `${origin}/b/${encodeURIComponent(slug)}/thread/${thread.id}`;
  const tags = extractHashtags(thread.title, thread.body);
  const bodyPreview = thread.body.trim().slice(0, 1200);
  const paragraphs = [
    `<p><strong>${escHtml(thread.title)}</strong></p>`,
    bodyPreview ? `<p>${escHtml(bodyPreview).replace(/\n+/g, "<br />")}</p>` : "",
    thread.linkUrl ? `<p>Link: <a href="${escHtml(thread.linkUrl)}">${escHtml(thread.linkUrl)}</a></p>` : "",
    `<p>Posted by @${escHtml(thread.authorHandle)} in b/${escHtml(slug)} · <a href="${escHtml(canonicalUrl)}">Join discussion on Banyan Boards</a></p>`,
  ]
    .filter(Boolean)
    .join("");

  return {
    "@context": "https://www.w3.org/ns/activitystreams",
    id: noteId,
    type: "Note",
    attributedTo: actorId,
    published: thread.createdAt,
    url: canonicalUrl,
    to: ["https://www.w3.org/ns/activitystreams#Public"],
    cc: [`${actorId}/followers`],
    name: thread.title,
    content: paragraphs,
    tag: tags.map((tag) => ({
      type: "Hashtag",
      href: `${origin}/tag/${encodeURIComponent(tag)}`,
      name: `#${tag}`,
    })),
  };
}

export function createActivityPubController(options: ActivityPubOptions): ActivityPubController {
  const {
    store,
    trustProxy = false,
    publicOrigin,
    fetchFn = fetch,
    lookupFn,
    requireHttpSignature = true,
  } = options;

  function resolveOrigin(req: IncomingMessage): string {
    const configured = (
      publicOrigin ||
      process.env.ACTIVITYPUB_ORIGIN ||
      process.env.PUBLIC_ORIGIN ||
      process.env.CANONICAL_ORIGIN ||
      ""
    ).trim();
    if (configured) return configured.replace(/\/+$/, "");
    const forwardedHost =
      trustProxy && req.headers["x-forwarded-host"]
        ? String(req.headers["x-forwarded-host"]).split(",")[0]?.trim()
        : "";
    const host = forwardedHost || req.headers.host || "localhost:8080";
    const proto =
      trustProxy && req.headers["x-forwarded-proto"]
        ? String(req.headers["x-forwarded-proto"]).split(",")[0]?.trim() || "https"
        : process.env.K_SERVICE
          ? "https"
          : "http";
    return `${proto}://${host}`;
  }

  async function fetchRemoteActor(actorUrl: string): Promise<Record<string, unknown> | null> {
    const safeUrl = await assertSafeRemoteUrl(actorUrl, lookupFn ? { lookupFn } : undefined);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);
    try {
      const res = await fetchFn(safeUrl.toString(), {
        method: "GET",
        headers: {
          Accept: 'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
          "User-Agent": "BanyanBoards/0.2 (+https://banyan-boards.cloud.run)",
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const parsed = (await res.json()) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function verifyIncomingRequest(
    req: IncomingMessage,
    pathWithQuery: string,
    rawBody: string,
  ): Promise<{ ok: true; actor: Record<string, unknown> | null } | { ok: false; status: number; error: string }> {
    const sigHeader = req.headers.signature;
    if (typeof sigHeader !== "string" || !sigHeader.trim()) {
      if (!requireHttpSignature) return { ok: true, actor: null };
      return { ok: false, status: 401, error: "Missing HTTP Signature header." };
    }
    const parsed = parseSignatureHeader(sigHeader);
    if (!parsed) {
      return { ok: false, status: 401, error: "Malformed HTTP Signature header." };
    }
    const dateHeader = req.headers.date;
    if (typeof dateHeader === "string") {
      const ts = Date.parse(dateHeader);
      if (Number.isNaN(ts) || Math.abs(Date.now() - ts) > SIGNATURE_MAX_SKEW_MS) {
        return { ok: false, status: 401, error: "Request Date header is outside allowed clock skew." };
      }
    }
    const digestHeader = req.headers.digest;
    if (typeof digestHeader === "string") {
      const expected = sha256DigestHeader(rawBody);
      if (digestHeader.trim() !== expected) {
        return { ok: false, status: 401, error: "Request Digest mismatch." };
      }
    }

    const keyOwnerUrl = parsed.keyId.split("#")[0] || parsed.keyId;
    let actor: Record<string, unknown> | null = null;
    try {
      actor = await fetchRemoteActor(keyOwnerUrl);
    } catch {
      return { ok: false, status: 401, error: "Could not safely fetch remote actor key." };
    }
    const pubKeyObj = actor?.publicKey as { publicKeyPem?: unknown } | undefined;
    const publicKeyPem = typeof pubKeyObj?.publicKeyPem === "string" ? pubKeyObj.publicKeyPem : "";
    if (!publicKeyPem) {
      return { ok: false, status: 401, error: "Remote actor did not publish a publicKeyPem." };
    }

    const buildSigningString = (hostOverride?: string): string | null => {
      const lines: string[] = [];
      for (const h of parsed.headers) {
        if (h === "(request-target)") {
          lines.push(`(request-target): ${(req.method || "POST").toLowerCase()} ${pathWithQuery}`);
        } else if (h === "host" && hostOverride) {
          lines.push(`host: ${hostOverride}`);
        } else {
          const val = req.headers[h];
          if (typeof val !== "string") return null;
          lines.push(`${h}: ${val}`);
        }
      }
      return lines.join("\n");
    };

    const primarySigningString = buildSigningString();
    if (primarySigningString === null) {
      const missing = parsed.headers.find((h) => h !== "(request-target)" && typeof req.headers[h] !== "string");
      return { ok: false, status: 401, error: `Signed header missing: ${missing}` };
    }
    let valid = crypto.verify(
      "sha256",
      Buffer.from(primarySigningString, "utf8"),
      publicKeyPem,
      Buffer.from(parsed.signature, "base64"),
    );
    if (!valid && parsed.headers.includes("host")) {
      const canonicalHost = new URL(resolveOrigin(req)).host;
      if (canonicalHost && canonicalHost !== req.headers.host) {
        const proxySigningString = buildSigningString(canonicalHost);
        if (proxySigningString) {
          valid = crypto.verify(
            "sha256",
            Buffer.from(proxySigningString, "utf8"),
            publicKeyPem,
            Buffer.from(parsed.signature, "base64"),
          );
        }
      }
    }
    if (!valid) {
      return { ok: false, status: 401, error: "Invalid HTTP Signature." };
    }
    return { ok: true, actor };
  }

  async function deliverSignedActivity(args: {
    inboxUrl: string;
    keyId: string;
    privateKeyPem: string;
    activity: Record<string, unknown>;
  }): Promise<boolean> {
    try {
      const safeUrl = await assertSafeRemoteUrl(args.inboxUrl, lookupFn ? { lookupFn } : undefined);
      const body = JSON.stringify(args.activity);
      const signedHeaders = signHttpRequest({
        method: "POST",
        url: safeUrl,
        body,
        keyId: args.keyId,
        privateKeyPem: args.privateKeyPem,
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);
      try {
        const res = await fetchFn(safeUrl.toString(), {
          method: "POST",
          headers: {
            "Content-Type": "application/activity+json",
            Accept: "application/activity+json",
            "User-Agent": "BanyanBoards/0.2 (+https://banyan-boards.cloud.run)",
            ...signedHeaders,
          },
          body,
          signal: controller.signal,
        });
        return res.ok;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return false;
    }
  }

  async function deliverThread(
    req: IncomingMessage,
    thread: PublishThreadInput,
  ): Promise<{ delivered: number; failed: number }> {
    if (process.env.ACTIVITYPUB_ENABLED === "0") return { delivered: 0, failed: 0 };
    if (!thread.branchSlug || thread.nsfw) return { delivered: 0, failed: 0 };
    const slug = thread.branchSlug.toLowerCase();
    const followers = await store.activityPub.listFollowers(slug);
    if (followers.length === 0) return { delivered: 0, failed: 0 };

    const origin = resolveOrigin(req);
    const actorId = `${origin}/ap/boards/${encodeURIComponent(slug)}`;
    const key = await getOrCreateActorKey(store, `board:${slug}`);
    const note = buildThreadNote(origin, thread);
    const createActivity = {
      "@context": "https://www.w3.org/ns/activitystreams",
      id: `${origin}/ap/threads/${thread.id}#create`,
      type: "Create",
      actor: actorId,
      published: thread.createdAt,
      to: note.to,
      cc: note.cc,
      object: note,
    };

    // Deduplicate remote server delivery via sharedInbox when available
    const inboxes = [...new Set(followers.map((f) => f.sharedInboxUrl || f.inboxUrl).filter(Boolean))];
    let delivered = 0;
    let failed = 0;
    await Promise.all(
      inboxes.map(async (inboxUrl) => {
        const ok = await deliverSignedActivity({
          inboxUrl,
          keyId: `${actorId}#main-key`,
          privateKeyPem: key.privateKeyPem,
          activity: createActivity,
        });
        if (ok) delivered++;
        else failed++;
      }),
    );
    return { delivered, failed };
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    if (process.env.ACTIVITYPUB_ENABLED === "0") return false;
    const origin = resolveOrigin(req);
    const originUrl = new URL(origin);
    const url = new URL(req.url || "/", origin);
    const pathname = url.pathname;

    // 1. WebFinger discovery: GET /.well-known/webfinger?resource=acct:<slug>@<host>
    if (req.method === "GET" && pathname === "/.well-known/webfinger") {
      const resource = (url.searchParams.get("resource") || "").trim();
      if (!resource) {
        sendApJson(res, 400, { error: "Missing resource query parameter." }, JRD_CONTENT_TYPE);
        return true;
      }
      let slug = "";
      if (resource.toLowerCase().startsWith("acct:")) {
        const acct = resource.slice(5);
        const atIdx = acct.lastIndexOf("@");
        if (atIdx <= 0) {
          sendApJson(res, 400, { error: "Invalid acct resource." }, JRD_CONTENT_TYPE);
          return true;
        }
        const userPart = acct.slice(0, atIdx).toLowerCase();
        const hostPart = acct.slice(atIdx + 1).toLowerCase();
        if (hostPart !== originUrl.host.toLowerCase() && hostPart !== originUrl.hostname.toLowerCase()) {
          sendApJson(res, 404, { error: "Account host does not match this server." }, JRD_CONTENT_TYPE);
          return true;
        }
        slug = userPart;
      } else {
        const m = resource.match(/\/(?:ap\/boards|b)\/([^/?#]+)/i);
        if (m?.[1]) slug = decodeURIComponent(m[1]).toLowerCase();
      }

      const boards = await store.getExportedBoards(slug);
      const board = boards.get(slug);
      if (!board) {
        sendApJson(res, 404, { error: "Board not found." }, JRD_CONTENT_TYPE);
        return true;
      }
      const actorId = `${origin}/ap/boards/${encodeURIComponent(board.slug)}`;
      const boardUrl = `${origin}/b/${encodeURIComponent(board.slug)}`;
      sendApJson(
        res,
        200,
        {
          subject: `acct:${board.slug}@${originUrl.host}`,
          aliases: [actorId, boardUrl],
          links: [
            { rel: "self", type: "application/activity+json", href: actorId },
            { rel: "http://webfinger.net/rel/profile-page", type: "text/html", href: boardUrl },
          ],
        },
        JRD_CONTENT_TYPE,
      );
      return true;
    }

    // 2. NodeInfo discovery
    if (req.method === "GET" && pathname === "/.well-known/nodeinfo") {
      sendApJson(
        res,
        200,
        {
          links: [
            {
              rel: "http://nodeinfo.diaspora.software/ns/schema/2.0",
              href: `${origin}/api/ap/nodeinfo/2.0`,
            },
          ],
        },
        "application/json; charset=utf-8",
      );
      return true;
    }

    if (req.method === "GET" && pathname === "/api/ap/nodeinfo/2.0") {
      const boot = await store.actions.bootstrap({}, { profileId: null, sessionTokenHash: null });
      sendApJson(
        res,
        200,
        {
          version: "2.0",
          software: { name: "banyan", version: "0.2.0" },
          protocols: ["activitypub"],
          services: { inbound: [], outbound: ["rss2.0"] },
          openRegistrations: true,
          usage: {
            users: { total: boot.totalProfiles },
            localPosts: boot.totalThreads,
          },
          metadata: {
            nodeName: "Banyan Boards",
            nodeDescription: "Banyan — the home of knowledge",
          },
        },
        "application/json; charset=utf-8",
      );
      return true;
    }

    // 3. Board Actor: GET /ap/boards/:slug
    const boardMatch = pathname.match(/^\/ap\/boards\/([^/]+)$/);
    if (req.method === "GET" && boardMatch?.[1]) {
      const slug = decodeURIComponent(boardMatch[1]).toLowerCase();
      const boards = await store.getExportedBoards(slug);
      const board = boards.get(slug);
      if (!board) {
        sendApJson(res, 404, { error: "Board not found." });
        return true;
      }
      if (prefersHtml(req)) {
        res.statusCode = 302;
        res.setHeader("Location", `${origin}/b/${encodeURIComponent(board.slug)}`);
        res.end();
        return true;
      }
      const key = await getOrCreateActorKey(store, `board:${board.slug}`);
      sendApJson(res, 200, buildBoardActor(origin, board, key.publicKeyPem));
      return true;
    }

    // 4. Board Followers collection: GET /ap/boards/:slug/followers
    const followersMatch = pathname.match(/^\/ap\/boards\/([^/]+)\/followers$/);
    if (req.method === "GET" && followersMatch?.[1]) {
      const slug = decodeURIComponent(followersMatch[1]).toLowerCase();
      const boards = await store.getExportedBoards(slug);
      const board = boards.get(slug);
      if (!board) {
        sendApJson(res, 404, { error: "Board not found." });
        return true;
      }
      const count = await store.activityPub.countFollowers(board.slug);
      sendApJson(res, 200, {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: `${origin}/ap/boards/${encodeURIComponent(board.slug)}/followers`,
        type: "OrderedCollection",
        totalItems: count,
      });
      return true;
    }

    // 5. Board Outbox: GET /ap/boards/:slug/outbox
    const outboxMatch = pathname.match(/^\/ap\/boards\/([^/]+)\/outbox$/);
    if (req.method === "GET" && outboxMatch?.[1]) {
      const slug = decodeURIComponent(outboxMatch[1]).toLowerCase();
      const boards = await store.getExportedBoards(slug);
      const board = boards.get(slug);
      if (!board) {
        sendApJson(res, 404, { error: "Board not found." });
        return true;
      }
      const outboxId = `${origin}/ap/boards/${encodeURIComponent(board.slug)}/outbox`;
      if (url.searchParams.get("page") === "1") {
        const actorId = `${origin}/ap/boards/${encodeURIComponent(board.slug)}`;
        const orderedItems = board.threads.slice(0, 25).map((t) => {
          const note = buildThreadNote(origin, {
            id: t.id,
            branchSlug: board.slug,
            title: t.title,
            body: t.body,
            authorHandle: t.authorHandle,
            linkUrl: t.linkUrl,
            createdAt: t.createdAt,
          });
          return {
            id: `${origin}/ap/threads/${t.id}#create`,
            type: "Create",
            actor: actorId,
            published: t.createdAt,
            to: note.to,
            cc: note.cc,
            object: note,
          };
        });
        sendApJson(res, 200, {
          "@context": "https://www.w3.org/ns/activitystreams",
          id: `${outboxId}?page=1`,
          type: "OrderedCollectionPage",
          partOf: outboxId,
          orderedItems,
        });
        return true;
      }
      sendApJson(res, 200, {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: outboxId,
        type: "OrderedCollection",
        totalItems: board.threads.length,
        first: `${outboxId}?page=1`,
      });
      return true;
    }

    // 6. Individual Note object: GET /ap/threads/:id
    const threadMatch = pathname.match(/^\/ap\/threads\/(\d+)$/);
    if (req.method === "GET" && threadMatch?.[1]) {
      const id = Number(threadMatch[1]);
      const data = await store.actions.getThread({ id }, { profileId: null, sessionTokenHash: null });
      if (!data.thread || data.thread.removedReason || data.thread.isProfilePost || data.thread.nsfw || !data.thread.branchSlug) {
        sendApJson(res, 404, { error: "Thread not found." });
        return true;
      }
      if (prefersHtml(req)) {
        res.statusCode = 302;
        res.setHeader("Location", `${origin}/b/${encodeURIComponent(data.thread.branchSlug)}/thread/${data.thread.id}`);
        res.end();
        return true;
      }
      sendApJson(
        res,
        200,
        buildThreadNote(origin, {
          id: data.thread.id,
          branchSlug: data.thread.branchSlug,
          title: data.thread.title,
          body: data.thread.body,
          authorHandle: data.thread.author.handle,
          linkUrl: data.thread.linkUrl,
          createdAt: data.thread.createdAt,
        }),
      );
      return true;
    }

    // 7. Board Inbox: POST /ap/boards/:slug/inbox (Follow & Undo Follow)
    const inboxMatch = pathname.match(/^\/ap\/boards\/([^/]+)\/inbox$/);
    if (inboxMatch?.[1]) {
      if (req.method !== "POST") {
        sendApJson(res, 405, { error: "Use POST for ActivityPub inbox." });
        return true;
      }
      const slug = decodeURIComponent(inboxMatch[1]).toLowerCase();
      const boards = await store.getExportedBoards(slug);
      const board = boards.get(slug);
      if (!board) {
        sendApJson(res, 404, { error: "Board not found." });
        return true;
      }
      let rawBody: string;
      let activity: Record<string, unknown>;
      try {
        rawBody = await readRawBody(req);
        const parsed = JSON.parse(rawBody) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          sendApJson(res, 400, { error: "Invalid ActivityPub JSON." });
          return true;
        }
        activity = parsed as Record<string, unknown>;
      } catch {
        sendApJson(res, 400, { error: "Invalid ActivityPub payload." });
        return true;
      }

      const verified = await verifyIncomingRequest(req, `${pathname}${url.search}`, rawBody);
      if (!verified.ok) {
        sendApJson(res, verified.status, { error: verified.error });
        return true;
      }

      const type = String(activity.type || "");
      const remoteActorId = typeof activity.actor === "string" ? activity.actor : "";
      const actorId = `${origin}/ap/boards/${encodeURIComponent(board.slug)}`;

      if (type === "Follow" && remoteActorId) {
        let remoteActor = verified.actor;
        if (!remoteActor || remoteActor.id !== remoteActorId) {
          try {
            remoteActor = await fetchRemoteActor(remoteActorId);
          } catch {
            sendApJson(res, 400, { error: "Could not resolve remote follower actor." });
            return true;
          }
        }
        const inboxUrl = typeof remoteActor?.inbox === "string" ? remoteActor.inbox : "";
        const endpoints = remoteActor?.endpoints as { sharedInbox?: unknown } | undefined;
        const sharedInboxUrl = typeof endpoints?.sharedInbox === "string" ? endpoints.sharedInbox : null;
        if (!inboxUrl) {
          sendApJson(res, 400, { error: "Follower actor has no inbox." });
          return true;
        }
        await store.activityPub.addFollower({
          boardSlug: board.slug,
          actorId: remoteActorId,
          inboxUrl,
          sharedInboxUrl,
          createdAt: new Date().toISOString(),
        });

        const key = await getOrCreateActorKey(store, `board:${board.slug}`);
        const acceptActivity = {
          "@context": "https://www.w3.org/ns/activitystreams",
          id: `${actorId}#accept-${crypto.randomUUID()}`,
          type: "Accept",
          actor: actorId,
          object: activity,
        };
        await deliverSignedActivity({
          inboxUrl,
          keyId: `${actorId}#main-key`,
          privateKeyPem: key.privateKeyPem,
          activity: acceptActivity,
        });
        sendApJson(res, 202, { status: "accepted" });
        return true;
      }

      if (type === "Undo" && remoteActorId) {
        const inner = activity.object as { type?: unknown } | undefined;
        if (inner?.type === "Follow") {
          await store.activityPub.removeFollower(board.slug, remoteActorId);
        }
        sendApJson(res, 202, { status: "accepted" });
        return true;
      }

      // Level 1 outbound-only: safely ignore other remote activities without polluting local boards
      sendApJson(res, 202, { status: "ignored" });
      return true;
    }

    return false;
  }

  return { handleRequest, deliverThread, resolveOrigin };
}

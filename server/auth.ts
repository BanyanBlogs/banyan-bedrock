import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

export const SESSION_COOKIE_NAME = "banyan_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const SCRYPT_KEYLEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

export type GoogleIdentity = {
  uid: string;
  email: string;
  name?: string;
  picture?: string;
  emailVerified?: boolean;
};

export type VerifyGoogleTokenFn = (idToken: string) => Promise<GoogleIdentity>;

const RESERVED_HANDLES = new Set(["admin", "banyan", "mod", "moderator", "root", "support"]);

function parseCsvEnv(raw: string | undefined, lowercase: boolean): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => (lowercase ? s.trim().toLowerCase() : s.trim()))
      .filter(Boolean),
  );
}

export function getSpaceOwnerAllowlist(): {
  emails: Set<string>;
  uids: Set<string>;
  configured: boolean;
} {
  const emails = parseCsvEnv(process.env.SPACE_OWNER_EMAILS, true);
  const uids = parseCsvEnv(process.env.SPACE_OWNER_UIDS, false);
  return { emails, uids, configured: emails.size > 0 || uids.size > 0 };
}

export function isReservedOwnerEmail(email: string): boolean {
  const norm = email.trim().toLowerCase();
  if (!norm) return false;
  return getSpaceOwnerAllowlist().emails.has(norm);
}

export function shouldGrantSpaceOwner(opts: {
  email?: string | null;
  googleUid?: string | null;
  isGoogleVerified?: boolean;
  isFirstUser: boolean;
}): boolean {
  const allowlist = getSpaceOwnerAllowlist();
  if (allowlist.configured) {
    if (opts.googleUid && allowlist.uids.has(opts.googleUid)) return true;
    if (opts.isGoogleVerified && opts.email && allowlist.emails.has(opts.email.trim().toLowerCase())) {
      return true;
    }
    return false;
  }

  // Fail closed in hosted/production environments unless explicitly opted in.
  const isProdOrHosted =
    Boolean(process.env.K_SERVICE) ||
    process.env.NODE_ENV === "production" ||
    process.env.BANYAN_STORE_DRIVER === "firestore";
  if (isProdOrHosted && process.env.ALLOW_FIRST_USER_OWNER !== "1") {
    return false;
  }

  return opts.isFirstUser;
}

export function generateAvailableHandle(
  preferredName: string,
  email: string,
  existingHandles: Set<string>,
): string {
  const emailPrefix = (email.split("@")[0] || "").trim();
  const rawBase = (preferredName || emailPrefix || "member")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18);

  let base = rawBase.length >= 3 ? rawBase : `${rawBase || "user"}_${crypto.randomInt(100, 999)}`;
  if (RESERVED_HANDLES.has(base)) base = `${base}_member`;
  base = base.slice(0, 20);

  if (!existingHandles.has(base) && !RESERVED_HANDLES.has(base) && /^[a-z0-9_]{3,24}$/.test(base)) {
    return base;
  }
  for (let i = 2; i < 1000; i++) {
    const suffix = String(i);
    const candidate = `${base.slice(0, 24 - suffix.length)}${suffix}`;
    if (!existingHandles.has(candidate) && !RESERVED_HANDLES.has(candidate)) {
      return candidate;
    }
  }
  return `user_${crypto.randomBytes(4).toString("hex")}`;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<GoogleIdentity> {
  if (!idToken || typeof idToken !== "string" || idToken.length < 20) {
    throw new Error("Invalid Google sign-in token.");
  }
  if (getApps().length === 0) {
    const projectId =
      process.env.GOOGLE_CLOUD_PROJECT ||
      process.env.GCLOUD_PROJECT ||
      process.env.FIREBASE_PROJECT_ID;
    if (!projectId) {
      throw new Error("Google sign-in is not configured on this server (missing FIREBASE_PROJECT_ID).");
    }
    initializeApp({ projectId });
  }
  const decoded = await getAuth().verifyIdToken(idToken);
  if (!decoded.uid || !decoded.email) {
    throw new Error("Google account did not provide an email address.");
  }
  return {
    uid: decoded.uid,
    email: decoded.email.toLowerCase(),
    name: typeof decoded.name === "string" ? decoded.name : undefined,
    picture: typeof decoded.picture === "string" ? decoded.picture : undefined,
    emailVerified: Boolean(decoded.email_verified),
  };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS, (err, buf) => {
      if (err) reject(err);
      else resolve(buf);
    });
  });
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return false;
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, "hex");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, expected.length, SCRYPT_PARAMS, (err, buf) => {
      if (err) reject(err);
      else resolve(buf);
    });
  });
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function generateSessionToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  return { rawToken, tokenHash: hashSessionToken(rawToken) };
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const pair of header.split(";")) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function getSessionTokenFromReq(req: IncomingMessage): string | null {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME];
  return token && token.length >= 16 ? token : null;
}

function isSecureRequest(req: IncomingMessage): boolean {
  if (process.env.COOKIE_SECURE === "1") return true;
  if (process.env.COOKIE_SECURE === "0") return false;
  const xfProto = req.headers["x-forwarded-proto"];
  if (typeof xfProto === "string" && xfProto.split(",")[0]?.trim() === "https") return true;
  return Boolean(process.env.K_SERVICE);
}

export function setSessionCookie(res: ServerResponse, req: IncomingMessage, rawToken: string): void {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function clearSessionCookie(res: ServerResponse, req: IncomingMessage): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

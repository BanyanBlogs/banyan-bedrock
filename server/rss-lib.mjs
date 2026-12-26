import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(__dirname, "rss-data.json");
const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;
export const MAX_FEED_BYTES = 2 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = Number(process.env.RSS_RATE_LIMIT_WINDOW_MS || 60_000);
const RATE_LIMIT_MAX = Number(process.env.RSS_RATE_LIMIT_MAX || 60);

// In-memory IP throttling map: ip -> { count, resetAt }
const ipHits = new Map();

function getClientIp(req, trustProxy = false) {
  if (trustProxy) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim()) return cf.trim();
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

function checkRateLimit(req, res, { trustProxy = false, rateLimitMax = RATE_LIMIT_MAX, windowMs = RATE_LIMIT_WINDOW_MS } = {}) {
  const now = Date.now();
  if (ipHits.size > 2000) {
    for (const [k, v] of ipHits) {
      if (v.resetAt <= now) ipHits.delete(k);
    }
  }
  const ip = getClientIp(req, trustProxy);
  let bucket = ipHits.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    ipHits.set(ip, bucket);
  }
  bucket.count += 1;
  const remaining = Math.max(0, rateLimitMax - bucket.count);
  const resetSec = Math.ceil((bucket.resetAt - now) / 1000);

  res.setHeader("X-RateLimit-Limit", String(rateLimitMax));
  res.setHeader("X-RateLimit-Remaining", String(remaining));
  res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

  if (bucket.count > rateLimitMax) {
    res.setHeader("Retry-After", String(Math.max(1, resetSec)));
    sendJson(res, req, 429, {
      error: "Too many requests. Please slow down.",
      retryAfterSeconds: Math.max(1, resetSec),
    });
    return false;
  }
  return true;
}

export const DEFAULT_FEEDS = [
  // b/news — balanced US, global, business & tech news platforms
  {
    id: "default-npr-news",
    label: "NPR News",
    url: "https://feeds.npr.org/1001/rss.xml",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-bbc-news",
    label: "BBC News",
    url: "https://feeds.bbci.co.uk/news/rss.xml",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-nyt-news",
    label: "The New York Times",
    url: "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-guardian-news",
    label: "The Guardian",
    url: "https://www.theguardian.com/us-news/rss",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-nbc-news",
    label: "NBC News",
    url: "https://feeds.nbcnews.com/nbcnews/public/news",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-abc-news",
    label: "ABC News",
    url: "https://abcnews.go.com/abcnews/topstories",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-cbs-news",
    label: "CBS News",
    url: "https://www.cbsnews.com/latest/rss/main",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-fox-news",
    label: "Fox News",
    url: "https://moxie.foxnews.com/google-publisher/latest.xml",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-pbs-news",
    label: "PBS NewsHour",
    url: "https://www.pbs.org/newshour/feeds/rss/headlines",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-cnbc-news",
    label: "CNBC",
    url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-aljazeera-news",
    label: "Al Jazeera",
    url: "https://www.aljazeera.com/xml/rss/all.xml",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-ars-tech",
    label: "Ars Technica",
    url: "https://feeds.arstechnica.com/arstechnica/technology-lab",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-verge-news",
    label: "The Verge",
    url: "https://www.theverge.com/rss/index.xml",
    branchSlug: "news",
    createdAt: new Date().toISOString(),
  },
  // b/worldnews — international outlets
  {
    id: "default-world-bbc",
    label: "BBC News",
    url: "https://feeds.bbci.co.uk/news/rss.xml",
    branchSlug: "worldnews",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-world-aljazeera",
    label: "Al Jazeera",
    url: "https://www.aljazeera.com/xml/rss/all.xml",
    branchSlug: "worldnews",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-world-france24",
    label: "France 24",
    url: "https://www.france24.com/en/rss",
    branchSlug: "worldnews",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-world-sky",
    label: "Sky News",
    url: "https://feeds.skynews.com/feeds/rss/world.xml",
    branchSlug: "worldnews",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-world-dw",
    label: "Deutsche Welle",
    url: "https://rss.dw.com/rdf/rss-en-all",
    branchSlug: "worldnews",
    createdAt: new Date().toISOString(),
  },
  // b/technology — tech & startup coverage
  {
    id: "default-hn-front",
    label: "Hacker News",
    url: "https://hnrss.org/frontpage",
    branchSlug: "technology",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-tech-ars",
    label: "Ars Technica",
    url: "https://feeds.arstechnica.com/arstechnica/technology-lab",
    branchSlug: "technology",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-tech-verge",
    label: "The Verge",
    url: "https://www.theverge.com/rss/index.xml",
    branchSlug: "technology",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-tech-techcrunch",
    label: "TechCrunch",
    url: "https://techcrunch.com/feed/",
    branchSlug: "technology",
    createdAt: new Date().toISOString(),
  },
  {
    id: "default-tech-wired",
    label: "Wired",
    url: "https://www.wired.com/feed/rss",
    branchSlug: "technology",
    createdAt: new Date().toISOString(),
  },
];

// In-memory cache: url -> { fetchedAt, data }
const feedCache = new Map();
// In-memory exported threads per board slug (fallback when no DB exporter is supplied)
const exportedBoards = new Map();

function loadFileData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      if (Array.isArray(parsed.feeds)) return parsed;
    }
  } catch {
    // Fall through to defaults if corrupted
  }
  const initial = { feeds: DEFAULT_FEEDS };
  saveFileData(initial);
  return initial;
}

function saveFileData(data) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), "utf8");
  } catch {
    // Non-fatal in read-only environments
  }
}

function createFileFeedStore() {
  return {
    async list() {
      return loadFileData().feeds;
    },
    async add(feed) {
      const data = loadFileData();
      data.feeds.push(feed);
      saveFileData(data);
      return feed;
    },
    async remove(id) {
      const data = loadFileData();
      const before = data.feeds.length;
      data.feeds = data.feeds.filter((f) => f.id !== id);
      if (data.feeds.length === before) return false;
      saveFileData(data);
      return true;
    },
  };
}

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // "this" network, RFC1918, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT (RFC 6598)
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateIp(rawIp) {
  const ip = String(rawIp || "").trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) {
    if (ip === "::" || ip === "::1") return true;
    // IPv4-mapped IPv6 in dotted form (::ffff:127.0.0.1)
    const mappedDotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
    // IPv4-mapped IPv6 in hex form (::ffff:7f00:1)
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateIpv4(ipv4);
    }
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8), doc (2001:db8::/32)
    if (
      /^f[cd][0-9a-f]{0,2}:/.test(ip) ||
      /^fe[89ab][0-9a-f]:/.test(ip) ||
      /^ff[0-9a-f]{0,2}:/.test(ip) ||
      /^2001:0?db8:/.test(ip) ||
      /^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(ip)
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export function isSafeRemoteUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  const unbracketed = host.replace(/^\[|\]$/g, "");
  if (
    !unbracketed ||
    unbracketed === "localhost" ||
    unbracketed.endsWith(".localhost") ||
    unbracketed.endsWith(".local") ||
    unbracketed.endsWith(".internal") ||
    unbracketed.endsWith(".arpa") ||
    unbracketed === "metadata.google.internal"
  ) {
    return false;
  }
  // Reject numeric/octal/hex shorthand IPv4 literals (e.g. 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(unbracketed)) {
    return false;
  }
  if (net.isIP(unbracketed)) {
    return !isPrivateIp(unbracketed);
  }
  return true;
}

export async function assertSafeRemoteUrl(rawUrl, { lookupFn = dns.lookup } = {}) {
  if (!isSafeRemoteUrl(rawUrl)) {
    throw new Error("Only public http/https RSS URLs are allowed.");
  }
  const u = new URL(rawUrl);
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error("Private or loopback IP addresses are not allowed.");
    }
    return u;
  }
  let records;
  try {
    records = await lookupFn(host, { all: true, verbatim: true });
  } catch {
    throw new Error("Could not resolve feed hostname.");
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("Could not resolve feed hostname.");
  }
  for (const rec of records) {
    if (!rec?.address || isPrivateIp(rec.address)) {
      throw new Error("Feed hostname resolves to a private or non-public IP address.");
    }
  }
  return u;
}

function decodeXmlEntities(str) {
  if (!str) return "";
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripHtml(str) {
  return decodeXmlEntities(str)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function getTagContent(xml, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = xml.match(re);
  return match ? match[1].trim() : "";
}

function getAttr(tagStr, attrName) {
  const re = new RegExp(`${attrName}=["']([^"']+)["']`, "i");
  const match = tagStr.match(re);
  return match ? match[1].trim() : "";
}

function getLink(entryXml) {
  const linkTags = entryXml.match(/<link\b[^>]*\/?>/gi) ?? [];
  for (const tag of linkTags) {
    const href = getAttr(tag, "href");
    const rel = getAttr(tag, "rel");
    if (href && (!rel || rel === "alternate")) return decodeXmlEntities(href);
  }
  const textLink = getTagContent(entryXml, "link");
  if (textLink) return decodeXmlEntities(textLink).trim();
  const guid = getTagContent(entryXml, "guid");
  if (guid && /^https?:\/\//i.test(guid)) return decodeXmlEntities(guid).trim();
  return "";
}

function getImageUrl(entryXml) {
  const mediaTags = entryXml.match(/<media:(?:content|thumbnail)\b[^>]*\/?>/gi) ?? [];
  for (const tag of mediaTags) {
    const url = decodeXmlEntities(getAttr(tag, "url"));
    const medium = getAttr(tag, "medium").toLowerCase();
    const type = getAttr(tag, "type").toLowerCase();
    if (url && isSafeRemoteUrl(url) && (!medium || medium === "image") && (!type || type.startsWith("image/"))) {
      return url;
    }
  }
  const enclosures = entryXml.match(/<enclosure\b[^>]*\/?>/gi) ?? [];
  for (const tag of enclosures) {
    const url = decodeXmlEntities(getAttr(tag, "url"));
    const type = getAttr(tag, "type").toLowerCase();
    if (url && isSafeRemoteUrl(url) && (type.startsWith("image/") || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(url))) {
      return url;
    }
  }
  const decoded = decodeXmlEntities(entryXml);
  const imgMatch = decoded.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
  if (imgMatch && imgMatch[1] && isSafeRemoteUrl(imgMatch[1])) {
    return imgMatch[1];
  }
  return null;
}

function normalizeDate(raw) {
  if (!raw) return new Date().toISOString();
  const d = new Date(decodeXmlEntities(raw).trim());
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export function parseFeedXml(xml, fallbackUrl = "") {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const items = [];

  if (isAtom) {
    const feedTitle = stripHtml(getTagContent(xml.split(/<entry[\s>]/i)[0] ?? xml, "title")) || fallbackUrl;
    const feedLink = getLink(xml.split(/<entry[\s>]/i)[0] ?? "") || fallbackUrl;
    const entries = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
    for (const entry of entries) {
      const title = stripHtml(getTagContent(entry, "title"));
      const link = getLink(entry);
      const rawSummary = getTagContent(entry, "summary") || getTagContent(entry, "content");
      const summary = stripHtml(rawSummary).slice(0, 280);
      const authorBlock = getTagContent(entry, "author");
      const author = stripHtml(getTagContent(authorBlock, "name") || authorBlock);
      const publishedAt = normalizeDate(getTagContent(entry, "published") || getTagContent(entry, "updated"));
      const imageUrl = getImageUrl(entry);
      const idSource = getTagContent(entry, "id") || link || title;
      if (!title && !link) continue;
      items.push({
        id: crypto.createHash("sha1").update(idSource).digest("hex").slice(0, 16),
        title: title || link,
        link,
        summary,
        author,
        imageUrl,
        publishedAt,
      });
    }
    return { feedTitle, feedLink, items };
  }

  const headerPart = xml.split(/<item[\s>]/i)[0] ?? xml;
  const feedTitle = stripHtml(getTagContent(headerPart, "title")) || fallbackUrl;
  const feedLink = getLink(headerPart) || fallbackUrl;
  const rawItems = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  for (const item of rawItems) {
    const title = stripHtml(getTagContent(item, "title"));
    const link = getLink(item);
    const rawDesc = getTagContent(item, "description") || getTagContent(item, "content:encoded");
    const summary = stripHtml(rawDesc).slice(0, 280);
    const author = stripHtml(getTagContent(item, "dc:creator") || getTagContent(item, "author"));
    const publishedAt = normalizeDate(getTagContent(item, "pubDate") || getTagContent(item, "dc:date"));
    const imageUrl = getImageUrl(item);
    const idSource = getTagContent(item, "guid") || link || title;
    if (!title && !link) continue;
    items.push({
      id: crypto.createHash("sha1").update(idSource).digest("hex").slice(0, 16),
      title: title || link,
      link,
      summary,
      author,
      imageUrl,
      publishedAt,
    });
  }
  return { feedTitle, feedLink, items };
}

export async function readResponseTextLimited(res, maxBytes = MAX_FEED_BYTES, controller = null) {
  const declaredLen = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    controller?.abort();
    throw new Error("Feed response too large.");
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("Feed response too large.");
    }
    return text;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let result = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        controller?.abort();
        throw new Error("Feed response too large.");
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock?.();
  }
}

export async function fetchFeed(
  url,
  { force = false, fetchFn = fetch, lookupFn = dns.lookup, maxBytes = MAX_FEED_BYTES } = {},
) {
  await assertSafeRemoteUrl(url, { lookupFn });
  const cached = feedCache.get(url);
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let currentUrl = url;
    let res;
    for (let hop = 0; hop < 4; hop++) {
      await assertSafeRemoteUrl(currentUrl, { lookupFn });
      res = await fetchFn(currentUrl, {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "BanyanForumRSS/0.2 (+https://banyan.local)",
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) break;
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }
    if (!res || !res.ok) throw new Error(`Feed returned HTTP ${res?.status ?? "error"}`);
    const text = await readResponseTextLimited(res, maxBytes, controller);
    const parsed = parseFeedXml(text, url);
    feedCache.set(url, { fetchedAt: Date.now(), data: parsed });
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export function buildRssXml({ title, description, link, items }) {
  const safeItems = items.slice(0, 50).map((it) => {
    const pubDate = new Date(it.createdAt || it.publishedAt || Date.now()).toUTCString();
    const guid = escapeXml(it.guid || `${link}#${it.id}`);
    const itemLink = escapeXml(it.linkUrl || it.link || link);
    const body = [it.body || it.summary || "", it.author ? `— @${it.author}` : ""]
      .filter(Boolean)
      .join("\n\n");
    return `    <item>
      <title>${escapeXml(it.title)}</title>
      <link>${itemLink}</link>
      <guid isPermaLink="false">${guid}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${escapeXml(body)}</description>
    </item>`;
  }).join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(link)}</link>
    <description>${escapeXml(description)}</description>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${safeItems}
  </channel>
</rss>
`;
}

function applyCorsHeaders(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  if (!origin) return;
  if (!allowedOrigins || allowedOrigins.length === 0) return;
  if (allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
}

function sendJson(res, req, status, payload, allowedOrigins) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  applyCorsHeaders(req, res, allowedOrigins);
  res.end(JSON.stringify(payload));
}

function sendXml(res, status, xml) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "public, max-age=120");
  res.end(xml);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > 512 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function createRssHandler(options = {}) {
  const {
    getSessionUser = null,
    feedStore = createFileFeedStore(),
    getExportedBoards = null,
    allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxy = process.env.TRUST_PROXY === "1" || !!process.env.K_SERVICE,
    fetchFn = fetch,
    lookupFn = dns.lookup,
  } = options;

  async function requireAuth(req, res) {
    if (!getSessionUser) return { id: 0, handle: "local", isSpaceOwner: true };
    const user = await getSessionUser(req);
    if (!user) {
      sendJson(res, req, 401, { error: "Sign in to manage RSS feeds." }, allowedOrigins);
      return null;
    }
    return user;
  }

  return async function handleRss(req, res, next) {
    const rawUrl = req.url || "/";
    // Tag any profile-style routes as non-indexable even before hitting SPA fallback
    if (/^\/(u|@|profile)(\/|$)/i.test(rawUrl)) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    if (!rawUrl.startsWith("/api/rss")) {
      if (typeof next === "function") return next();
      return false;
    }

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      applyCorsHeaders(req, res, allowedOrigins);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.end();
      return true;
    }

    const host = req.headers.host || "localhost:5173";
    const proto = trustProxy && req.headers["x-forwarded-proto"] ? String(req.headers["x-forwarded-proto"]).split(",")[0].trim() : "http";
    const origin = `${proto}://${host}`;
    const url = new URL(rawUrl, origin);
    const pathname = url.pathname;

    if (!checkRateLimit(req, res, { trustProxy })) return true;

    // Keep user-level RSS firehoses disabled and non-indexable by default
    if (/^\/api\/rss\/(u|user)\b/i.test(pathname)) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      sendJson(res, req, 403, { error: "Public user RSS feeds are disabled for privacy. Subscribe to board feeds instead." }, allowedOrigins);
      return true;
    }

    try {
      // GET /api/rss/feeds?branch=news
      if (req.method === "GET" && pathname === "/api/rss/feeds") {
        const allFeeds = await feedStore.list();
        const branch = (url.searchParams.get("branch") || "").toLowerCase();
        const feeds = branch
          ? allFeeds.filter((f) => f.branchSlug.toLowerCase() === branch)
          : allFeeds;
        sendJson(res, req, 200, { feeds }, allowedOrigins);
        return true;
      }

      // POST /api/rss/feeds { url, branchSlug, label? }
      if (req.method === "POST" && pathname === "/api/rss/feeds") {
        const user = await requireAuth(req, res);
        if (!user) return true;
        const body = await readJsonBody(req);
        const feedUrl = String(body.url || "").trim();
        const branchSlug = String(body.branchSlug || "news").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!isSafeRemoteUrl(feedUrl)) {
          sendJson(res, req, 400, { error: "Please enter a valid public http/https RSS feed URL." }, allowedOrigins);
          return true;
        }
        if (!branchSlug) {
          sendJson(res, req, 400, { error: "Invalid board slug." }, allowedOrigins);
          return true;
        }
        const parsed = await fetchFeed(feedUrl, { force: true, fetchFn, lookupFn });
        const allFeeds = await feedStore.list();
        const label = String(body.label || parsed.feedTitle || feedUrl).trim().slice(0, 80);
        const existing = allFeeds.find((f) => f.url === feedUrl && f.branchSlug === branchSlug);
        if (existing) {
          sendJson(res, req, 200, { feed: existing, duplicate: true }, allowedOrigins);
          return true;
        }
        const feed = {
          id: crypto.randomUUID(),
          label,
          url: feedUrl,
          branchSlug,
          createdAt: new Date().toISOString(),
        };
        await feedStore.add(feed);
        sendJson(res, req, 201, { feed, previewCount: parsed.items.length }, allowedOrigins);
        return true;
      }

      // DELETE /api/rss/feeds?id=...
      if (req.method === "DELETE" && pathname === "/api/rss/feeds") {
        const user = await requireAuth(req, res);
        if (!user) return true;
        const id = url.searchParams.get("id") || "";
        const removed = await feedStore.remove(id);
        if (!removed) {
          sendJson(res, req, 404, { error: "Feed not found." }, allowedOrigins);
          return true;
        }
        sendJson(res, req, 200, { ok: true }, allowedOrigins);
        return true;
      }

      // GET /api/rss/fetch?url=...
      if (req.method === "GET" && pathname === "/api/rss/fetch") {
        const user = await requireAuth(req, res);
        if (!user) return true;
        const feedUrl = url.searchParams.get("url") || "";
        const force = url.searchParams.get("refresh") === "1";
        const parsed = await fetchFeed(feedUrl, { force, fetchFn, lookupFn });
        sendJson(res, req, 200, parsed, allowedOrigins);
        return true;
      }

      // GET /api/rss/items?branch=news&limit=40&refresh=1
      if (req.method === "GET" && pathname === "/api/rss/items") {
        const branch = (url.searchParams.get("branch") || "").toLowerCase();
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 40));
        const force = url.searchParams.get("refresh") === "1";
        const allFeeds = await feedStore.list();
        const targetFeeds = branch
          ? allFeeds.filter((f) => f.branchSlug.toLowerCase() === branch)
          : allFeeds;

        const results = await Promise.allSettled(
          targetFeeds.map(async (f) => {
            const parsed = await fetchFeed(f.url, { force, fetchFn, lookupFn });
            return parsed.items.map((it) => ({
              ...it,
              feedId: f.id,
              feedLabel: f.label || parsed.feedTitle,
              branchSlug: f.branchSlug,
            }));
          }),
        );

        const items = [];
        const errors = [];
        results.forEach((r, idx) => {
          if (r.status === "fulfilled") {
            items.push(...r.value);
          } else {
            errors.push({ feedId: targetFeeds[idx].id, label: targetFeeds[idx].label, error: String(r.reason?.message || r.reason) });
          }
        });

        items.sort((a, b) => +new Date(b.publishedAt) - +new Date(a.publishedAt));

        // Interleave across feeds in recency rounds so no single high-volume publisher
        // drowns out other news outlets at the top of the News feed.
        let ordered = items;
        if (targetFeeds.length > 1 && items.length > 1) {
          const buckets = new Map();
          for (const item of items) {
            const key = item.feedId || item.feedLabel || "unknown";
            let list = buckets.get(key);
            if (!list) {
              list = [];
              buckets.set(key, list);
            }
            list.push(item);
          }
          const interleaved = [];
          let round = 0;
          while (interleaved.length < limit) {
            const roundItems = [];
            for (const list of buckets.values()) {
              if (round < list.length) roundItems.push(list[round]);
            }
            if (roundItems.length === 0) break;
            roundItems.sort((a, b) => +new Date(b.publishedAt) - +new Date(a.publishedAt));
            interleaved.push(...roundItems);
            round++;
          }
          ordered = interleaved;
        }

        sendJson(res, req, 200, { items: ordered.slice(0, limit), errors, feedCount: targetFeeds.length }, allowedOrigins);
        return true;
      }

      // POST /api/rss/sync { boards: [{ slug, name, description, threads }] }
      if (req.method === "POST" && pathname === "/api/rss/sync") {
        const user = await requireAuth(req, res);
        if (!user) return true;
        // When backed by a real DB exporter, sync is a safe no-op
        if (getExportedBoards) {
          sendJson(res, req, 200, { ok: true, managedByServer: true }, allowedOrigins);
          return true;
        }
        const body = await readJsonBody(req);
        if (Array.isArray(body.boards)) {
          for (const b of body.boards.slice(0, 100)) {
            if (!b?.slug) continue;
            const slug = String(b.slug).toLowerCase().replace(/[^a-z0-9]/g, "");
            if (!slug) continue;
            exportedBoards.set(slug, {
              slug,
              name: String(b.name || slug).slice(0, 80),
              description: String(b.description || "").slice(0, 400),
              threads: Array.isArray(b.threads) ? b.threads.slice(0, 50) : [],
            });
          }
        }
        sendJson(res, req, 200, { ok: true, boards: exportedBoards.size }, allowedOrigins);
        return true;
      }

      // GET /api/rss/all.xml
      if (req.method === "GET" && pathname === "/api/rss/all.xml") {
        const boardsMap = getExportedBoards ? await getExportedBoards() : exportedBoards;
        const items = [];
        for (const b of boardsMap.values()) {
          for (const t of b.threads) {
            items.push({
              id: `thread-${t.id}`,
              title: `[b/${b.slug}] ${t.title}`,
              body: t.body || "",
              author: t.authorHandle || "",
              linkUrl: t.linkUrl || `${origin}/b/${b.slug}/thread/${t.id}`,
              createdAt: t.createdAt,
              guid: `${origin}/b/${b.slug}/thread/${t.id}`,
            });
          }
        }
        if (items.length === 0) {
          const allFeeds = await feedStore.list();
          const fetched = await Promise.allSettled(allFeeds.map((f) => fetchFeed(f.url, { fetchFn, lookupFn })));
          fetched.forEach((r, idx) => {
            if (r.status === "fulfilled") {
              for (const it of r.value.items.slice(0, 10)) {
                items.push({
                  id: it.id,
                  title: `[b/${allFeeds[idx].branchSlug}] ${it.title}`,
                  summary: it.summary,
                  author: allFeeds[idx].label,
                  link: it.link,
                  publishedAt: it.publishedAt,
                  guid: it.link || it.id,
                });
              }
            }
          });
        }
        items.sort((a, b) => +new Date(b.createdAt || b.publishedAt) - +new Date(a.createdAt || a.publishedAt));
        const xml = buildRssXml({
          title: "Banyan — All Posts",
          description: "Latest discussions across all Banyan boards.",
          link: origin,
          items,
        });
        sendXml(res, 200, xml);
        return true;
      }

      // GET /api/rss/board/:slug.xml
      const boardMatch = pathname.match(/^\/api\/rss\/board\/([a-z0-9]+)\.xml$/i);
      if (req.method === "GET" && boardMatch) {
        const slug = boardMatch[1].toLowerCase();
        const boardsMap = getExportedBoards ? await getExportedBoards(slug) : exportedBoards;
        const board = boardsMap.get(slug);
        const items = (board?.threads || []).map((t) => ({
          id: `thread-${t.id}`,
          title: t.title,
          body: t.body || "",
          author: t.authorHandle || "",
          linkUrl: t.linkUrl || `${origin}/b/${slug}/thread/${t.id}`,
          createdAt: t.createdAt,
          guid: `${origin}/b/${slug}/thread/${t.id}`,
        }));

        if (items.length === 0) {
          const allFeeds = await feedStore.list();
          const feeds = allFeeds.filter((f) => f.branchSlug.toLowerCase() === slug);
          const fetched = await Promise.allSettled(feeds.map((f) => fetchFeed(f.url, { fetchFn, lookupFn })));
          fetched.forEach((r, idx) => {
            if (r.status === "fulfilled") {
              for (const it of r.value.items.slice(0, 15)) {
                items.push({
                  id: it.id,
                  title: it.title,
                  summary: it.summary,
                  author: feeds[idx].label,
                  link: it.link,
                  publishedAt: it.publishedAt,
                  guid: it.link || it.id,
                });
              }
            }
          });
        }

        items.sort((a, b) => +new Date(b.createdAt || b.publishedAt) - +new Date(a.createdAt || a.publishedAt));
        const xml = buildRssXml({
          title: board ? `Banyan — b/${slug} (${board.name})` : `Banyan — b/${slug}`,
          description: board?.description || `Latest posts from b/${slug} on Banyan.`,
          link: `${origin}/`,
          items,
        });
        sendXml(res, 200, xml);
        return true;
      }

      sendJson(res, req, 404, { error: "Unknown RSS endpoint." }, allowedOrigins);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = /not allowed|invalid|too large/i.test(msg) ? 400 : 502;
      sendJson(res, req, status, { error: msg }, allowedOrigins);
      return true;
    }
  };
}

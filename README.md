# Banyan Bedrock

An open-web community discussion platform built with TypeScript, React, Vite, Node.js, Drizzle ORM, and optional Firestore storage — with zero login walls, built-in RSS, public read-only JSON endpoints, a zero-JS `/lite` view, ActivityPub board federation, transparent AutoMod rules, and moderator-managed community post flairs.

## Features

- **Open, logged-out web browsing:** Full threads, collapsible comments, and boards load immediately with no login walls or app-install popups.
- **Built-in RSS feeds:** Native `.rss` endpoints for the global feed (`/all.rss`), any board (`/b/<slug>.rss`), and individual threads (`/b/<slug>/thread/<id>.rss`), plus an integrated RSS reader & feed manager.
- **Public read-only JSON API:** Append `.json` to `/all`, `/b/<slug>`, or thread URLs for lightweight CORS-enabled JSON reads with rate-limit headers.
- **Permanent zero-JS `/lite` view:** Fast HTML-first view separate from the modern React UI (`/lite` and `/old` redirect).
- **SEO & crawler-friendly indexing:** Server-side HTML rendering, `DiscussionForumPosting` JSON-LD schema, and `/sitemap.xml`. Profiles default to `noindex, nofollow`.
- **ActivityPub federation (Level 1):** WebFinger (`/.well-known/webfinger`), NodeInfo, board Group actors, outbox, and Follow/Undo inbox handling.
- **Transparent plain-text AutoMod:** Human-readable board rules (`block_word`, `flag_word`, `block_domain`, `block_ai`, `min_account_age_hours`) visible to members with live testing.
- **Community Post Flairs:** Moderators define up to 15 colored post flairs per board; authors select/edit flairs when posting, moderators can set/clear flairs anytime, and readers can filter boards by flair.
- **Transparent ranking engine:** Hot/New/Top plus an explainable **For You** feed with author & board diversity decay and "Why?" signal breakdowns.
- **Pluggable moderation safety hook:** [`server/ai-mod.ts`](server/ai-mod.ts) accepts any custom `AiModCheckFn` or uses `OPENAI_API_KEY` (`omni-moderation-latest`) when configured; disabled cleanly when no key is set.
- **Dual storage drivers:** Zero-config local SQLite/LibSQL (`server/store/drizzle-sqlite.ts`, default) or Google Cloud Firestore with per-collection write-through caching (`server/store/firestore.ts`).

## Quick Start (Local SQLite)

```bash
npm install
cp .env.example .env
npm run build
npm start
```

Open `http://localhost:8080`. No external database, cloud account, or API keys are required for local development.

## Scripts

- `npm run dev` — Run the frontend/dev server
- `npm run build` — Typecheck and build the client + server (`dist/` and `dist-server/`)
- `npm test` — Run the full Node.js test suite (API, auth, SSR, routing, open-web, AutoMod, ActivityPub, RSS, ranking, flairs, Firestore cache)

## Configuration

See [`.env.example`](.env.example) for optional environment variables (`CANONICAL_ORIGIN`, `BANYAN_STORE`, `DATABASE_URL`, `FIREBASE_PROJECT_ID`, `FIREBASE_AUTH_HOST`, `OPENAI_API_KEY`, `TRUST_PROXY`, etc.).

## License

[GNU AGPL-3.0](LICENSE)

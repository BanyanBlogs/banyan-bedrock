# Banyan Privacy Policy (Draft)

_Last updated: December 24, 2026_

> **Draft notice:** This is a plain-English starter Privacy Policy tailored to how Banyan actually works today. Before opening Banyan to the general public or running it commercially, have it reviewed for your specific jurisdiction and add your real operator contact details.

## 1. What We Collect

- **Account information:** Display name, `@username`, email address or phone number, and your password (stored only as a salted `scrypt` cryptographic hash — never in plain text). We do **not** ask for your birthday or government ID.
- **Profile details you choose to add:** Bio, optional location text, theme/color preferences, and optional profile avatar or banner images.
- **Content you create:** Boards, posts, comments, votes, saved posts/folders, moderation reports/appeals, direct messages, follows, and blocks.
- **Technical & security data:** An `HttpOnly` session cookie (`banyan_session`) to keep you signed in, plus transient IP-based rate-limiting counters in server memory to prevent scraping and abuse (not written to permanent analytics logs).
- **Local browser storage:** Display preferences (dark mode, compact mode, default sort, 18+ blur toggle) and any unfinished post drafts you save locally.

## 2. What We Don't Do

- We do **not** sell your personal data.
- We do **not** run third-party advertising trackers or cross-site tracking pixels.
- We do **not** publish public user-level RSS feeds of your posting history, and profile routes send `X-Robots-Tag: noindex, nofollow` (with profile indexing disabled by default).

## 3. How Your Information Is Used & Shared

- **Public boards and threads** are visible to visitors and included in public board RSS feeds (excluding NSFW/removed posts).
- **Private contact info** (your email or phone number) is never displayed on your public profile.
- **Direct messages** are visible only to the sender and recipient and respect your DM privacy setting (`Everyone`, `Followers`, or `Nobody`) and block list.
- **Moderation logs** are public by design so community actions and removal reasons remain transparent.

## 4. Your Privacy Controls & Rights

Inside **Settings**, you can at any time:

- Control who can see your profile activity (`Public`, `Followers`, or `Private`).
- Control who can send you direct messages (`Everyone`, `Followers`, or `Nobody`).
- Hide your profile from search engines (`noindex, nofollow`, on by default) and toggle online status visibility.
- **Export your data** as a JSON file.
- **Delete your account** (with the option to also permanently delete all your posts and comments).

## 5. Data Retention & Security

- Session cookies expire automatically after 30 days or immediately when you sign out.
- Passwords are hashed with salted `scrypt` and verified in constant time; session tokens are stored hashed in the database.
- External RSS fetches enforce DNS-checked SSRF protections and response size caps.

## 6. Children's Privacy

Banyan is not directed to children under 13 (or the minimum digital consent age in your country). If you believe a child has created an account, please contact the site administrator so the account can be removed.

## 7. Contact

For privacy questions or deletion requests, contact us at **privacy@example.com**.

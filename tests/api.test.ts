import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { createBanyanApp } from "../server/app.js";
import { createDrizzleSqliteStore } from "../server/store/drizzle-sqlite.js";
import type { BanyanStore } from "../server/store/types.js";
import { STARTER_BOARDS } from "../src/api/starter-boards.js";

class CookieClient {
  private base: string;
  private cookie = "";

  constructor(base: string) {
    this.base = base;
  }

  async rpc<T = Record<string, unknown>>(action: string, args: Record<string, unknown> = {}): Promise<{ status: number; data: T }> {
    const res = await fetch(`${this.base}/api/rpc/${action}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: JSON.stringify(args),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      if (/Max-Age=0/i.test(setCookie)) {
        this.cookie = "";
      } else {
        this.cookie = setCookie.split(";")[0] || "";
      }
    }
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  hasCookie(): boolean {
    return this.cookie.length > 0;
  }
}

describe("Banyan Node + Drizzle SQLite API", () => {
  let store: BanyanStore;
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    store = createDrizzleSqliteStore({ url: ":memory:" });
    await store.init();
    const handler = createBanyanApp({ store });
    server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    server.close();
    await store.close();
  });

  it("serves health check and seeded starter boards", async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, driver: "drizzle-sqlite" });

    const anon = new CookieClient(baseUrl);
    const boot = await anon.rpc<{ me: unknown; branches: { slug: string }[] }>("bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(boot.data.me, null);
    assert.equal(boot.data.branches.length, STARTER_BOARDS.length);

    const uniqueSlugs = new Set(STARTER_BOARDS.map((b) => b.slug));
    assert.equal(uniqueSlugs.size, STARTER_BOARDS.length);
    for (const b of STARTER_BOARDS) {
      assert.match(b.slug, /^[a-z0-9]{2,32}$/);
      assert.notEqual(b.slug, "profile");
    }
    const usCitiesCount = STARTER_BOARDS.filter((b) => b.category === "cities").length;
    const globalCitiesCount = STARTER_BOARDS.filter((b) => b.category === "globalcities").length;
    assert.equal(usCitiesCount, 100);
    assert.equal(globalCitiesCount, 100);
  });

  it("handles real auth (scrypt + HttpOnly sessions), threads, comments, votes, saves, moderation, bans, privacy, DMs, and RSS export", async () => {
    const alice = new CookieClient(baseUrl);
    const bob = new CookieClient(baseUrl);

    // 1. First user signs up -> space owner + cookie issued
    const aSignUp = await alice.rpc<{ profile: { id: number; handle: string; isSpaceOwner: boolean } }>("saveProfile", {
      handle: "alice",
      name: "Alice",
      contact: "alice@example.com",
      password: "supersecretpassword",
    });
    assert.equal(aSignUp.status, 200);
    assert.equal(aSignUp.data.profile.isSpaceOwner, true);
    assert.equal(alice.hasCookie(), true);

    // Sign out & test wrong password rejected, then sign back in by email
    await alice.rpc("signOut");
    assert.equal(alice.hasCookie(), false);

    const badLogin = await alice.rpc<{ error: string }>("signIn", {
      handle: "alice",
      password: "wrongpassword",
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await alice.rpc<{ profile: { handle: string } }>("signIn", {
      handle: "alice@example.com",
      password: "supersecretpassword",
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data.profile.handle, "alice");

    // 2. Second user signs up -> non-owner
    const bSignUp = await bob.rpc<{ profile: { id: number; handle: string; isSpaceOwner: boolean } }>("saveProfile", {
      handle: "bob",
      name: "Bob",
      contact: "bob@example.com",
      password: "bobpassword123",
      dmPolicy: "followers",
      activityVisibility: "followers",
    });
    assert.equal(bSignUp.status, 200);
    assert.equal(bSignUp.data.profile.isSpaceOwner, false);
    const bobId = bSignUp.data.profile.id;

    // 3. Create thread, comment, vote, save folder
    const threadRes = await bob.rpc<{ id: number }>("createThread", {
      branchSlug: "technology",
      title: "Building Banyan with Drizzle #openweb",
      body: "Swappable adapters are clean.",
    });
    assert.equal(threadRes.status, 200);
    const threadId = threadRes.data.id;

    // RSS board XML immediately exports the live SQLite thread
    const rssRes = await fetch(`${baseUrl}/api/rss/board/technology.xml`);
    assert.equal(rssRes.status, 200);
    const rssXml = await rssRes.text();
    assert.match(rssXml, /Building Banyan with Drizzle/);

    const voteRes = await alice.rpc<{ score: number; myVote: number }>("vote", {
      targetType: "thread",
      targetId: threadId,
      value: 1,
    });
    assert.equal(voteRes.data.score, 1);

    const commentRes = await alice.rpc<{ id: number }>("createComment", {
      threadId,
      body: "Welcome aboard!",
    });
    assert.equal(commentRes.status, 200);

    const folderRes = await alice.rpc<{ folder: { id: number; name: string } }>("createSaveFolder", {
      name: "Reading List",
    });
    assert.equal(folderRes.status, 200);
    await alice.rpc("moveSaveToFolder", { threadId, folderId: folderRes.data.folder.id });

    // 4. Privacy & DM policy enforcement
    const blockedDm = await alice.rpc<{ error: string }>("sendMessage", {
      handle: "bob",
      body: "Hey Bob!",
    });
    assert.equal(blockedDm.status, 403);
    assert.match(blockedDm.data.error, /followers/i);

    // Follow unlocks DMs & activity visibility
    const followRes = await alice.rpc<{ following: boolean }>("toggleFollow", { handle: "bob" });
    assert.equal(followRes.data.following, true);

    const okDm = await alice.rpc<{ id: number }>("sendMessage", { handle: "bob", body: "Hey Bob!" });
    assert.equal(okDm.status, 200);

    const bobChat = await bob.rpc<{ messages: { body: string }[] }>("getChatMessages", { handle: "alice" });
    assert.equal(bobChat.status, 200);
    assert.equal(bobChat.data.messages.length, 1);
    assert.equal(bobChat.data.messages[0]?.body, "Hey Bob!");

    // 5. Moderation: non-mod rejected, owner can pin/lock/ban/unban
    const nonModBan = await bob.rpc("banUser", {
      slug: "technology",
      handle: "alice",
      reason: "Unauthorized test",
    });
    assert.equal(nonModBan.status, 403);

    const lockRes = await alice.rpc("setThreadModFlags", {
      threadId,
      pinned: true,
      locked: true,
      lockedReason: "Resolved",
    });
    assert.equal(lockRes.status, 200);

    const lockedComment = await bob.rpc<{ error: string }>("createComment", {
      threadId,
      body: "Should fail",
    });
    assert.equal(lockedComment.status, 403);

    const banRes = await alice.rpc("banUser", {
      slug: "technology",
      handle: "bob",
      reason: "Test ban",
    });
    assert.equal(banRes.status, 200);

    const bannedPost = await bob.rpc<{ error: string }>("createThread", {
      branchSlug: "technology",
      title: "Should be blocked",
    });
    assert.equal(bannedPost.status, 403);

    await alice.rpc("unbanUser", { slug: "technology", profileId: bobId });
    const unbannedPost = await bob.rpc<{ id: number }>("createThread", {
      branchSlug: "technology",
      title: "Back after unban",
    });
    assert.equal(unbannedPost.status, 200);

    // 5b. Board slug validation (supports up to 32 chars, rejects reserved 'profile') and add/remove moderator
    const reservedBoard = await alice.rpc<{ error: string }>("createBranch", {
      slug: "profile",
      name: "Profile",
    });
    assert.equal(reservedBoard.status, 400);

    const longSlugBoard = await alice.rpc<{ branch: { slug: string } }>("createBranch", {
      slug: "communityboardwith28chars123",
      name: "Long Board Name",
    });
    assert.equal(longSlugBoard.status, 200);
    assert.equal(longSlugBoard.data.branch.slug, "communityboardwith28chars123");

    const addMod = await alice.rpc("setMod", { slug: "communityboardwith28chars123", handle: "bob", add: true });
    assert.equal(addMod.status, 200);
    const removeMod = await alice.rpc("setMod", { slug: "communityboardwith28chars123", handle: "bob", add: false });
    assert.equal(removeMod.status, 200);

    // 6. Account deletion clears session
    const delRes = await bob.rpc("deleteAccount", { password: "bobpassword123", deletePosts: true });
    assert.equal(delRes.status, 200);
    assert.equal(bob.hasCookie(), false);
  });
});

import { computeFitDimensions, formatFileSize } from "../src/lib/image-compress.js";

describe("Banyan Sign in with Google API", () => {
  let store: BanyanStore;
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    store = createDrizzleSqliteStore({
      url: ":memory:",
      verifyGoogleToken: async (idToken: string) => {
        if (idToken === "valid-google-new") {
          return {
            uid: "google-uid-1",
            email: "maya.lin@example.com",
            name: "Maya Lin",
            picture: "https://example.com/maya.jpg",
            emailVerified: true,
          };
        }
        if (idToken === "valid-google-no-pfp") {
          return {
            uid: "google-uid-3",
            email: "private.user@example.com",
            name: "Private User",
            picture: "https://example.com/private.jpg",
            emailVerified: true,
          };
        }
        if (idToken === "valid-google-linked") {
          return {
            uid: "google-uid-2",
            email: "existing@example.com",
            name: "Existing User",
            picture: "https://example.com/existing.jpg",
            emailVerified: true,
          };
        }
        throw new Error("Invalid Google sign-in token.");
      },
    });
    await store.init();
    const handler = createBanyanApp({ store });
    server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    server.close();
    await store.close();
  });

  it("rejects invalid tokens, respects Google PFP opt-in/opt-out, links verified email accounts, and supports @handle deletion", async () => {
    const maya = new CookieClient(baseUrl);

    const bad = await maya.rpc<{ error: string }>("signInWithGoogle", { idToken: "bad-token" });
    assert.equal(bad.status, 401);

    // First Google sign-in with importAvatar: true pulls over Google profile photo
    const created = await maya.rpc<{
      profile: { handle: string; name: string; contact: string; isSpaceOwner: boolean; avatarUrl: string | null };
      isNew: boolean;
    }>("signInWithGoogle", { idToken: "valid-google-new", importAvatar: true });
    assert.equal(created.status, 200);
    assert.equal(created.data.isNew, true);
    assert.equal(created.data.profile.handle, "maya_lin");
    assert.equal(created.data.profile.isSpaceOwner, true);
    assert.equal(created.data.profile.avatarUrl, "https://example.com/maya.jpg");
    assert.equal(maya.hasCookie(), true);

    // Sign out, verify password login gives Google hint, then sign back in with Google
    await maya.rpc("signOut");
    assert.equal(maya.hasCookie(), false);

    const pwAttempt = await maya.rpc<{ error: string }>("signIn", {
      handle: "maya_lin",
      password: "somepassword",
    });
    assert.equal(pwAttempt.status, 401);
    assert.match(pwAttempt.data.error, /Continue with Google/i);

    const returned = await maya.rpc<{ profile: { handle: string; avatarUrl: string | null }; isNew: boolean }>(
      "signInWithGoogle",
      { idToken: "valid-google-new", importAvatar: false },
    );
    assert.equal(returned.status, 200);
    assert.equal(returned.data.isNew, false);
    assert.equal(returned.data.profile.handle, "maya_lin");
    // Keeps existing avatar even when importAvatar is false on returning sign-in
    assert.equal(returned.data.profile.avatarUrl, "https://example.com/maya.jpg");
    assert.equal(maya.hasCookie(), true);

    // New Google user with importAvatar: false does NOT pull over Google photo
    const priv = new CookieClient(baseUrl);
    const privCreated = await priv.rpc<{
      profile: { handle: string; avatarUrl: string | null };
      isNew: boolean;
    }>("signInWithGoogle", { idToken: "valid-google-no-pfp", importAvatar: false });
    assert.equal(privCreated.status, 200);
    assert.equal(privCreated.data.isNew, true);
    assert.equal(privCreated.data.profile.avatarUrl, null);

    // Returning sign-in with importAvatar: false still keeps avatarUrl null
    await priv.rpc("signOut");
    const privReturn = await priv.rpc<{ profile: { avatarUrl: string | null } }>("signInWithGoogle", {
      idToken: "valid-google-no-pfp",
      importAvatar: false,
    });
    assert.equal(privReturn.status, 200);
    assert.equal(privReturn.data.profile.avatarUrl, null);

    // Returning sign-in with importAvatar: true imports Google photo when none is set
    await priv.rpc("signOut");
    const privOptIn = await priv.rpc<{ profile: { avatarUrl: string | null } }>("signInWithGoogle", {
      idToken: "valid-google-no-pfp",
      importAvatar: true,
    });
    assert.equal(privOptIn.status, 200);
    assert.equal(privOptIn.data.profile.avatarUrl, "https://example.com/private.jpg");

    // Existing email/password account links cleanly without overwriting null avatar when importAvatar is false
    const existingClient = new CookieClient(baseUrl);
    const pwSignUp = await existingClient.rpc<{ profile: { handle: string } }>("saveProfile", {
      handle: "classic_user",
      name: "Classic User",
      contact: "existing@example.com",
      password: "classicpassword123",
    });
    assert.equal(pwSignUp.status, 200);
    await existingClient.rpc("signOut");

    const linked = await existingClient.rpc<{ profile: { handle: string; avatarUrl: string | null }; isNew: boolean }>(
      "signInWithGoogle",
      { idToken: "valid-google-linked", importAvatar: false },
    );
    assert.equal(linked.status, 200);
    assert.equal(linked.data.isNew, false);
    assert.equal(linked.data.profile.handle, "classic_user");
    assert.equal(linked.data.profile.avatarUrl, null);

    // Post image validation: accepts small JPEG and rejects oversized payload with 413
    const validImgThread = await maya.rpc<{ id: number }>("createThread", {
      branchSlug: "technology",
      title: "Photo post test",
      image: { dataBase64: "AAAA", mimeType: "image/jpeg" },
    });
    assert.equal(validImgThread.status, 200);

    const fetched = await maya.rpc<{ thread: { imageUrl: string | null } }>("getThread", {
      id: validImgThread.data.id,
    });
    assert.equal(fetched.data.thread.imageUrl, "data:image/jpeg;base64,AAAA");

    const tooBig = await maya.rpc<{ error: string }>("createThread", {
      branchSlug: "technology",
      title: "Too large photo post",
      image: { dataBase64: "A".repeat(900_001), mimeType: "image/jpeg" },
    });
    assert.equal(tooBig.status, 413);

    // Google-only account can confirm deletion using @handle
    const badDel = await maya.rpc<{ error: string }>("deleteAccount", { password: "wrong" });
    assert.equal(badDel.status, 401);
    const okDel = await maya.rpc("deleteAccount", { password: "@maya_lin", deletePosts: true });
    assert.equal(okDel.status, 200);
    assert.equal(maya.hasCookie(), false);
  });
});

describe("Post image compression helpers", () => {
  it("scales large photos proportionally to fit max dimension without upscaling small ones", () => {
    assert.deepEqual(computeFitDimensions(4032, 3024, 1440), { width: 1440, height: 1080 });
    assert.deepEqual(computeFitDimensions(3024, 4032, 1440), { width: 1080, height: 1440 });
    assert.deepEqual(computeFitDimensions(800, 600, 1440), { width: 800, height: 600 });
    assert.equal(formatFileSize(512), "512 B");
    assert.equal(formatFileSize(245_760), "240 KB");
    assert.equal(formatFileSize(1_572_864), "1.5 MB");
  });
});

describe("Space owner allowlist & fail-closed security", () => {
  let server: http.Server;
  let store: BanyanStore;
  let baseUrl: string;
  const origEnv = {
    SPACE_OWNER_EMAILS: process.env.SPACE_OWNER_EMAILS,
    SPACE_OWNER_UIDS: process.env.SPACE_OWNER_UIDS,
    K_SERVICE: process.env.K_SERVICE,
    ALLOW_FIRST_USER_OWNER: process.env.ALLOW_FIRST_USER_OWNER,
  };

  before(async () => {
    store = createDrizzleSqliteStore({
      url: ":memory:",
      verifyGoogleToken: async (idToken: string) => {
        if (idToken === "founder-verified") {
          return {
            uid: "uid-founder",
            email: "founder@banyan.test",
            name: "Founder",
            emailVerified: true,
          };
        }
        if (idToken === "founder-unverified") {
          return {
            uid: "uid-spoof",
            email: "founder@banyan.test",
            name: "Spoof",
            emailVerified: false,
          };
        }
        if (idToken === "stranger-google") {
          return {
            uid: "uid-stranger",
            email: "stranger@example.com",
            name: "Stranger",
            emailVerified: true,
          };
        }
        throw new Error("Invalid Google token");
      },
    });
    await store.init();
    const handler = createBanyanApp({ store });
    server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    server.close();
    await store.close();
  });

  it("prevents first-user super-admin takeover and blocks unverified owner email squatting", async () => {
    // 1. Hosted mode without allowlist must fail closed (first user is NOT owner)
    delete process.env.SPACE_OWNER_EMAILS;
    delete process.env.SPACE_OWNER_UIDS;
    process.env.K_SERVICE = "banyan";

    const firstStranger = new CookieClient(baseUrl);
    const firstRes = await firstStranger.rpc<{ profile: { isSpaceOwner: boolean } }>("saveProfile", {
      handle: "first_stranger",
      name: "First Stranger",
      contact: "first@example.com",
      password: "password1234",
    });
    assert.equal(firstRes.status, 200);
    assert.equal(firstRes.data.profile.isSpaceOwner, false);

    // 2. With SPACE_OWNER_EMAILS configured:
    process.env.SPACE_OWNER_EMAILS = "founder@banyan.test";

    // Unverified password signup cannot squat reserved owner email
    const squatter = new CookieClient(baseUrl);
    const squatRes = await squatter.rpc<{ error: string }>("saveProfile", {
      handle: "squatter",
      name: "Squatter",
      contact: "FOUNDER@banyan.test",
      password: "password1234",
    });
    assert.equal(squatRes.status, 403);

    // Existing non-owner cannot switch their contact email to the reserved owner email
    const hijackRes = await firstStranger.rpc<{ error: string }>("saveProfile", {
      handle: "first_stranger",
      name: "First Stranger",
      contact: "founder@banyan.test",
    });
    assert.equal(hijackRes.status, 403);

    // Random verified Google user is NOT owner
    const strangerGoogle = new CookieClient(baseUrl);
    const strangerGoogleRes = await strangerGoogle.rpc<{ profile: { isSpaceOwner: boolean } }>("signInWithGoogle", {
      idToken: "stranger-google",
    });
    assert.equal(strangerGoogleRes.status, 200);
    assert.equal(strangerGoogleRes.data.profile.isSpaceOwner, false);

    // Unverified Google token with owner email is NOT owner
    const unverifiedFounder = new CookieClient(baseUrl);
    const unverifiedRes = await unverifiedFounder.rpc<{ profile: { isSpaceOwner: boolean } }>("signInWithGoogle", {
      idToken: "founder-unverified",
    });
    assert.equal(unverifiedRes.status, 200);
    assert.equal(unverifiedRes.data.profile.isSpaceOwner, false);

    // Verified Google token matching SPACE_OWNER_EMAILS IS owner
    const founder = new CookieClient(baseUrl);
    const founderRes = await founder.rpc<{ profile: { isSpaceOwner: boolean; handle: string } }>("signInWithGoogle", {
      idToken: "founder-verified",
    });
    assert.equal(founderRes.status, 200);
    assert.equal(founderRes.data.profile.isSpaceOwner, true);
  });
});



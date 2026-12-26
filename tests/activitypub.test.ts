import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { createBanyanApp } from "../server/app.js";
import { signHttpRequest } from "../server/activitypub/index.js";
import { createDrizzleSqliteStore } from "../server/store/drizzle-sqlite.js";
import type { BanyanStore } from "../server/store/types.js";

describe("Banyan Level 1 ActivityPub (Followable Boards)", () => {
  let store: BanyanStore;
  let server: http.Server;
  let baseUrl: string;
  const publicOrigin = "https://banyanboards.example";

  // Simulated remote Mastodon/Lemmy follower actor
  const remoteKeys = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const remoteActorId = "https://fedi.example/users/alex";
  const remoteInbox = "https://fedi.example/users/alex/inbox";
  const remoteSharedInbox = "https://fedi.example/inbox";
  const deliveredToRemote: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];

  before(async () => {
    store = createDrizzleSqliteStore({ url: ":memory:" });
    await store.init();

    const mockLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    const mockFetch: typeof fetch = async (input, init) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (target === remoteActorId) {
        return new Response(
          JSON.stringify({
            id: remoteActorId,
            type: "Person",
            preferredUsername: "alex",
            inbox: remoteInbox,
            endpoints: { sharedInbox: remoteSharedInbox },
            publicKey: {
              id: `${remoteActorId}#main-key`,
              owner: remoteActorId,
              publicKeyPem: remoteKeys.publicKey,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/activity+json" } },
        );
      }
      if (target === remoteInbox || target === remoteSharedInbox) {
        const rawHeaders: Record<string, string> = {};
        if (init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)) {
          for (const [k, v] of Object.entries(init.headers)) rawHeaders[k.toLowerCase()] = String(v);
        }
        deliveredToRemote.push({
          url: target,
          headers: rawHeaders,
          body: JSON.parse(String(init?.body || "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      }
      return new Response("Not found", { status: 404 });
    };

    const handler = createBanyanApp({
      store,
      activityPub: {
        publicOrigin,
        fetchFn: mockFetch,
        lookupFn: mockLookup,
      },
    });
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

  it("serves WebFinger, NodeInfo, Group actor JSON-LD, HTML redirect, and Outbox", async () => {
    const wf = await fetch(`${baseUrl}/.well-known/webfinger?resource=acct:technology@banyanboards.example`);
    assert.equal(wf.status, 200);
    const wfJson = (await wf.json()) as { subject: string; links: { rel: string; href: string }[] };
    assert.equal(wfJson.subject, "acct:technology@banyanboards.example");
    assert.equal(wfJson.links[0]?.href, `${publicOrigin}/ap/boards/technology`);

    const ni = await fetch(`${baseUrl}/.well-known/nodeinfo`);
    assert.equal(ni.status, 200);
    const ni2 = await fetch(`${baseUrl}/api/ap/nodeinfo/2.0`);
    assert.equal(ni2.status, 200);
    const ni2Json = (await ni2.json()) as { protocols: string[]; software: { name: string } };
    assert.deepEqual(ni2Json.protocols, ["activitypub"]);
    assert.equal(ni2Json.software.name, "banyan");

    // Browser HTML Accept redirects to human-readable board URL
    const htmlActor = await fetch(`${baseUrl}/ap/boards/technology`, {
      headers: { Accept: "text/html" },
      redirect: "manual",
    });
    assert.equal(htmlActor.status, 302);
    assert.equal(htmlActor.headers.get("location"), `${publicOrigin}/b/technology`);

    // ActivityPub JSON-LD Actor
    const actorRes = await fetch(`${baseUrl}/ap/boards/technology`, {
      headers: { Accept: "application/activity+json" },
    });
    assert.equal(actorRes.status, 200);
    const actor = (await actorRes.json()) as {
      id: string;
      type: string;
      preferredUsername: string;
      publicKey: { id: string; publicKeyPem: string };
    };
    assert.equal(actor.id, `${publicOrigin}/ap/boards/technology`);
    assert.equal(actor.type, "Group");
    assert.equal(actor.preferredUsername, "technology");
    assert.match(actor.publicKey.publicKeyPem, /BEGIN PUBLIC KEY/);

    const outbox = await fetch(`${baseUrl}/ap/boards/technology/outbox`);
    assert.equal(outbox.status, 200);
    const outboxJson = (await outbox.json()) as { type: string; first: string };
    assert.equal(outboxJson.type, "OrderedCollection");
    assert.equal(outboxJson.first, `${publicOrigin}/ap/boards/technology/outbox?page=1`);
  });

  it("verifies HTTP signatures on Follow/Undo and delivers signed Accept + Create Note on new board posts", async () => {
    deliveredToRemote.length = 0;

    // 1. Unsigned Follow must be rejected with 401
    const unsigned = await fetch(`${baseUrl}/ap/boards/technology/inbox`, {
      method: "POST",
      headers: { "Content-Type": "application/activity+json" },
      body: JSON.stringify({
        type: "Follow",
        actor: remoteActorId,
        object: `${publicOrigin}/ap/boards/technology`,
      }),
    });
    assert.equal(unsigned.status, 401);

    // 2. Signed Follow succeeds, increments followers, and delivers signed Accept
    const followBody = JSON.stringify({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://fedi.example/follows/1",
      type: "Follow",
      actor: remoteActorId,
      object: `${publicOrigin}/ap/boards/technology`,
    });
    const inboxUrl = new URL(`${baseUrl}/ap/boards/technology/inbox`);
    const signedFollowHeaders = signHttpRequest({
      method: "POST",
      url: inboxUrl,
      body: followBody,
      keyId: `${remoteActorId}#main-key`,
      privateKeyPem: remoteKeys.privateKey,
    });
    const followRes = await fetch(inboxUrl, {
      method: "POST",
      headers: { "Content-Type": "application/activity+json", ...signedFollowHeaders },
      body: followBody,
    });
    assert.equal(followRes.status, 202);

    const followersRes = await fetch(`${baseUrl}/ap/boards/technology/followers`);
    const followersJson = (await followersRes.json()) as { totalItems: number };
    assert.equal(followersJson.totalItems, 1);

    // Accept activity was delivered to follower's inbox with a signature
    assert.equal(deliveredToRemote.length, 1);
    assert.equal(deliveredToRemote[0]?.url, remoteInbox);
    assert.equal(deliveredToRemote[0]?.body.type, "Accept");
    assert.match(deliveredToRemote[0]?.headers.signature || "", /keyId="https:\/\/banyanboards\.example\/ap\/boards\/technology#main-key"/);

    // 3. Create a user & post in b/technology -> outbound Create/Note delivered to sharedInbox
    const up = await fetch(`${baseUrl}/api/rpc/saveProfile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        handle: "fedi_tester",
        name: "Fedi Tester",
        contact: "fedi@example.com",
        password: "Password12345!",
      }),
    });
    assert.equal(up.status, 200);
    const cookie = (up.headers.get("set-cookie") || "").split(";")[0]!;

    const postRes = await fetch(`${baseUrl}/api/rpc/createThread`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        branchSlug: "technology",
        title: "Hello Fediverse from Banyan #openweb",
        body: "Testing outbound Level 1 ActivityPub delivery.",
      }),
    });
    assert.equal(postRes.status, 200);
    const { id: threadId } = (await postRes.json()) as { id: number };

    // Wait briefly for fire-and-forget delivery promise
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(deliveredToRemote.length, 2);
    assert.equal(deliveredToRemote[1]?.url, remoteSharedInbox);
    assert.equal(deliveredToRemote[1]?.body.type, "Create");
    const deliveredNote = deliveredToRemote[1]?.body.object as { id: string; type: string; url: string };
    assert.equal(deliveredNote.type, "Note");
    assert.equal(deliveredNote.url, `${publicOrigin}/b/technology/thread/${threadId}`);

    // Individual Note endpoint serves the same Note
    const noteRes = await fetch(`${baseUrl}/ap/threads/${threadId}`, {
      headers: { Accept: "application/activity+json" },
    });
    assert.equal(noteRes.status, 200);
    const noteJson = (await noteRes.json()) as { type: string; url: string };
    assert.equal(noteJson.type, "Note");
    assert.equal(noteJson.url, `${publicOrigin}/b/technology/thread/${threadId}`);

    // 4. Signed Undo Follow removes follower cleanly
    const undoBody = JSON.stringify({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://fedi.example/undos/1",
      type: "Undo",
      actor: remoteActorId,
      object: {
        type: "Follow",
        actor: remoteActorId,
        object: `${publicOrigin}/ap/boards/technology`,
      },
    });
    const signedUndoHeaders = signHttpRequest({
      method: "POST",
      url: inboxUrl,
      body: undoBody,
      keyId: `${remoteActorId}#main-key`,
      privateKeyPem: remoteKeys.privateKey,
    });
    const undoRes = await fetch(inboxUrl, {
      method: "POST",
      headers: { "Content-Type": "application/activity+json", ...signedUndoHeaders },
      body: undoBody,
    });
    assert.equal(undoRes.status, 202);

    const followersAfter = (await (await fetch(`${baseUrl}/ap/boards/technology/followers`)).json()) as { totalItems: number };
    assert.equal(followersAfter.totalItems, 0);
  });

  it("honors CANONICAL_ORIGIN for WebFinger behind a reverse proxy", async () => {
    const prevCanonical = process.env.CANONICAL_ORIGIN;
    process.env.CANONICAL_ORIGIN = "https://banyanblogs.com";
    const proxyHandler = createBanyanApp({ store, trustProxy: true });
    const proxyServer = http.createServer((req, res) => {
      void proxyHandler(req, res);
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = proxyServer.address();
      assert(addr && typeof addr !== "string");
      const res = await fetch(
        `http://127.0.0.1:${addr.port}/.well-known/webfinger?resource=acct:technology@banyanblogs.com`,
      );
      assert.equal(res.status, 200);
      const data = (await res.json()) as { subject: string; links: { rel: string; href: string }[] };
      assert.equal(data.subject, "acct:technology@banyanblogs.com");
      assert.equal(data.links[0]?.href, "https://banyanblogs.com/ap/boards/technology");
    } finally {
      proxyServer.close();
      if (prevCanonical === undefined) delete process.env.CANONICAL_ORIGIN;
      else process.env.CANONICAL_ORIGIN = prevCanonical;
    }
  });
});

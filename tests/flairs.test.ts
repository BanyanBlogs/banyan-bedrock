import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Firestore } from "@google-cloud/firestore";
import { createDrizzleSqliteStore } from "../server/store/drizzle-sqlite.js";
import { createFirestoreStore } from "../server/store/firestore.js";
import type { SessionContext } from "../server/store/types.js";
import { MAX_BRANCH_FLAIRS, resolveFlairById, sanitizeBranchFlairs } from "../src/lib/flairs.js";

function createMockFirestore() {
  const data = new Map<string, Map<string, Record<string, unknown>>>();
  const readCounts = new Map<string, number>();

  function getColMap(name: string) {
    let map = data.get(name);
    if (!map) {
      map = new Map();
      data.set(name, map);
    }
    return map;
  }

  function recordReads(name: string, n: number) {
    readCounts.set(name, (readCounts.get(name) ?? 0) + n);
  }

  function cloneVal<T>(v: T): T {
    return structuredClone(v);
  }

  function makeDocRef(colName: string, id: string) {
    return {
      __col: colName,
      id,
      async get() {
        recordReads(colName, 1);
        const doc = getColMap(colName).get(id);
        return {
          id,
          exists: doc !== undefined,
          ref: makeDocRef(colName, id),
          data: () => (doc !== undefined ? cloneVal(doc) : undefined),
        };
      },
      async set(val: Record<string, unknown>, opts?: { merge?: boolean }) {
        const map = getColMap(colName);
        if (opts?.merge && map.has(id)) {
          map.set(id, { ...map.get(id)!, ...cloneVal(val) });
        } else {
          map.set(id, cloneVal(val));
        }
      },
      async update(patch: Record<string, unknown>) {
        const map = getColMap(colName);
        const cur = map.get(id);
        if (!cur) throw new Error(`Doc ${colName}/${id} not found`);
        map.set(id, { ...cur, ...cloneVal(patch) });
      },
      async delete() {
        getColMap(colName).delete(id);
      },
    };
  }

  function makeQuerySnapshot(colName: string, entries: Array<[string, Record<string, unknown>]>) {
    recordReads(colName, Math.max(1, entries.length));
    const docs = entries.map(([id, doc]) => ({
      id,
      exists: true,
      ref: makeDocRef(colName, id),
      data: () => cloneVal(doc),
    }));
    return {
      docs,
      empty: docs.length === 0,
      size: docs.length,
      forEach(cb: (d: (typeof docs)[number]) => void) {
        docs.forEach(cb);
      },
    };
  }

  const db = {
    collection(name: string) {
      return {
        doc(id: string) {
          return makeDocRef(name, id);
        },
        async get() {
          return makeQuerySnapshot(name, [...getColMap(name).entries()]);
        },
        limit(n: number) {
          return {
            async get() {
              return makeQuerySnapshot(name, [...getColMap(name).entries()].slice(0, n));
            },
          };
        },
        where(field: string, op: string, value: unknown) {
          assert.equal(op, "==");
          return {
            async get() {
              const matches = [...getColMap(name).entries()].filter(([, d]) => d[field] === value);
              return makeQuerySnapshot(name, matches);
            },
          };
        },
      };
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: ReturnType<typeof makeDocRef>, val: Record<string, unknown>, opts?: { merge?: boolean }) {
          ops.push(() => ref.set(val, opts));
        },
        update(ref: ReturnType<typeof makeDocRef>, patch: Record<string, unknown>) {
          ops.push(() => ref.update(patch));
        },
        delete(ref: ReturnType<typeof makeDocRef>) {
          ops.push(() => ref.delete());
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
  };

  return {
    db: db as unknown as Firestore,
    readCounts,
    resetReads() {
      readCounts.clear();
    },
  };
}

function makeCtx(): { ctx: SessionContext; token: () => string | null } {
  let sessionToken: string | null = null;
  const ctx: SessionContext = {
    get sessionToken() {
      return sessionToken;
    },
    setSessionCookie(token: string) {
      sessionToken = token;
    },
    clearSessionCookie() {
      sessionToken = null;
    },
  };
  return { ctx, token: () => sessionToken };
}

describe("Community Post Flairs", () => {
  it("sanitizes, deduplicates, and caps branch flairs cleanly", () => {
    const raw = [
      { id: "", label: "  News  ", color: "#2563EB" },
      { id: "", label: "News", color: "not-a-color" },
      { id: "guide", label: "Guide & Tips", color: "#0f766e" },
      { label: "   ", color: "#1e5c3a" },
    ];
    const flairs = sanitizeBranchFlairs(raw);
    assert.equal(flairs.length, 3);
    assert.deepEqual(flairs[0], { id: "news", label: "News", color: "#2563eb" });
    assert.deepEqual(flairs[1], { id: "news-2", label: "News", color: "#1e5c3a" });
    assert.deepEqual(flairs[2], { id: "guide", label: "Guide & Tips", color: "#0f766e" });
    assert.equal(resolveFlairById(flairs, "GUIDE")?.label, "Guide & Tips");
    assert.equal(resolveFlairById(flairs, "missing"), null);

    const tooMany = Array.from({ length: 25 }, (_, i) => ({ label: `Tag ${i}`, color: "#1e5c3a" }));
    assert.equal(sanitizeBranchFlairs(tooMany).length, MAX_BRANCH_FLAIRS);
  });

  it("supports moderator flair management and thread flair lifecycle in SQLite store", async () => {
    const store = createDrizzleSqliteStore({
      url: ":memory:",
      checkContentSafety: async () => ({
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0,
        internalReason: "",
        publicMessage: "",
      }),
    });
    await store.init();
    try {
      const anon: SessionContext = { profileId: null, sessionTokenHash: null };
      const modUser = await store.actions.saveProfile(
        { handle: "moduser", name: "Mod User", contact: "mod@example.com", password: "Password12345!" },
        anon,
      );
      const memberUser = await store.actions.saveProfile(
        { handle: "member1", name: "Member One", contact: "member1@example.com", password: "Password12345!" },
        anon,
      );
      const mod: SessionContext = { profileId: modUser.profile.id, sessionTokenHash: null };
      const member: SessionContext = { profileId: memberUser.profile.id, sessionTokenHash: null };

      await store.actions.createBranch(
        {
          slug: "coffeeclub",
          name: "Coffee Club",
          description: "Espresso & pour-over chats",
          rules: "Be kind",
          accent: "#1e5c3a",
          flairs: [{ id: "brew", label: "Brew Guide", color: "#0f766e" }],
        },
        mod,
      );

      // Non-mod cannot update board flairs
      await assert.rejects(
        () =>
          store.actions.updateBranch(
            { slug: "coffeeclub", flairs: [{ id: "hack", label: "Hack", color: "#be123c" }] },
            member,
          ),
        /Only this (board|community)'s moderators/,
      );

      // Mod updates flairs
      await store.actions.updateBranch(
        {
          slug: "coffeeclub",
          flairs: [
            { id: "brew", label: "Brew Guide", color: "#0f766e" },
            { id: "gear", label: "Gear Review", color: "#2563eb" },
          ],
        },
        mod,
      );

      const branchRes = await store.actions.getBranch({ slug: "coffeeclub" }, member);
      assert.equal(branchRes.branch?.flairs.length, 2);
      assert.equal(branchRes.branch?.flairs[1]!.label, "Gear Review");

      // Member creates thread with valid flair
      const created = await store.actions.createThread(
        {
          branchSlug: "coffeeclub",
          title: "Dialing in a light roast",
          body: "Grind finer and aim for 1:2.5 ratio.",
          flairId: "brew",
        },
        member,
      );
      const t1 = await store.actions.getThread({ id: created.id }, member);
      assert.deepEqual(t1.thread?.flair, { id: "brew", label: "Brew Guide", color: "#0f766e" });

      // Invalid flairId is safely ignored
      const createdInvalid = await store.actions.createThread(
        {
          branchSlug: "coffeeclub",
          title: "Testing unknown flair",
          body: "Should not crash or attach unknown flair.",
          flairId: "nonexistent",
        },
        member,
      );
      const t2 = await store.actions.getThread({ id: createdInvalid.id }, member);
      assert.equal(t2.thread?.flair, null);

      // Author edits flair to gear, then clears it
      await store.actions.editThread(
        { threadId: created.id, title: "Dialing in a light roast", body: "Updated notes.", flairId: "gear" },
        member,
      );
      assert.equal((await store.actions.getThread({ id: created.id }, member)).thread?.flair?.id, "gear");

      await store.actions.editThread(
        { threadId: created.id, title: "Dialing in a light roast", body: "Updated notes.", flairId: null },
        member,
      );
      assert.equal((await store.actions.getThread({ id: created.id }, member)).thread?.flair, null);

      // Moderator sets and clears flair on member's thread
      await store.actions.setThreadModFlags({ threadId: created.id, flairId: "brew" }, mod);
      assert.equal((await store.actions.getThread({ id: created.id }, member)).thread?.flair?.id, "brew");

      await store.actions.setThreadModFlags({ threadId: created.id, flairId: null }, mod);
      assert.equal((await store.actions.getThread({ id: created.id }, member)).thread?.flair, null);
    } finally {
      await store.close();
    }
  });

  it("updates flairs write-through in Firestore store with zero extra branches reads", async () => {
    const mock = createMockFirestore();
    const store = createFirestoreStore({
      firestore: mock.db,
      checkContentSafety: async () => ({
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0,
        internalReason: "",
        publicMessage: "",
      }),
    });
    await store.init();
    const anon: SessionContext = { profileId: null, sessionTokenHash: null };
    const modUser = await store.actions.saveProfile(
      { handle: "fsmod", name: "FS Mod", contact: "fsmod@example.com", password: "Password12345!" },
      anon,
    );
    const mod: SessionContext = { profileId: modUser.profile.id, sessionTokenHash: null };

    // Warm snapshot cache
    await store.actions.getBranch({ slug: "general" }, mod);
    mock.resetReads();

    // First user on Firestore store is not auto-space-owner unless allowlisted; create a board owned by mod
    await store.actions.createBranch(
      {
        slug: "flairsfs",
        name: "Flairs FS",
        description: "Test board",
        rules: "Be kind",
        accent: "#1e5c3a",
      },
      mod,
    );

    // Owner/mod updates flairs on b/flairsfs
    await store.actions.updateBranch(
      {
        slug: "flairsfs",
        flairs: [
          { id: "discussion", label: "Discussion", color: "#7c3aed" },
          { id: "question", label: "Question", color: "#b45309" },
        ],
      },
      mod,
    );

    const updated = await store.actions.getBranch({ slug: "flairsfs" }, mod);
    assert.equal(updated.branch?.flairs.length, 2);
    assert.equal(updated.branch?.flairs[0]!.label, "Discussion");
    // Write-through cache should not re-scan the branches collection
    assert.equal(mock.readCounts.get("branches") ?? 0, 0);

    const created = await store.actions.createThread(
      {
        branchSlug: "flairsfs",
        title: "First flaired Firestore post",
        body: "Hello from Firestore flairs",
        flairId: "discussion",
      },
      mod,
    );
    const fetched = await store.actions.getThread({ id: created.id }, mod);
    assert.deepEqual(fetched.thread?.flair, { id: "discussion", label: "Discussion", color: "#7c3aed" });

    await store.actions.setThreadModFlags({ threadId: created.id, flairId: "question" }, mod);
    const updatedThread = await store.actions.getThread({ id: created.id }, mod);
    assert.equal(updatedThread.thread?.flair?.id, "question");
  });
});

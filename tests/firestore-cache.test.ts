import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Firestore } from "@google-cloud/firestore";
import { createFirestoreStore } from "../server/store/firestore.js";
import type { SessionContext } from "../server/store/types.js";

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
    async terminate() {},
  };

  const totalReads = () => {
    let sum = 0;
    for (const v of readCounts.values()) sum += v;
    return sum;
  };

  const resetReadCounts = () => readCounts.clear();

  return {
    firestore: db as unknown as Firestore,
    readCounts,
    totalReads,
    resetReadCounts,
  };
}

describe("Firestore per-collection write-through cache", () => {
  it("uses 1-read starter fingerprint check on cold start without reading branches", async () => {
    const mock = createMockFirestore();
    const store1 = createFirestoreStore({
      firestore: mock.firestore,
      checkContentSafety: async () => ({
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0,
        internalReason: "",
        publicMessage: "",
      }),
    });
    await store1.init();
    assert.ok((mock.readCounts.get("branches") ?? 0) >= 1, "first init should inspect branches to seed starters");

    mock.resetReadCounts();

    const store2 = createFirestoreStore({
      firestore: mock.firestore,
      checkContentSafety: async () => ({
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0,
        internalReason: "",
        publicMessage: "",
      }),
    });
    await store2.init();

    assert.equal(mock.readCounts.get("branches") ?? 0, 0, "second init must not re-read branches");
    assert.equal(mock.readCounts.get("rss_feeds") ?? 0, 0, "second init must not re-read rss_feeds");
    assert.equal(mock.readCounts.get("meta"), 2, "second init should read only meta/starters and meta/rss_defaults");
    assert.equal(mock.totalReads(), 2, "cold start check should cost exactly 2 reads total");
  });

  it("never invalidates caches on read-only actions including getChats and rssFeeds.list", async () => {
    const mock = createMockFirestore();
    const store = createFirestoreStore({
      firestore: mock.firestore,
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

    const anonCtx: SessionContext = { profileId: null, sessionTokenHash: null };
    const created = await store.actions.saveProfile(
      {
        handle: "cachetester",
        name: "Cache Tester",
        contact: "cache@example.com",
        password: "Password12345!",
      },
      anonCtx,
    );
    const meCtx: SessionContext = { profileId: created.profile.id, sessionTokenHash: null };

    // Warm all snapshot collections and rss_feeds cache
    await store.actions.bootstrap({}, meCtx);
    await store.rssFeeds.list();

    mock.resetReadCounts();

    // Run every read-only action repeatedly
    await store.actions.bootstrap({}, meCtx);
    await store.actions.getFeed({ scope: "open", sort: "hot", limit: 20 }, meCtx);
    await store.actions.getBranch({ slug: "technology" }, meCtx);
    await store.actions.search({ q: "tech" }, meCtx);
    await store.actions.getInbox({}, meCtx);
    await store.actions.getChats({}, meCtx);
    await store.actions.getModerationHistory({}, meCtx);
    await store.actions.getReports({}, meCtx);
    await store.actions.getModDashboard({}, meCtx);
    await store.rssFeeds.list();

    // Call again to prove none of the read actions invalidated cache
    await store.actions.bootstrap({}, meCtx);
    await store.actions.getChats({}, meCtx);
    await store.actions.getFeed({ scope: "open", sort: "new", limit: 20 }, meCtx);
    await store.rssFeeds.list();

    assert.equal(mock.totalReads(), 0, "read-only actions must cause 0 additional Firestore reads");
  });

  it("never re-reads branches across writes and reflects new/updated boards via write-through cache", async () => {
    const mock = createMockFirestore();
    const store = createFirestoreStore({
      firestore: mock.firestore,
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

    const anonCtx: SessionContext = { profileId: null, sessionTokenHash: null };
    const bootBefore = await store.actions.bootstrap({}, anonCtx);
    assert.ok(bootBefore.branches.length > 0);
    const branchCountBefore = bootBefore.branches.length;

    // Warm remaining caches cleanly
    const branchReadsBeforeWrites = mock.readCounts.get("branches") ?? 0;

    // Create account + join + thread + vote + comment + createBranch + updateBranch
    const user = await store.actions.saveProfile(
      {
        handle: "writer1",
        name: "Writer One",
        contact: "writer1@example.com",
        password: "Password12345!",
      },
      anonCtx,
    );
    const meCtx: SessionContext = { profileId: user.profile.id, sessionTokenHash: null };

    await store.actions.toggleJoin({ slug: "technology" }, meCtx);
    const thread = await store.actions.createThread(
      {
        branchSlug: "technology",
        title: "Write-through test thread",
        body: "Zero branch re-reads expected.",
      },
      meCtx,
    );
    await store.actions.vote({ targetType: "thread", targetId: thread.id, value: 1 }, meCtx);
    await store.actions.createComment(
      { threadId: thread.id, parentId: null, body: "First comment!" },
      meCtx,
    );
    await store.actions.createBranch(
      {
        slug: "freshboard",
        name: "Fresh Board",
        description: "Initial desc",
        rules: "Be nice",
        accent: "#1e5c3a",
      },
      meCtx,
    );
    await store.actions.updateBranch(
      {
        slug: "freshboard",
        description: "Updated desc",
        rules: "Stay kind",
        accent: "#315c7a",
      },
      meCtx,
    );

    const bootAfter = await store.actions.bootstrap({}, meCtx);
    await store.actions.getFeed({ scope: "open", sort: "new", limit: 20 }, meCtx);

    assert.equal(
      mock.readCounts.get("branches") ?? 0,
      branchReadsBeforeWrites,
      "writes and subsequent bootstrap/feed reads must never re-read branches",
    );
    assert.equal(bootAfter.branches.length, branchCountBefore + 1);
    const fresh = bootAfter.branches.find((b) => b.slug === "freshboard");
    assert.ok(fresh, "newly created board should appear immediately in bootstrap");
    assert.equal(fresh.description, "Updated desc");
    assert.equal(fresh.accent, "#315c7a");
    assert.equal(fresh.rules, "Stay kind");
  });
});

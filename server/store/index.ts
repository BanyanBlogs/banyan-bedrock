import { createDrizzleSqliteStore, type DrizzleSqliteOptions } from "./drizzle-sqlite.js";
import { createFirestoreStore, type FirestoreStoreOptions } from "./firestore.js";
import type { BanyanStore } from "./types.js";

export type StoreDriver = "sqlite" | "libsql" | "firestore";

export function createStore(
  options?: { driver?: StoreDriver } & DrizzleSqliteOptions & FirestoreStoreOptions,
): BanyanStore {
  const driver = (options?.driver || process.env.BANYAN_STORE_DRIVER || "sqlite").toLowerCase();
  switch (driver) {
    case "sqlite":
    case "libsql":
      return createDrizzleSqliteStore(options);
    case "firestore":
      return createFirestoreStore(options);
    default:
      throw new Error(`Unsupported BANYAN_STORE_DRIVER: "${driver}". Register a custom BanyanStore in server/store/index.ts.`);
  }
}

export type { BanyanStore } from "./types.js";

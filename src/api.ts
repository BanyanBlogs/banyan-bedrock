import { createHttpApi } from "./api/http-adapter";
import { api as localApi } from "./api/local-adapter";
import type { BanyanApi } from "./api/types";

export type { ApiResponse, BanyanActionName, BanyanApi } from "./api/types";
export { createHttpApi } from "./api/http-adapter";
export { api as localApi } from "./api/local-adapter";

export type ApiMode = "http" | "local";

/**
 * Resolve which backend adapter Banyan uses.
 * - Default ("http"): calls the Node + SQLite (Drizzle) API over /api/rpc/* with HttpOnly sessions.
 * - Set VITE_API_MODE=local to run 100% standalone in browser localStorage with no backend.
 * - Set VITE_API_BASE_URL=https://your-api.example.com to point at any external API implementing BanyanApi.
 */
export const apiMode: ApiMode =
  (import.meta.env?.VITE_API_MODE as string | undefined)?.toLowerCase() === "local" ? "local" : "http";

export function createBanyanApi(mode: ApiMode = apiMode, baseUrl = (import.meta.env?.VITE_API_BASE_URL as string | undefined) || ""): BanyanApi {
  return mode === "local" ? (localApi as unknown as BanyanApi) : createHttpApi(baseUrl);
}

export const api: BanyanApi = createBanyanApi();

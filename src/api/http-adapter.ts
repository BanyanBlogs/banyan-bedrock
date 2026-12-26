import type { BanyanActionName, BanyanApi } from "./types";

const ACTIONS: BanyanActionName[] = [
  "bootstrap",
  "ensureStarterBranches",
  "getFeed",
  "getBranch",
  "getThread",
  "getProfile",
  "getInbox",
  "search",
  "saveProfile",
  "signIn",
  "signInWithGoogle",
  "signOut",
  "deleteAccount",
  "createBranch",
  "updateBranch",
  "toggleJoin",
  "createThread",
  "editThread",
  "openOrCreateRssThread",
  "deleteThread",
  "deleteComment",
  "createComment",
  "editComment",
  "vote",
  "toggleSave",
  "createSaveFolder",
  "deleteSaveFolder",
  "moveSaveToFolder",
  "report",
  "appeal",
  "moderate",
  "getModQueue",
  "getModerationHistory",
  "getReports",
  "resolveReport",
  "setMod",
  "setThreadModFlags",
  "banUser",
  "unbanUser",
  "getModDashboard",
  "getChats",
  "getChatMessages",
  "sendMessage",
  "toggleBlockUser",
  "toggleFollow",
];

export function createHttpApi(baseUrl = ""): BanyanApi {
  const prefix = baseUrl.replace(/\/+$/, "");

  async function rpc<T>(action: BanyanActionName, args: unknown): Promise<T> {
    const res = await fetch(`${prefix}/api/rpc/${action}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data as { error?: string }).error || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return data as T;
  }

  const client = {} as Record<BanyanActionName, (args: unknown) => Promise<unknown>>;
  for (const action of ACTIONS) {
    client[action] = (args: unknown) => rpc(action, args);
  }
  return client as unknown as BanyanApi;
}

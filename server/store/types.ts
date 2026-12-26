import type { BanyanActionName, BanyanApi } from "../../src/api/types.js";

export type SessionContext = {
  profileId: number | null;
  sessionTokenHash: string | null;
  setSessionToken?: (rawToken: string) => void;
  clearSessionToken?: () => void;
};

export type SessionUser = {
  id: number;
  handle: string;
  isSpaceOwner: boolean;
};

export type RssFeedRecord = {
  id: string;
  label: string;
  url: string;
  branchSlug: string;
  createdAt: string;
};

export type ExportedBoard = {
  slug: string;
  name: string;
  description: string;
  threads: {
    id: number;
    title: string;
    body: string;
    authorHandle: string;
    linkUrl: string | null;
    createdAt: string;
  }[];
};

export type BanyanStoreAction<K extends BanyanActionName> = (
  args: Parameters<BanyanApi[K]>[0],
  ctx: SessionContext,
) => ReturnType<BanyanApi[K]>;

export type BanyanStoreActions = {
  [K in BanyanActionName]: BanyanStoreAction<K>;
};

export type ActivityPubActorKey = {
  actorKey: string;
  publicKeyPem: string;
  privateKeyPem: string;
  createdAt: string;
};

export type ActivityPubFollower = {
  boardSlug: string;
  actorId: string;
  inboxUrl: string;
  sharedInboxUrl: string | null;
  createdAt: string;
};

export interface BanyanStore {
  readonly driverName: string;
  init(): Promise<void>;
  close(): Promise<void>;
  resolveSession(rawToken: string): Promise<SessionUser | null>;
  actions: BanyanStoreActions;
  rssFeeds: {
    list(): Promise<RssFeedRecord[]>;
    add(feed: RssFeedRecord): Promise<RssFeedRecord>;
    remove(id: string): Promise<boolean>;
  };
  activityPub: {
    getActorKey(actorKey: string): Promise<ActivityPubActorKey | null>;
    saveActorKey(key: ActivityPubActorKey): Promise<ActivityPubActorKey>;
    listFollowers(boardSlug: string): Promise<ActivityPubFollower[]>;
    addFollower(follower: ActivityPubFollower): Promise<void>;
    removeFollower(boardSlug: string, actorId: string): Promise<boolean>;
    countFollowers(boardSlug: string): Promise<number>;
  };
  getExportedBoards(slug?: string): Promise<Map<string, ExportedBoard>>;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

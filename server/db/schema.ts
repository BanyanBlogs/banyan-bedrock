import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const ts = (name: string) =>
  integer(name, { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date());

export const profiles = sqliteTable("profiles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  handle: text("handle").notNull().unique(),
  name: text("name").notNull(),
  bio: text("bio").notNull().default(""),
  location: text("location").notNull().default(""),
  contact: text("contact").notNull().default(""),
  theme: text("theme").notNull().default("canopy"),
  accent: text("accent").notNull().default("#1e5c3a"),
  pattern: text("pattern").notNull().default("roots"),
  avatarUrl: text("avatar_url"),
  bannerUrl: text("banner_url"),
  hideFromSearch: integer("hide_from_search").notNull().default(1),
  activityVisibility: text("activity_visibility", { enum: ["public", "followers", "private"] })
    .notNull()
    .default("public"),
  dmPolicy: text("dm_policy", { enum: ["everyone", "followers", "none"] })
    .notNull()
    .default("everyone"),
  showOnline: integer("show_online").notNull().default(1),
  isSpaceOwner: integer("is_space_owner").notNull().default(0),
  googleUid: text("google_uid"),
  passwordHash: text("password_hash").notNull(),
  createdAt: ts("created_at"),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(), // SHA-256 hex of raw cookie token
  profileId: integer("profile_id").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: ts("created_at"),
});

export const branches = sqliteTable("branches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  rules: text("rules").notNull().default(""),
  automodRules: text("automod_rules").notNull().default(""),
  flairs: text("flairs").notNull().default("[]"),
  accent: text("accent").notNull().default("#1e5c3a"),
  ownerProfileId: integer("owner_profile_id"),
  isStarter: integer("is_starter").notNull().default(0),
  nsfw: integer("nsfw").notNull().default(0),
  createdAt: ts("created_at"),
});

export const branchMembers = sqliteTable(
  "branch_members",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: integer("branch_id").notNull(),
    profileId: integer("profile_id").notNull(),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("branch_members_unique").on(t.branchId, t.profileId)],
);

export const branchMods = sqliteTable(
  "branch_mods",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: integer("branch_id").notNull(),
    profileId: integer("profile_id").notNull(),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("branch_mods_unique").on(t.branchId, t.profileId)],
);

export const threads = sqliteTable("threads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: integer("branch_id"), // null for direct profile posts
  authorProfileId: integer("author_profile_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  linkUrl: text("link_url"),
  imageUrl: text("image_url"),
  flair: text("flair"),
  nsfw: integer("nsfw").notNull().default(0),
  aiLabeled: integer("ai_labeled").notNull().default(0),
  pinned: integer("pinned").notNull().default(0),
  locked: integer("locked").notNull().default(0),
  lockedReason: text("locked_reason"),
  removedReason: text("removed_reason"),
  removedByProfileId: integer("removed_by_profile_id"),
  removedAt: integer("removed_at", { mode: "timestamp_ms" }),
  createdAt: ts("created_at"),
  editedAt: integer("edited_at", { mode: "timestamp_ms" }),
  lastActivityAt: ts("last_activity_at"),
});

export const comments = sqliteTable("comments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  threadId: integer("thread_id").notNull(),
  parentId: integer("parent_id"),
  authorProfileId: integer("author_profile_id").notNull(),
  body: text("body").notNull(),
  aiLabeled: integer("ai_labeled").notNull().default(0),
  removedReason: text("removed_reason"),
  removedByProfileId: integer("removed_by_profile_id"),
  removedAt: integer("removed_at", { mode: "timestamp_ms" }),
  createdAt: ts("created_at"),
  editedAt: integer("edited_at", { mode: "timestamp_ms" }),
});

export const votes = sqliteTable(
  "votes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    profileId: integer("profile_id").notNull(),
    targetType: text("target_type", { enum: ["thread", "comment"] }).notNull(),
    targetId: integer("target_id").notNull(),
    value: integer("value").notNull(),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("votes_unique").on(t.profileId, t.targetType, t.targetId)],
);

export const saveFolders = sqliteTable(
  "save_folders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    profileId: integer("profile_id").notNull(),
    name: text("name").notNull(),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("save_folders_unique").on(t.profileId, t.name)],
);

export const saves = sqliteTable(
  "saves",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    profileId: integer("profile_id").notNull(),
    threadId: integer("thread_id").notNull(),
    folderId: integer("folder_id"),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("saves_unique").on(t.profileId, t.threadId)],
);

export const bans = sqliteTable(
  "bans",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: integer("branch_id").notNull(),
    profileId: integer("profile_id").notNull(),
    bannedByProfileId: integer("banned_by_profile_id").notNull(),
    reason: text("reason").notNull(),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("bans_unique").on(t.branchId, t.profileId)],
);

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fromProfileId: integer("from_profile_id").notNull(),
  toProfileId: integer("to_profile_id").notNull(),
  body: text("body").notNull(),
  readAt: integer("read_at", { mode: "timestamp_ms" }),
  createdAt: ts("created_at"),
});

export const blocks = sqliteTable(
  "blocks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    blockerProfileId: integer("blocker_profile_id").notNull(),
    blockedProfileId: integer("blocked_profile_id").notNull(),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("blocks_unique").on(t.blockerProfileId, t.blockedProfileId)],
);

export const follows = sqliteTable(
  "follows",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    followerProfileId: integer("follower_profile_id").notNull(),
    followeeProfileId: integer("followee_profile_id").notNull(),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("follows_unique").on(t.followerProfileId, t.followeeProfileId)],
);

export const reports = sqliteTable("reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: integer("branch_id").notNull(),
  reporterProfileId: integer("reporter_profile_id").notNull(),
  targetType: text("target_type", { enum: ["thread", "comment"] }).notNull(),
  targetId: integer("target_id").notNull(),
  kind: text("kind", { enum: ["report", "appeal"] }).notNull().default("report"),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["open", "resolved", "dismissed"] }).notNull().default("open"),
  resolutionNote: text("resolution_note"),
  resolvedByProfileId: integer("resolved_by_profile_id"),
  createdAt: ts("created_at"),
});

export const modLog = sqliteTable("mod_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: integer("branch_id").notNull(),
  actorProfileId: integer("actor_profile_id"),
  action: text("action").notNull(),
  targetType: text("target_type").notNull().default(""),
  targetId: integer("target_id"),
  reason: text("reason").notNull().default(""),
  createdAt: ts("created_at"),
});

export const rssFeeds = sqliteTable("rss_feeds", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  url: text("url").notNull(),
  branchSlug: text("branch_slug").notNull(),
  createdAt: ts("created_at"),
});

export const apKeys = sqliteTable("ap_keys", {
  actorKey: text("actor_key").primaryKey(),
  publicKeyPem: text("public_key_pem").notNull(),
  privateKeyPem: text("private_key_pem").notNull(),
  createdAt: ts("created_at"),
});

export const apFollowers = sqliteTable(
  "ap_followers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardSlug: text("board_slug").notNull(),
    actorId: text("actor_id").notNull(),
    inboxUrl: text("inbox_url").notNull(),
    sharedInboxUrl: text("shared_inbox_url"),
    createdAt: ts("created_at"),
  },
  (t) => [uniqueIndex("ap_followers_unique").on(t.boardSlug, t.actorId)],
);


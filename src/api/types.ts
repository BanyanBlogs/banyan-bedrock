export type ApiResponse<T, K extends keyof T> =
  T[K] extends (...args: never[]) => Promise<infer R> ? R : never;

export type ImageUpload = { dataBase64: string; mimeType: string };

export type ActivityVisibility = "public" | "followers" | "private";
export type DmPolicy = "everyone" | "followers" | "none";

export type ProfileSummary = {
  id: number;
  handle: string;
  name: string;
  bio: string;
  location: string;
  contact: string | null;
  theme: string;
  accent: string;
  pattern: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  hideFromSearch: boolean;
  activityVisibility: ActivityVisibility;
  dmPolicy: DmPolicy;
  showOnline: boolean;
  followerCount: number;
  followingCount: number;
  isSpaceOwner: boolean;
  createdAt: string;
  threadCount: number;
  commentCount: number;
};

export type BranchFlair = {
  id: string;
  label: string;
  color: string;
};

export type BranchSummary = {
  id: number;
  slug: string;
  name: string;
  description: string;
  rules: string;
  automodRules: string;
  flairs: BranchFlair[];
  accent: string;
  isStarter: boolean;
  nsfw: boolean;
  memberCount: number;
  threadCount: number;
  joined: boolean;
  isOwner: boolean;
  isMod: boolean;
  owner: ProfileSummary | null;
  mods: ProfileSummary[];
  createdAt: string;
};

export type ThreadSummary = {
  id: number;
  title: string;
  body: string;
  linkUrl: string | null;
  imageUrl: string | null;
  flair: BranchFlair | null;
  nsfw: boolean;
  aiLabeled: boolean;
  pinned: boolean;
  locked: boolean;
  lockedReason: string | null;
  isProfilePost: boolean;
  score: number;
  myVote: number;
  commentCount: number;
  saved: boolean;
  savedFolderId: number | null;
  removedReason: string | null;
  removedBy: string | null;
  author: ProfileSummary;
  branchSlug: string;
  branchName: string;
  branchAccent: string;
  hashtags: string[];
  createdAt: string;
  editedAt: string | null;
  lastActivityAt: string;
  rankReason?: string;
  rankSignals?: string[];
};

export type CommentSummary = {
  id: number;
  threadId: number;
  parentId: number | null;
  body: string;
  aiLabeled: boolean;
  score: number;
  myVote: number;
  removedReason: string | null;
  removedBy: string | null;
  author: ProfileSummary;
  createdAt: string;
  editedAt: string | null;
};

export type ReportSummary = {
  id: number;
  kind: string;
  targetType: string;
  targetId: number;
  reason: string;
  status: string;
  resolutionNote: string | null;
  reporter: ProfileSummary;
  createdAt: string;
};

export type LogSummary = {
  id: number;
  action: string;
  targetType: string;
  targetId: number | null;
  reason: string;
  actorHandle: string | null;
  createdAt: string;
};

export type SaveFolderSummary = {
  id: number;
  name: string;
  count: number;
};

export type InboxReply = {
  id: number;
  body: string;
  score: number;
  kind: "post" | "comment" | "mention";
  author: ProfileSummary;
  threadId: number;
  threadTitle: string;
  branchSlug: string;
  createdAt: string;
};

export type ChatConversation = {
  peer: ProfileSummary;
  lastMessage: { id: number; body: string; fromMe: boolean; createdAt: string };
  unreadCount: number;
  isBlocked: boolean;
};

export type ChatMessage = {
  id: number;
  body: string;
  fromMe: boolean;
  readAt: string | null;
  createdAt: string;
};

export interface BanyanApi {
  bootstrap(args: Record<string, never>): Promise<{
    me: ProfileSummary | null;
    canWrite: boolean;
    isSpaceOwner: boolean;
    branches: BranchSummary[];
    totalThreads: number;
    totalProfiles: number;
  }>;
  ensureStarterBranches(args: Record<string, never>): Promise<{ created: number }>;
  getFeed(args: {
    scope: "home" | "open" | "branch" | "following" | "for_you";
    sort?: "hot" | "new" | "top" | "active";
    branchSlug?: string;
    hashtag?: string;
    recentBoards?: string[];
    recentTags?: string[];
    limit?: number;
  }): Promise<{ threads: ThreadSummary[]; joinedCount: number }>;
  getBranch(args: { slug: string }): Promise<{ branch: BranchSummary | null; modLog: LogSummary[] }>;
  getThread(args: { id: number }): Promise<{
    thread: ThreadSummary | null;
    comments: CommentSummary[];
    branch: BranchSummary | null;
  }>;
  getProfile(args: { handle: string }): Promise<{
    profile: ProfileSummary | null;
    isMe: boolean;
    isFollowing: boolean;
    canViewActivity: boolean;
    threads: ThreadSummary[];
    comments: CommentSummary[];
    saved: ThreadSummary[];
    saveFolders: SaveFolderSummary[];
    joinedBranches: BranchSummary[];
  }>;
  getInbox(args: Record<string, never>): Promise<{ hasProfile: boolean; replies: InboxReply[] }>;
  search(args: { q: string }): Promise<{
    branches: BranchSummary[];
    threads: ThreadSummary[];
    people: ProfileSummary[];
    hashtags: { tag: string; count: number }[];
  }>;
  saveProfile(args: {
    handle: string;
    name: string;
    bio?: string;
    location?: string;
    contact?: string;
    theme?: string;
    pattern?: string;
    password?: string;
    hideFromSearch?: boolean;
    activityVisibility?: ActivityVisibility;
    dmPolicy?: DmPolicy;
    showOnline?: boolean;
    avatar?: ImageUpload | null;
    banner?: ImageUpload | null;
  }): Promise<{ profile: ProfileSummary }>;
  signIn(args: { handle: string; password: string }): Promise<{ profile: ProfileSummary }>;
  signInWithGoogle(args: {
    idToken: string;
    handle?: string;
    name?: string;
    importAvatar?: boolean;
  }): Promise<{ profile: ProfileSummary; isNew: boolean }>;
  signOut(args: Record<string, never>): Promise<{ ok: true }>;
  deleteAccount(args: { password: string; deletePosts?: boolean }): Promise<{ ok: true }>;
  createBranch(args: {
    slug: string;
    name: string;
    description?: string;
    rules?: string;
    automodRules?: string;
    flairs?: BranchFlair[];
    accent?: string;
    nsfw?: boolean;
  }): Promise<{ branch: BranchSummary }>;
  updateBranch(args: {
    slug: string;
    description: string;
    rules: string;
    automodRules?: string;
    flairs?: BranchFlair[];
    accent: string;
    nsfw?: boolean;
  }): Promise<{ ok: true }>;
  toggleJoin(args: { slug: string }): Promise<{ joined: boolean }>;
  createThread(args: {
    branchSlug: string;
    title: string;
    body?: string;
    linkUrl?: string;
    flairId?: string | null;
    nsfw?: boolean;
    aiLabeled?: boolean;
    image?: ImageUpload;
  }): Promise<{ id: number }>;
  editThread(args: {
    threadId: number;
    title?: string;
    body?: string;
    linkUrl?: string;
    flairId?: string | null;
    aiLabeled?: boolean;
  }): Promise<{ ok: true }>;
  openOrCreateRssThread(args: {
    branchSlug: string;
    title: string;
    summary?: string;
    linkUrl?: string;
    imageUrl?: string | null;
    feedLabel?: string;
  }): Promise<{ id: number; created: boolean }>;
  deleteThread(args: { threadId: number }): Promise<{ ok: true }>;
  deleteComment(args: { commentId: number }): Promise<{ ok: true }>;
  createComment(args: {
    threadId: number;
    parentId?: number | null;
    body: string;
    aiLabeled?: boolean;
  }): Promise<{ id: number }>;
  editComment(args: {
    commentId: number;
    body: string;
    aiLabeled?: boolean;
  }): Promise<{ ok: true }>;
  vote(args: {
    targetType: "thread" | "comment";
    targetId: number;
    value: 1 | -1;
  }): Promise<{ score: number; myVote: number }>;
  toggleSave(args: { threadId: number }): Promise<{ saved: boolean }>;
  createSaveFolder(args: { name: string }): Promise<{ folder: SaveFolderSummary }>;
  deleteSaveFolder(args: { folderId: number }): Promise<{ ok: true }>;
  moveSaveToFolder(args: { threadId: number; folderId: number | null }): Promise<{ ok: true }>;
  report(args: { targetType: "thread" | "comment"; targetId: number; reason: string }): Promise<{ ok: true }>;
  appeal(args: { targetType: "thread" | "comment"; targetId: number; reason: string }): Promise<{ ok: true }>;
  moderate(args: {
    targetType: "thread" | "comment";
    targetId: number;
    action: "remove" | "restore";
    reason?: string;
  }): Promise<{ ok: true }>;
  getModQueue(args: { slug: string }): Promise<{ reports: ReportSummary[]; isMod: boolean }>;
  getModerationHistory(args: Record<string, never>): Promise<{
    entries: (LogSummary & { branchSlug: string; branchName: string })[];
  }>;
  getReports(args: Record<string, never>): Promise<{
    reports: (ReportSummary & { branchSlug: string })[];
    isMod: boolean;
  }>;
  resolveReport(args: {
    reportId: number;
    status: "resolved" | "dismissed";
    note: string;
  }): Promise<{ ok: true }>;
  setMod(args: { slug: string; handle: string; add: boolean }): Promise<{ ok: true }>;
  setThreadModFlags(args: {
    threadId: number;
    pinned?: boolean;
    locked?: boolean;
    lockedReason?: string;
    nsfw?: boolean;
    flairId?: string | null;
  }): Promise<{ ok: true }>;
  banUser(args: { slug: string; handle: string; reason: string }): Promise<{ ok: true }>;
  unbanUser(args: { slug: string; profileId: number }): Promise<{ ok: true }>;
  getModDashboard(args: Record<string, never>): Promise<{
    isMod: boolean;
    boards: { id: number; slug: string; name: string; accent: string }[];
    reports: (ReportSummary & { branchSlug: string })[];
    bans: {
      id: number;
      branchSlug: string;
      profile: ProfileSummary;
      bannedBy: string | null;
      reason: string;
      createdAt: string;
    }[];
    pinned: ThreadSummary[];
    modLog: (LogSummary & { branchSlug: string })[];
  }>;
  getChats(args: Record<string, never>): Promise<{
    conversations: ChatConversation[];
    totalUnread: number;
    people: ProfileSummary[];
  }>;
  getChatMessages(args: { handle: string }): Promise<{
    peer: ProfileSummary;
    isBlocked: boolean;
    blockedByPeer: boolean;
    messages: ChatMessage[];
  }>;
  sendMessage(args: { handle: string; body: string }): Promise<{ id: number }>;
  toggleBlockUser(args: { handle: string }): Promise<{ blocked: boolean }>;
  toggleFollow(args: { handle: string }): Promise<{ following: boolean }>;
}

export type BanyanActionName = keyof BanyanApi;

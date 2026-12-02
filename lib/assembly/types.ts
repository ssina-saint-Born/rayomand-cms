export type AssemblyAccessLevel = "blocked" | "read" | "standard" | "moderator" | "full";
export type AssemblyContentStatus = "approved" | "pending" | "spam";
export type AssemblyProfileStatus = "active" | "inactive" | "banned";
export type AssemblyTopicType = "normal" | "sticky" | "question";

export const ASSEMBLY_ACCESS_LEVELS: AssemblyAccessLevel[] = ["blocked", "read", "standard", "moderator", "full"];
export const ASSEMBLY_CONTENT_STATUSES: AssemblyContentStatus[] = ["approved", "pending", "spam"];
export const ASSEMBLY_TOPIC_TYPES: AssemblyTopicType[] = ["normal", "sticky", "question"];

export const ASSEMBLY_FORUM_CANS = [
  "view", "view_private", "view_replies", "create_topic", "create_reply", "create_own_reply",
  "edit_topic", "edit_own_topic", "edit_reply", "edit_own_reply", "delete_topic", "delete_own_topic",
  "delete_reply", "delete_own_reply", "tag", "subscribe", "like", "react", "vote", "attach", "moderate",
] as const;
export type AssemblyForumCan = (typeof ASSEMBLY_FORUM_CANS)[number];

export const ASSEMBLY_GROUP_CANS = [
  "manage_forums", "manage_settings", "manage_members", "manage_groups", "moderate_content",
  "view_statistics", "view_members", "view_profiles", "view_avatar", "have_signature",
  "upload_avatar", "upload_cover", "mention", "use_private", "tag", "add_topic_page",
] as const;
export type AssemblyGroupCan = (typeof ASSEMBLY_GROUP_CANS)[number];

export const ACCESS_PRESETS: Record<AssemblyAccessLevel, Record<AssemblyForumCan, boolean>> = {
  blocked: {
    view: false, view_private: false, view_replies: false, create_topic: false, create_reply: false,
    create_own_reply: false, edit_topic: false, edit_own_topic: false, edit_reply: false, edit_own_reply: false,
    delete_topic: false, delete_own_topic: false, delete_reply: false, delete_own_reply: false, tag: false,
    subscribe: false, like: false, react: false, vote: false, attach: false, moderate: false,
  },
  read: {
    view: true, view_private: false, view_replies: true, create_topic: false, create_reply: false,
    create_own_reply: false, edit_topic: false, edit_own_topic: false, edit_reply: false, edit_own_reply: false,
    delete_topic: false, delete_own_topic: false, delete_reply: false, delete_own_reply: false, tag: false,
    subscribe: false, like: false, react: false, vote: false, attach: false, moderate: false,
  },
  standard: {
    view: true, view_private: false, view_replies: true, create_topic: true, create_reply: true,
    create_own_reply: true, edit_topic: false, edit_own_topic: true, edit_reply: false, edit_own_reply: true,
    delete_topic: false, delete_own_topic: true, delete_reply: false, delete_own_reply: true, tag: true,
    subscribe: true, like: true, react: true, vote: true, attach: true, moderate: false,
  },
  moderator: {
    view: true, view_private: true, view_replies: true, create_topic: true, create_reply: true,
    create_own_reply: true, edit_topic: true, edit_own_topic: true, edit_reply: true, edit_own_reply: true,
    delete_topic: true, delete_own_topic: true, delete_reply: true, delete_own_reply: true, tag: true,
    subscribe: true, like: true, react: true, vote: true, attach: true, moderate: true,
  },
  full: {
    view: true, view_private: true, view_replies: true, create_topic: true, create_reply: true,
    create_own_reply: true, edit_topic: true, edit_own_topic: true, edit_reply: true, edit_own_reply: true,
    delete_topic: true, delete_own_topic: true, delete_reply: true, delete_own_reply: true, tag: true,
    subscribe: true, like: true, react: true, vote: true, attach: true, moderate: true,
  },
};

export interface AssemblySettings {
  enabled: boolean;
  topicsPerPage: number;
  postsPerPage: number;
  questionPostsPerPage: number;
  threadedPostsPerPage: number;
  threadedNesting: number;
  searchMaxResults: number;
  editWindowMinutes: number;
  deleteWindowMinutes: number;
  minTitleLength: number;
  minBodyLength: number;
  moderation: boolean;
  guestPosting: boolean;
  memberSitemaps: boolean;
  forumSitemap: boolean;
  topicSitemap: boolean;
  feeds: boolean;
  subscriptions: boolean;
  bookmarks: boolean;
  reactions: boolean;
  mentions: boolean;
  revisions: boolean;
  activity: boolean;
  emailQueue: boolean;
  showOnline: boolean;
  showStatistics: boolean;
  sendSubscriptions: boolean;
  sendMentions: boolean;
  defaultLayout: number;
  currentTheme: string;
  postCooldownSeconds: number;
  guestCooldownSeconds: number;
  maxLinksPerPost: number;
  blockedTerms: string;
  attachmentMaxMb: number;
  attachmentsPerPost: number;
}

export const ASSEMBLY_SETTINGS_DEFAULTS: AssemblySettings = {
  enabled: true,
  topicsPerPage: 10,
  postsPerPage: 15,
  questionPostsPerPage: 15,
  threadedPostsPerPage: 5,
  threadedNesting: 5,
  searchMaxResults: 100,
  editWindowMinutes: 300,
  deleteWindowMinutes: 300,
  minTitleLength: 1,
  minBodyLength: 2,
  moderation: false,
  guestPosting: false,
  memberSitemaps: true,
  forumSitemap: true,
  topicSitemap: true,
  feeds: true,
  subscriptions: true,
  bookmarks: true,
  reactions: true,
  mentions: true,
  revisions: true,
  activity: true,
  emailQueue: true,
  showOnline: true,
  showStatistics: true,
  sendSubscriptions: true,
  sendMentions: true,
  defaultLayout: 1,
  currentTheme: "2026",
  postCooldownSeconds: 30,
  guestCooldownSeconds: 60,
  maxLinksPerPost: 10,
  blockedTerms: "",
  attachmentMaxMb: 20,
  attachmentsPerPost: 5,
};

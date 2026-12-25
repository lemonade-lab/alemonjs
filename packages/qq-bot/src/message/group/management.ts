type Change = { id?: string; timestamp: number; group_openid: string; op_member_openid: string };
type BotChange = Change & { bot_openid: string };
type Scope = 'all' | 'only_mention' | 'mention_and_context';
type Role = 'member' | 'admin' | 'owner';
type Permission = 'remove_member' | 'recall_others_message' | 'at_all_members';
export type AdminPermission = { permission: Permission; group_authorized: boolean };
export type GroupManagementEvents = {
  GROUP_BOT_RECV_SCOPE_CHANGE: BotChange & { recv_msg_setting: Scope; previous_recv_msg_setting: Scope };
  GROUP_BOT_PROACTIVE_MSG_CHANGE: BotChange & { allow_proactive_msg: boolean; previous_allow_proactive_msg: boolean };
  GROUP_MEMBER_ROLE_CHANGE: Change & { member_openid: string; member_role: Role; previous_member_role: Role; admin_permissions?: AdminPermission[] };
  GROUP_BOT_PERMISSION_CHANGE: BotChange & { changes: { permission: Permission; enabled: boolean }[] };
};
export type GroupAnnouncement = {
  content: string;
  publish_time: string;
  pinned: boolean;
  publisher_openid: string;
  publisher_name: string;
  read_count: number;
  images: string[];
  type: 'announcement' | 'instruction';
};

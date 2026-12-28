export type CommandPermission = {
  enabled: boolean;
  scope: 'all' | 'channel' | 'private';
  master: boolean;
  mention: boolean;
  users: string[];
  deniedUsers: string[];
  channels: string[];
  deniedChannels: string[];
  platforms: string[];
  bots: string[];
};

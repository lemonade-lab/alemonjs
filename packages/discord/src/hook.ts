import { createEventValue, EventKeys, useClient as createUseClient, Events } from 'alemonjs';
import { DCAPI as API } from './sdk/api';
import { MESSAGE_CREATE_TYPE } from './sdk/message/MESSAGE_CREATE';
import { INTERACTION_CREATE_TYPE } from './sdk/message/INTERACTION_CREATE';

type MAP = Partial<Record<EventKeys, unknown>> & {
  'message.create': MESSAGE_CREATE_TYPE;
  'private.message.create': MESSAGE_CREATE_TYPE;
  'interaction.create': INTERACTION_CREATE_TYPE;
  'private.interaction.create': INTERACTION_CREATE_TYPE;
  'message.update': undefined;
  'message.delete': undefined;
  'message.reaction.add': undefined;
  'message.reaction.remove': undefined;
  'channel.create': undefined;
  'channel.delete': undefined;
  'guild.join': undefined;
  'guild.exit': undefined;
  'member.add': undefined;
  'member.remove': undefined;
  'private.message.update': undefined;
  'private.message.delete': undefined;
  'message.pin': undefined;
  'channel.update': undefined;
  'guild.update': undefined;
  'member.ban': undefined;
  'member.unban': undefined;
  'member.update': undefined;
  'notice.create': undefined;
  'private.friend.add': undefined;
  'private.friend.remove': undefined;
  'private.guild.add': undefined;
  'private.notice.create': undefined;
};

/**
 * @deprecated 框架已支持useClient，平台的废弃
 * @param event
 * @returns
 */
export const useValue = <T extends EventKeys>(event: Events[T]) => {
  const value = createEventValue<T, MAP>(event as { value: MAP[T] });

  return [value] as const;
};

/**
 *
 * @deprecated 框架已支持useClient，平台的废弃
 * @param event
 * @returns
 */
export const useClient = <T extends EventKeys>(event: Events[T]) => {
  const [client] = createUseClient(event, API);
  const value = createEventValue<T, MAP>(event as { value: MAP[T] });

  return [client, value] as const;
};

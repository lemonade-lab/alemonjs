import { createEventValue, EventKeys, useClient as createUseClient, Events } from 'alemonjs';
import { BubbleAPI as API } from './sdk/api';

type MAP = Partial<Record<EventKeys, unknown>> & {
  'message.create': object;
  'private.message.create': object;
  'interaction.create': object;
  'private.interaction.create': object;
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
 *
 * @param event
 * @returns
 */
export const useValue = <T extends EventKeys>(event: Events[T]) => {
  const value = createEventValue<T, MAP>(event as { value: MAP[T] });

  return [value] as const;
};

/**
 *
 * @param event
 * @returns
 */
export const useClient = <T extends EventKeys>(event: Events[T]) => {
  const [client] = createUseClient(event, API);
  const value = createEventValue<T, MAP>(event as { value: MAP[T] });

  return [client, value] as const;
};

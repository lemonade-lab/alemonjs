import { createEventValue, EventKeys, Events, useClient as createUseClient } from 'alemonjs';
import API from 'node-telegram-bot-api';
import TelegramClient from 'node-telegram-bot-api';

type MAP = Partial<Record<EventKeys, unknown>> & {
  'message.create': TelegramClient.Message;
  'private.message.create': undefined;
  'interaction.create': undefined;
  'private.interaction.create': undefined;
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

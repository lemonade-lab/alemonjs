import { createResult, ResultCode } from 'alemonjs';
import type { MilkyClient } from './sdk/client';
import type { MilkyApiResponse } from './sdk/api';

type Operation = 'request.friend' | 'request.guild' | 'request.guild.invitation';
export async function handleRequest(client: MilkyClient, action: Operation, p: Record<string, any>, event?: Record<string, any>) {
  if (!p?.flag || typeof p.approve !== 'boolean') { return createResult(ResultCode.FailParams, action, null); }
  const isFiltered = p.filtered ?? p.is_filtered ?? false;
  let response: MilkyApiResponse;

  try {
    if (action === 'request.friend') {
      const input = { initiator_uid: p.flag, is_filtered: isFiltered };

      response = await (p.approve ? client.acceptFriendRequest(input) : client.rejectFriendRequest({ ...input, reason: p.reason }));
    } else {
      const groupId = Number(p.guildId ?? p.group_id ?? (event?.value ?? event)?.data?.group_id);
      const sequence = Number(p.flag);

      if (![groupId, sequence].every(n => Number.isSafeInteger(n) && n > 0)) { return createResult(ResultCode.FailParams, action, null); }
      if (action === 'request.guild.invitation') {
        const input = { group_id: groupId, invitation_seq: sequence };

        response = await (p.approve ? client.acceptGroupInvitation(input) : client.rejectGroupInvitation(input));
      } else {
        const notificationType = p.subType === 'invite' ? ('invited_join_request' as const) : ('join_request' as const);
        const input = { group_id: groupId, notification_seq: sequence, notification_type: notificationType, is_filtered: isFiltered };

        response = await (p.approve ? client.acceptGroupRequest(input) : client.rejectGroupRequest({ ...input, reason: p.reason }));
      }
    }
  } catch {
    return createResult(ResultCode.Fail, action, null);
  }
  const ok = response?.retcode === 0 && response.status !== 'failed';

  return createResult(ok ? ResultCode.Ok : ResultCode.Fail, action, ok ? response : null);
}

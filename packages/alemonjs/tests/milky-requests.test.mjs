import test from 'node:test';
import assert from 'node:assert/strict';
import { ResultCode, connectionAccounts } from '../lib/index.js';
import { handleRequest } from '../../milky/lib/requests.js';

test('Milky invitations never use join notifications, and API failures stay failures', async () => {
  const calls = [];
  const client = new Proxy(
    {},
    {
      get: (_, name) => async input => {
        calls.push([name, input]);
        return { retcode: name === 'rejectFriendRequest' ? -1 : 0 };
      }
    }
  );
  const p = { flag: '18', approve: true, guildId: '19', filtered: true };
  const run = (action, overrides = {}) => handleRequest(client, action, { ...p, ...overrides });
  assert.equal((await run('request.guild.invitation')).code, ResultCode.Ok);
  assert.equal((await run('request.guild.invitation', { approve: false })).code, ResultCode.Ok);
  assert.equal((await run('request.guild', { subType: 'invite' })).code, ResultCode.Ok);
  assert.equal((await run('request.friend', { approve: false })).code, ResultCode.Fail);
  assert.equal((await run('request.guild.invitation', { flag: 'invalid' })).code, ResultCode.FailParams);
  assert.deepEqual(
    calls.map(x => x[0]),
    ['acceptGroupInvitation', 'rejectGroupInvitation', 'acceptGroupRequest', 'rejectFriendRequest']
  );
  assert.deepEqual(calls[0][1], { group_id: 19, invitation_seq: 18 });
  assert.equal(calls[2][1].notification_type, 'invited_join_request');
  assert.equal(calls[3][1].is_filtered, true);
  for (const state of ['idle', 'failed', 'connecting', 'ready']) {
    assert.equal(connectionAccounts({ selfId: '42', apiBaseUrl: 'mock', state })[0].ready, state === 'ready');
  }
});

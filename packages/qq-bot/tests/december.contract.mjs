import assert from 'node:assert/strict';
import axios from 'axios';
import { QQBotAPI } from '../lib/sdk/api.js';
import { requestQQ } from '../lib/sdk/instance.js';
import { handleFrameworkAction } from '../lib/framework-actions.js';

const sdk = new QQBotAPI({ app_id: 'local', secret: 'local', access_token: 'old' });
const now = Date.now;
try {
  let time = now();
  Date.now = () => time;
  assert.equal(sdk.getMessageSeq('first'), 1);
  for (let i = 0; i < 1000; i++) sdk.getMessageSeq(String(i));
  time += 3599999;
  assert.equal(sdk.getMessageSeq('first'), 2);
  time++;
  assert.equal(sdk.getMessageSeq('first'), 1);
} finally {
  Date.now = now;
}

const original = axios.defaults.adapter;
const calls = [];
let refreshes = 0;
sdk.getAuthentication = async () => {
  refreshes++;
  await new Promise(resolve => setTimeout(resolve, 10));
  return { access_token: 'new', expires_in: 3600 };
};
try {
  axios.defaults.adapter = async config => {
    const data = JSON.parse(config.data);
    calls.push(data);
    if (config.headers.Authorization === 'QQBot old') throw { response: { data: { err_code: 40011027 } } };
    assert.equal(config.headers.Authorization, 'QQBot new');
    return { data: { id: 'ok' } };
  };
  await Promise.all(['a', 'b'].map(msg_id => sdk.groupOpenMessages('g', { msg_id, msg_type: 0, content: 'test' })));
  assert.equal(refreshes, 1);
  assert.equal(calls.length, 4);
  for (const item of calls.slice(0, 2))
    assert.deepEqual(
      calls.slice(2).find(c => c.msg_id === item.msg_id),
      item
    );
  let attempts = 0;
  axios.defaults.adapter = async config => {
    attempts++;
    if (attempts < 3) return { data: { err_code: 50000001 } };
    return { data: JSON.parse(config.data) };
  };
  const sent = await sdk.usersOpenMessages('u', { msg_id: 'b', msg_type: 0, content: 'test' });
  assert.equal(sent.msg_seq, 2);
  assert.equal(attempts, 3);
} finally {
  axios.defaults.adapter = original;
}

for (const code of [40011028, 40054004, 40034101, 40011036, 40034145, 40034146, 40054013, 40034105, 49999999, 60000000, 429, undefined, 40011027]) {
  let attempts = 0;
  await assert.rejects(
    () =>
      requestQQ(async () => {
        attempts++;
        throw { code };
      }),
    e => e.code === code
  );
  assert.equal(attempts, 1);
}
let failed = 0;
await assert.rejects(
  () =>
    requestQQ(async () => {
      failed++;
      throw { code: 59999999 };
    }),
  e => e.code === 59999999
);
assert.equal(failed, 3);
let refresh = 0;
await assert.rejects(
  () =>
    requestQQ(
      async () => {
        throw { code: 40011027 };
      },
      async () => {
        refresh++;
      }
    ),
  e => e.code === 40011027
);
assert.equal(refresh, 1);

const requests = [];
sdk.groupService = async req => {
  requests.push(req);
  return { id: 'ok' };
};
for (const list of [[], [{}], [{ text: ' ' }], [{ text: '字'.repeat(21) }], Array(4).fill({ text: 'x' })]) {
  await assert.rejects(() => sdk.usersOpenMessages('u', { msg_type: 0, suggest_prompt: list }), /suggestion/i);
}
await assert.rejects(() => sdk.usersOpenMessages('u', { msg_type: 7, suggest_prompt: [{ text: 'no' }] }));
await assert.rejects(() => sdk.streamMessages('u', { input_state: 10, suggest_prompt: [{ text: 'no' }] }));
assert.equal(requests.length, 0);
const { streamId } = sdk.streamOpen({ userOpenId: 'u', msgId: 'stream' });
await sdk.streamUpdate(streamId, 'test');
await sdk.streamComplete(streamId, ['next']);
assert.deepEqual(
  requests.map(r => r.data.input_state),
  [1, 20]
);
assert.deepEqual(requests[1].data.suggest_prompt, [{ text: 'next' }]);
assert.equal(requests[0].data.msg_seq, requests[1].data.msg_seq);
assert.equal(requests[1].data.stream_msg_id, 'ok');
await sdk.groupsAnnounces('g');
assert.deepEqual(requests.at(-1).params, { cursor: '', limit: 10 });
for (const [code, reason] of [
  [40064004, 'expired'],
  [40064007, 'disabled'],
  [40064008, 'not_authorized'],
  [40064009, 'recalled_by_other'],
  [40064010, 'recalled_by_bot']
]) {
  sdk.groupService = async () => {
    throw { err_code: code, message: 'original' };
  };
  const [result] = await handleFrameworkAction(
    sdk,
    { action: 'message.delete', payload: { target: { scope: 'group', targetId: 'g' }, MessageId: 'id' } },
    'local'
  );
  assert.deepEqual(result.data, { err_code: code, message: 'original', reason });
}
console.log('Verified reply TTL, concurrent refresh, bounded retries, suggestions, stream completion, announcements and recall errors.');

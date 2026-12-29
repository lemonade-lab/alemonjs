import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const directory = mkdtempSync(join(tmpdir(), 'qq-md-buttons-'));
process.env.CFG_PATH = join(directory, 'config.yaml');
const { Format, getConfig } = await import('alemonjs');
const { createMarkdownText } = await import('../lib/format.js');
const { GROUP_AT_MESSAGE_CREATE, C2C_MESSAGE_CREATE, MESSAGE_CREATE, DIRECT_MESSAGE_CREATE } = await import('../lib/sends.js');
getConfig().saveValue({});
const button = Format.createMarkdown().addButton('领取奖励', { data: '/reward', autoEnter: true });
const quote = Format.createMarkdown().addBlockquote(Format.createMarkdown().addBlockquote(button));
assert.equal(createMarkdownText(button.value.value, 'c2c'), '<qqbot-cmd-enter text="/reward" />');
assert.equal(createMarkdownText(button.value.value), '<qqbot-cmd-input text="%2Freward" show="%E9%A2%86%E5%8F%96%E5%A5%96%E5%8A%B1" />');
assert.match(createMarkdownText(quote.value.value, 'c2c'), /qqbot-cmd-enter text="\/reward" \/>/);
const calls = [];
const record = kind => async (_id, body) => {
  const content = body.markdown?.content ?? '';
  // 模拟平台拒绝本次报告的两种非法请求。
  if (kind !== 'c2c') assert.doesNotMatch(content, /qqbot-cmd-enter/);
  for (const tag of content.matchAll(/<qqbot-cmd-enter\b([^>]+)\/>/g)) {
    assert.match(tag[1], /^ text="[^"]*" $/);
  }
  calls.push({ kind, body });
  return { id: 'sent' };
};
const client = {
  groupOpenMessages: record('group'),
  usersOpenMessages: record('c2c'),
  channelsMessages: record('guild'),
  dmsMessages: record('guild-direct')
};
const event = { ChannelId: 'group', UserId: 'user', MessageId: 'message' };
for (const [send, kind] of [
  [GROUP_AT_MESSAGE_CREATE, 'group'],
  [C2C_MESSAGE_CREATE, 'c2c'],
  [MESSAGE_CREATE, 'guild'],
  [DIRECT_MESSAGE_CREATE, 'guild-direct']
]) {
  for (const md of [button, quote]) {
    const result = await send(client, event, Format.create().addText('前文').addMarkdown(md).addText('后文').value);
    assert.equal(result[0].code, 2000, JSON.stringify(result));
    const { body } = calls.at(-1);
    assert.equal(calls.at(-1).kind, kind);
    assert.match(body.markdown.content, /前文/);
    assert.match(body.markdown.content, /后文/);
    assert.match(
      body.markdown.content,
      kind === 'c2c' ? /<qqbot-cmd-enter text="\/reward" \/>/ : /<qqbot-cmd-input text="%2Freward" show="%E9%A2%86%E5%8F%96%E5%A5%96%E5%8A%B1" \/>/
    );
  }
  const input = Format.createMarkdown().addButton('填入', { data: '/input', autoEnter: false });
  await send(client, event, Format.create().addMarkdown(input).value);
  assert.equal(calls.at(-1).body.markdown.content, '<qqbot-cmd-input text="%2Finput" show="%E5%A1%AB%E5%85%A5" />');
}
const escaped = Format.createMarkdown().addButton('标题"<&', { data: '/say "a" <b>&', autoEnter: true });
assert.equal(createMarkdownText(escaped.value.value, 'c2c'), '<qqbot-cmd-enter text="/say &quot;a&quot; &lt;b&gt;&amp;" />');
assert.equal(createMarkdownText(escaped.value.value, 'group'), '<qqbot-cmd-input text="%2Fsay%20%22a%22%20%3Cb%3E%26" show="%E6%A0%87%E9%A2%98%22%3C%26" />');
// input 的 80 字符边界、中文、转义及 emoji；enter 不受 input 截断规则影响。
for (const [text, expected] of [
  ['a'.repeat(79), 'a'.repeat(79)],
  ['a'.repeat(80), 'a'.repeat(80)],
  ['a'.repeat(81), 'a'.repeat(80)],
  ['中'.repeat(101), '中'.repeat(80)],
  ['a'.repeat(79) + '😀尾部', 'a'.repeat(79)],
  ['a'.repeat(78) + '😀尾部', 'a'.repeat(78) + '😀'],
  ['a'.repeat(79) + '&尾部', 'a'.repeat(79) + '&']
]) {
  const longButton = Format.createMarkdown().addButton('长指令', { data: text, autoEnter: true });
  for (const context of ['group', 'guild']) {
    assert.equal(
      createMarkdownText(longButton.value.value, context),
      `<qqbot-cmd-input text="${encodeURIComponent(expected)}" show="%E9%95%BF%E6%8C%87%E4%BB%A4" />`
    );
  }
  const manualInput = Format.createMarkdown().addButton('长指令', { data: text });
  assert.equal(
    createMarkdownText(manualInput.value.value, 'c2c'),
    `<qqbot-cmd-input text="${encodeURIComponent(expected)}" show="%E9%95%BF%E6%8C%87%E4%BB%A4" />`
  );
  assert.equal(createMarkdownText(longButton.value.value, 'c2c'), `<qqbot-cmd-enter text="${text.replace(/&/g, '&amp;')}" />`);
  await GROUP_AT_MESSAGE_CREATE(client, event, Format.create().addMarkdown(Format.createMarkdown().addBlockquote(longButton)).value);
  assert.ok(calls.at(-1).body.markdown.content.includes(`text="${encodeURIComponent(expected)}"`));
}
const missingData = Format.createMarkdown().addButton('/help', { autoEnter: true });
assert.equal(createMarkdownText(missingData.value.value, 'c2c'), '<qqbot-cmd-enter text="/help" />');
// 键盘 action.enter 是独立能力，群聊仍保留自动发送。
await GROUP_AT_MESSAGE_CREATE(
  client,
  event,
  Format.create()
    .addMarkdown(Format.createMarkdown().addText('选择'))
    .addButtonGroup(Format.createButtonGroup().addButton('领取', '/reward', { autoEnter: true })).value
);
assert.equal(calls.at(-1).body.keyboard.content.rows[0].buttons[0].action.enter, true);
const upload = async (_id, body) => {
  assert.equal(body.file_type, 1);
  assert.equal(body.file_data, Buffer.from('png').toString('base64'));
  return { file_info: 'uploaded' };
};
const mediaClient = { ...client, postRichMediaByGroup: upload, postRichMediaByUser: upload };
const keys = () => Format.createButtonGroup().addButton('查询', '/query', { autoEnter: true });
for (const send of [GROUP_AT_MESSAGE_CREATE, C2C_MESSAGE_CREATE]) {
  for (const [format, type] of [
    [Format.create().addImage(Buffer.from('png')), 7],
    [Format.create().addText('选择'), 0],
    [Format.create().addMarkdown(Format.createMarkdown().addText('选择')), 2]
  ]) {
    const result = await send(mediaClient, event, format.addButtonGroup(keys()).value);
    assert.equal(result[0].code, 2000);
    const { body } = calls.at(-1);
    assert.equal(body.msg_type, type);
    assert.equal(body.keyboard.content.rows[0].buttons[0].action.data, '/query');
    assert.equal(body.media?.file_info, type === 7 ? 'uploaded' : undefined);
    assert.equal(body.content ?? '', type === 0 ? '选择' : '');
    assert.equal(body.markdown?.content?.trim(), type === 2 ? '选择' : undefined);
  }
}
getConfig().saveValue({ 'qq-bot': { markdownToText: true } });
await C2C_MESSAGE_CREATE(client, event, Format.create().addMarkdown(quote).value);
assert.doesNotMatch(calls.at(-1).body.content, /qqbot-cmd/);
assert.match(calls.at(-1).body.content, /领取奖励/);
await GROUP_AT_MESSAGE_CREATE(mediaClient, event, Format.create().addImage(Buffer.from('png')).addButtonGroup(keys()).value);
assert.equal(calls.at(-1).body.keyboard, undefined);
assert.match(calls.at(-1).body.content, /查询/);
getConfig().dispose();
rmSync(directory, { recursive: true, force: true });
console.log(
  'Verified C2C-only enter with text-only attributes, group/channel input fallback, nested quotes, mixed text, escaping, keyboard compatibility and plain fallback.'
);
process.exit(0);

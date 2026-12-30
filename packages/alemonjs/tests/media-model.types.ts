import { Format, Media, useMedia, useMessage, ResultCode, type MediaResource } from 'alemonjs';
const context = { Platform: 'qq-bot', BotId: 'app', Target: { scope: 'group' as const, targetId: 'g' } };
const source = Media.image({ filePath: '/tmp/chart.png' });
Format.create().addImage(source);
Format.createMarkdown().addImage(source, { width: 800, height: 400 });
// @ts-expect-error A portable source has exactly one source field.
Media.image({ url: 'https://example.com/a.png', data: 'eA==' });
const [media] = useMedia(context);
async function check() {
  const legacy = await media.upload({ type: 'image', data: 'eA==' });
  const oldId: string = legacy.data.fileId;
  const prepared = await media.upload({ type: 'image', filePath: '/tmp/chart.png', usage: 'markdown' });
  if (prepared.code === ResultCode.Ok) {
    const resource: MediaResource = prepared.data;
    const md = Format.createMarkdown().addImage(resource);
    const results = await useMessage(context)[0].send(Format.create().addMarkdown(md).value);
    results[0].media?.resources.forEach(item => console.log(item.id));
    const deletion = await media.delete(resource);
    if (deletion.media?.reason === 'MEDIA_BUSY') return;
  }
  await media.list({ usage: 'markdown', cursor: 'next' });
  const capabilities = await media.capabilities();
  if (capabilities.code === ResultCode.Ok) {
    const native: boolean | undefined = capabilities.data.combinations?.image?.buttonGroup;
    const rows: number | undefined = capabilities.data.combinations?.buttonGroup?.maxRows;
    console.log(native, rows);
  }
  return oldId;
}
void check;
// @ts-expect-error Resource upload does not silently send a message.
media.upload({ type: 'image', data: 'eA==', usage: 'markdown', send: true });

async function deliveryTests() {
  const [message] = useMessage(context);
  const format = Format.create().addImage(source);
  await message.send(format.value);
  await message.send({ format, replyId: 'source-id' });
  const plan = await message.inspect(format.value, { strategy: 'auto' });
  if (plan.supported !== false) {
    const [result] = await message.send({ format, strategy: 'fallback' });
    console.log(result.delivery?.actual, result.media?.reason);
  }
  await message.send({ format, strategy: 'strict' });
  // @ts-expect-error Unknown strategies must not opt the caller into lossy delivery.
  await message.send({ format, strategy: 'silent' });
  const stats = await media.gcStats();
  if (stats.data) {
    const rates: number[] = [stats.data.reuseRate, stats.data.delivery.degradedRate, stats.data.platformQuotaErrorRate];
    console.log(rates);
  }
  const quota = await media.quota({ usage: 'markdown' });
  if (quota.code === ResultCode.Ok) console.log(quota.data.remaining);
}
void deliveryTests;

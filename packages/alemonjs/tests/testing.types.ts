import KoaRouter from '@koa/router';
import { createTestApp, type TestRunResult } from 'alemonjs/testing';
import {
  withEventContext, getCurrentNext, guildCapabilities, type Events,
  useMessage, onResponse, Router, createResult, ResultCode,
  getRuntimeAppKoaRouters, listRuntimeAppKoaRouters, setRuntimeAppKoaRouters
} from 'alemonjs';

const app = createTestApp({ config: { processor: { repeated_user_time: 0 } } });
const event = app.events.groupMessage({ userId: '001', groupId: 'group' });
const handler = onResponse('message.create', async () => {
  await useMessage()[0].send({ content: { text: 'hello' } });
});
app.actions.on('message.send', () => [createResult(ResultCode.Fail, 'denied', null)]);
const result: Promise<TestRunResult> = app.runHandler(handler, event);
void result;
void app.runHandler(onResponse('message.create', [() => true, () => {}]), event);
const router = Router.create({ events: ['message.create'] });
router.use('hello', async () => handler);
void app.mount({ responseRouter: router.define });
const http = new KoaRouter().get('/items/:id', ctx => {
  ctx.body = ctx.params.id;
});
// A plugin may wrap the router or load another copy with different private fields.
const wrapped = { stack: http.stack, routes: () => http.routes(), allowedMethods: () => http.allowedMethods() };
void app.mount({ koaRouter: http });
void app.mount({ koaRouter: [http, wrapped] });
setRuntimeAppKoaRouters('typed', http)[0].post('/add', ctx => { ctx.status = 201; });
getRuntimeAppKoaRouters('typed')[0].get('/items/:id', ctx => { ctx.body = ctx.params.id; });
listRuntimeAppKoaRouters()[0].routers[0].delete('/items/:id', ctx => { ctx.status = 204; });
// @ts-expect-error middleware-only wrappers cannot register routes
getRuntimeAppKoaRouters('typed', true)[0].get('/ping', () => {});
// Event-name-specific overrides reject unsupported event names and invalid targets.
// @ts-expect-error unknown event name
app.events.event('not.an.event');
// @ts-expect-error unsupported destination scope
app.events.groupMessage({}, { Target: { scope: 'invalid', targetId: 'x' } });
void app.dispose();

app.actions.on('message.send', request => {
  const format = request.payload.params.format;
  void format;
  // @ts-expect-error unknown message-send parameter
  void request.payload.params.notReal;
  return [createResult(ResultCode.Ok, 'OK', { id: 'typed' })];
});

// Existing plugins can read both process-wide bootstrap flags.
const bootstrapFlags: (boolean | undefined)[] = [globalThis.__client_loaded, globalThis.__platform_bootstrap_loaded];
void bootstrapFlags;

function checkLegacyContext(event: Events['message.create']) {
  const calls: boolean[][] = [];
  withEventContext(event, (...args) => calls.push(args), () => {
    const result: ReturnType<() => void> = getCurrentNext()?.(true);
    void result;
  });
  const config: NonNullable<Parameters<typeof guildCapabilities>[1]> = { onebot: { version: 12 } };
  const version: number | undefined = config.onebot.version;
  void version;
}
void checkLegacyContext;

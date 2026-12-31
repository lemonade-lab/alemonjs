import { defineChildren, defineRouter, Middleware, MiddlewareTree, Response, ResponseTree, ResponseMiddleware } from 'alemonjs';
import {
  createApiRouter,
  discoverApiFiles,
  type ApiDiscovery,
  createFileRouter,
  createFileRouterFromFiles,
  discoverFiles,
  type FileRouterStore,
  type FileRouterOptions
} from 'alemonjs/router';

defineChildren({
  register: () => createFileRouter(import.meta.url),
  onMounted(store: FileRouterStore) {
    store.response.map(file => file.stateKey);
  }
});

defineChildren({
  async register() {
    const files = discoverFiles(new URL(import.meta.url));

    return {
      ...createFileRouterFromFiles(files.filter(file => file.kind === 'response')),
      responseRouter: defineRouter([])
    };
  }
});

const options = {
  response: ['features', 'commands'],
  middleware: 'guards',
  responsePattern: /^action\.js$/,
  middlewarePattern: /^guard\.js$/
} as const satisfies FileRouterOptions;

defineChildren({ register: () => createFileRouter(import.meta.url, options) });
discoverFiles(new URL(import.meta.url), { response: [], middleware: [] });
new Response().value.map(file => file.stateKey);
new Middleware().value.map(file => file.path);
new MiddlewareTree().value.children.get('main');
new ResponseTree().value.children.get('main');
new ResponseMiddleware().find('main', 'main:response:user').map(file => file.name);

defineChildren({
  register: () => ({ ...createFileRouter(import.meta.url), ...createApiRouter(import.meta.url, { middlewareBoundary: 'entry' }) })
});
const match: ApiDiscovery = discoverApiFiles(import.meta.url, '/user');
if (match.status === 200) {
  match.middlewarePaths.concat(match.modulePath);
}

const manualApi = createApiRouter(import.meta.url, { cache: false, moduleCache: false, brokenMiddlewareLink: 'ignore' }).apiRouter;
manualApi.clearCache();
const { entryDir, available, dispatch } = manualApi;
defineChildren({ register: () => ({ apiRouter: { entryDir, available, dispatch } }) });

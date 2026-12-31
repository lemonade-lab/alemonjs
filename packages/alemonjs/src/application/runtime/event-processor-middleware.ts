import { createFilePhase } from '../file-router/dispatch.js';
import { fileSource, MiddlewareRouter } from './store.js';
import { createRoutePhase } from './event-processor-phase.js';

export const expendMiddleware = createRoutePhase(new MiddlewareRouter(), createFilePhase(fileSource, 'middleware'), true);

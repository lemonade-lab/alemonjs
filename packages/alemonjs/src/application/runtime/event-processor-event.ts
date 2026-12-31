import { createFilePhase } from '../file-router/dispatch.js';
import { fileSource, ResponseRouter } from './store.js';
import { createRoutePhase } from './event-processor-phase.js';

export const expendEvent = createRoutePhase(new ResponseRouter(), createFilePhase(fileSource, 'response'));

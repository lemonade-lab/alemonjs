import { importAppFile } from '../../load-modules/app-import.js';
import { findApiMiddlewares } from '../../../api-router/discovery.js';
import { loadMiddlewares } from '../../../api-router/index.js';

export { runMiddlewares } from '../../../api-router/index.js';

export function collectMiddlewares(routeFile: string, generation?: string) {
  return loadMiddlewares(findApiMiddlewares(routeFile), path => importAppFile(path, generation));
}

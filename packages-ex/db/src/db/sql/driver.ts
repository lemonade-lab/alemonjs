import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const appRequire = createRequire(join(process.cwd(), 'package.json'));

export function driverPath(driver: string) {
  for (const loader of [appRequire, require]) {
    try {
      return loader.resolve(driver);
    } catch {
      continue;
    }
  }
  return undefined;
}

export function loadDriver(driver: string) {
  const path = driverPath(driver);
  if (!path) throw new Error('缺少数据库驱动 ' + driver);
  return require(path);
}

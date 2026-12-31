import { getCachedRegExp } from '../../common/utils.js';
import { testRegExp } from '../../common/regexp.js';

export function matchesEventText(pattern: string | RegExp, text: string): boolean {
  return testRegExp(getCachedRegExp(pattern), text);
}

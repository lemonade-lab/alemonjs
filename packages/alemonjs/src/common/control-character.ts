/** C0 controls (U+0000 through U+001F). */
export function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) < 32) { return true; }
  }

  return false;
}

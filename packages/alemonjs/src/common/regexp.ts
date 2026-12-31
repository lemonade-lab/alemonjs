/** A reused expression must not carry its cursor between file names or messages. */
export function testRegExp(regex: RegExp, text: string): boolean {
  if (!regex.global && !regex.sticky) {
    return regex.test(text);
  }
  const previous = regex.lastIndex;

  try {
    regex.lastIndex = 0;

    return regex.test(text);
  } finally {
    regex.lastIndex = previous;
  }
}

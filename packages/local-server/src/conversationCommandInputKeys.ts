export function hasExactInputKeys(value: object, sortedExpected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

export function unexpectedInputKeys(value: object, allowed: readonly string[]): string[] {
  return Object.keys(value).filter((key) => !allowed.includes(key));
}

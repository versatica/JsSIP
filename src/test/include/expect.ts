/**
 * Fails unless the value is neither undefined nor null, and narrows it for the
 * rest of the test. Jest's own matchers cannot narrow.
 */
export function expectDefined<T>(value: T): asserts value is NonNullable<T> {
	expect(value).not.toBeUndefined();
	expect(value).not.toBeNull();
}

/**
 * Fails if the text did not match the rule, and narrows the result of
 * `grammar.parse()` for the rest of the test.
 */
export function expectParsed<T>(value: T): asserts value is Exclude<T, -1> {
	expect(value).not.toBe(-1);
}

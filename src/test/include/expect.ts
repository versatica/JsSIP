/**
 * Fails unless the value is neither undefined nor null, and narrows it for the
 * rest of the test. Jest's own matchers cannot narrow.
 */
export function expectDefined<T>(value: T): asserts value is NonNullable<T> {
	expect(value).not.toBeUndefined();
	expect(value).not.toBeNull();
}

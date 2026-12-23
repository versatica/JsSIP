/**
 * @module errors
 */

/**
 * A configuration parameter is missing or cannot be used.
 *
 * @example
 * ```ts
 * try {
 *   const ua = new JsSIP.UA({ sockets: socket, uri: 'not a sip uri' });
 * } catch (error) {
 *   if (error instanceof JsSIP.errors.ConfigurationError) {
 *     console.error(error.parameter, error.value);
 *   }
 * }
 * ```
 */
export class ConfigurationError extends Error {
	/**
	 * Name of the parameter at fault.
	 */
	readonly parameter: string;
	/**
	 * Value the application gave for it. `undefined` if it was missing.
	 */
	readonly value: unknown;

	constructor(parameter: string, value?: unknown) {
		super(
			value === undefined
				? `Missing parameter: ${parameter}`
				: `Invalid value ${JSON.stringify(value)} for parameter "${parameter}"`
		);

		this.name = 'ConfigurationError';
		this.parameter = parameter;
		this.value = value;

		captureStackTrace(this, ConfigurationError);
	}
}

/**
 * The object is in no state to do what was asked of it.
 *
 * @example
 * ```ts
 * try {
 *   await session.hold();
 * } catch (error) {
 *   if (error instanceof JsSIP.errors.InvalidStateError) {
 *     console.error(error.message); // 'the call is already on hold'
 *   }
 * }
 * ```
 */
export class InvalidStateError extends Error {
	/**
	 * @param message - Why what was asked for cannot be done now.
	 */
	constructor(message: string) {
		super(message);

		this.name = 'InvalidStateError';

		captureStackTrace(this, InvalidStateError);
	}
}

/**
 * What was asked for is not supported.
 */
export class UnsupportedError extends Error {
	constructor(message: string) {
		super(message);

		this.name = 'UnsupportedError';

		captureStackTrace(this, UnsupportedError);
	}
}

/**
 * Leave the constructor out of the stack, so that it starts at the line that
 * threw. Only V8 has `Error.captureStackTrace()`.
 *
 * @internal
 */
export function captureStackTrace(
	error: Error,
	constructor: new (...args: never) => Error
): void {
	if (Object.hasOwn(Error, 'captureStackTrace')) {
		Error.captureStackTrace(error, constructor);
	}
}

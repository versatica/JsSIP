/**
 * The errors the library throws.
 *
 * @remarks
 * - Reachable as `JsSIP.Exceptions` at runtime.
 *
 * @module Exceptions
 */

/**
 * Error during UA configuration object load.
 *
 * @example
 * ```ts
 * try {
 *   const ua = new JsSIP.UA({ sockets: socket, uri: 'not a sip uri' });
 * } catch (error) {
 *   if (error instanceof JsSIP.Exceptions.ConfigurationError) {
 *     console.error(error.parameter, error.value);
 *   }
 * }
 * ```
 */
export class ConfigurationError extends Error {
	/**
	 * Numeric identifier of this error, so that it can be told apart without
	 * relying on `instanceof`.
	 */
	code = 1;
	/**
	 * Always `CONFIGURATION_ERROR`.
	 */
	override name = 'CONFIGURATION_ERROR';
	/**
	 * Name of the offending configuration parameter.
	 */
	parameter: string;
	/**
	 * Value the application gave for it, `undefined` when it was missing.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	value: any;

	/**
	 * @param parameter - Name of the offending configuration parameter.
	 * @param value - Value the application gave for it, if any.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	constructor(parameter: string, value?: any) {
		super();

		this.parameter = parameter;
		this.value = value;
		this.message = !this.value
			? `Missing parameter: ${this.parameter}`
			: `Invalid value ${JSON.stringify(this.value)} for parameter "${this.parameter}"`;
	}
}

/**
 * The object is in an unappropriate state to execute the given action.
 */
export class InvalidStateError extends Error {
	/**
	 * Numeric identifier of this error, so that it can be told apart without
	 * relying on `instanceof`.
	 */
	code = 2;
	/**
	 * Always `INVALID_STATE_ERROR`.
	 */
	override name = 'INVALID_STATE_ERROR';
	/**
	 * The state the object was in when the operation was requested.
	 */
	status: number;

	/**
	 * @param status - The state the object was in.
	 */
	constructor(status: number) {
		super();

		this.status = status;
		this.message = `Invalid status: ${status}`;
	}
}

/**
 * The requested action is not supported.
 */
export class NotSupportedError extends Error {
	/**
	 * Numeric identifier of this error, so that it can be told apart without
	 * relying on `instanceof`.
	 */
	code = 3;
	/**
	 * Always `NOT_SUPPORTED_ERROR`.
	 */
	override name = 'NOT_SUPPORTED_ERROR';

	/**
	 * @param message - What is not supported.
	 */
	constructor(message: string) {
		super();

		this.message = message;
	}
}

/**
 * The UA is not ready to execute the given action.
 */
export class NotReadyError extends Error {
	/**
	 * Numeric identifier of this error, so that it can be told apart without
	 * relying on `instanceof`.
	 */
	code = 4;
	/**
	 * Always `NOT_READY_ERROR`.
	 */
	override name = 'NOT_READY_ERROR';

	/**
	 * @param message - Why the UA is not ready.
	 */
	constructor(message: string) {
		super();

		this.message = message;
	}
}

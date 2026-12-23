/**
 * @module errors
 */

import type { IncomingResponse } from './SIPMessage.js';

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
 */
export class InvalidStateError extends Error {
	/**
	 * The state the object was in.
	 */
	readonly status: number;

	constructor(status: number) {
		super(`Invalid status: ${status}`);

		this.name = 'InvalidStateError';
		this.status = status;

		captureStackTrace(this, InvalidStateError);
	}
}

/**
 * The peer did not accept a renegotiation of the call.
 *
 * @remarks
 * - Thrown by {@link RTCSession!RTCSession.hold}, {@link
 *   RTCSession!RTCSession.unhold} and {@link
 *   RTCSession!RTCSession.renegotiate}. The call carries on as it was,
 *   unless the peer answered the offer and the answer could not be applied.
 *   Then the call ends, RFC 3261 section 14.1.
 */
export class RenegotiationError extends Error {
	/**
	 * The response that refused the offer. Not given if none arrived, so on
	 * a request timeout and on a transport error.
	 */
	readonly response?: IncomingResponse;
	/**
	 * Whether the peer accepted the offer. It did if the answer it sent
	 * could not be applied, and then the call ends.
	 */
	readonly answered: boolean;

	constructor(response?: IncomingResponse, answered = false) {
		super(
			response
				? `The peer answered ${response.statusCode} ${response.reasonPhrase}`
				: 'The offer got no answer'
		);

		this.name = 'RenegotiationError';
		this.response = response;
		this.answered = answered;

		captureStackTrace(this, RenegotiationError);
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
 */
function captureStackTrace(
	error: Error,
	constructor: new (...args: never) => Error
): void {
	if (Object.hasOwn(Error, 'captureStackTrace')) {
		Error.captureStackTrace(error, constructor);
	}
}

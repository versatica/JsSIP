/**
 * The validated form of what the application configures the UA with.
 *
 * @module Configuration
 */

import {
	CONNECTION_RECOVERY_MAX_INTERVAL_SEC,
	CONNECTION_RECOVERY_MIN_INTERVAL_SEC,
	Method,
	SIP,
} from './constants.js';
import { Credentials } from './Credentials.js';
import { ConfigurationError } from './errors.js';
import * as grammar from './grammar.js';
import { isSocketHandler, type WeightedSocket } from './SocketHandler.js';
import { URI } from './URI.js';
import { createRandomToken, isDecimal, isEmpty, newUUID } from './utils.js';

/**
 * What a UA is configured with, once every parameter has been validated, the
 * ones written as text turned into their SIP types, and the ones the UA works
 * out for itself filled in.
 *
 * @remarks
 * - Only the parameters an application can give. The sockets are not one of
 *   them: the transport is built from them, and {@link loadSockets}
 *   validates them.
 * - Each parameter is described on `UAConfiguration`, the type the
 *   application gives the UA.
 *
 * @internal
 */
export type Configuration = MutableConfiguration & ReadOnlyConfiguration;

/**
 * Parameters a running UA can be told to change, each one through its own
 * accessor on `UA`.
 */
type MutableConfiguration = {
	displayName?: string;
	extraHeaders?: string[];
};

/**
 * Parameters fixed once the UA is configured. {@link load} also seals them
 * at runtime, for applications that are not using TypeScript.
 */
type ReadOnlyConfiguration = Readonly<{
	uri: URI;
	contactUri: URI;
	instanceId: string;
	usePreloadedRoute: boolean;
	sessionTimers: boolean;
	sessionTimersRefreshMethod: string;
	sessionTimersForceRefresher: boolean;
	// In seconds.
	noAnswerTimeout: number;
	register: boolean;
	registerExpires: number;
	registerFromTagTrail: string | (() => string);
	registrarServer: URI;
	connectionRecoveryMaxInterval: number;
	connectionRecoveryMinInterval: number;
	userAgent?: string;
}>;

/**
 * The mutable parameters again, as a value, so that {@link load} can leave
 * exactly those writable. The compiler checks that the two lists match.
 */
const MUTABLE_PARAMETERS: Record<keyof MutableConfiguration, true> = {
	displayName: true,
	extraHeaders: true,
};

/**
 * Turn whatever the application gave into the value a parameter takes, or
 * `undefined` if it cannot be used. Each one validates a single parameter,
 * so a parse is never skipped and never produces something its parameter
 * would not accept.
 */
type Parse<T> = (value: unknown) => T | undefined;

// Anything, as text. What SIP cannot carry is turned down by the grammar
// later on.
const toAnyText: Parse<string> = value => String(value);

const toText: Parse<string> = value =>
	typeof value === 'string' ? value : undefined;

const toBoolean: Parse<boolean> = value =>
	typeof value === 'boolean' ? value : undefined;

const toPositiveNumber: Parse<number> = value => {
	if (!isDecimal(value)) {
		return undefined;
	}

	const number = Number(value);

	return number > 0 ? number : undefined;
};

const toNonNegativeNumber: Parse<number> = value => {
	if (!isDecimal(value)) {
		return undefined;
	}

	const number = Number(value);

	return number >= 0 ? number : undefined;
};

/**
 * A single socket, an array of them, or an array that gives each one a
 * weight. The three forms can be mixed. A socket given on its own weighs
 * `0`.
 */
const toWeightedSockets: Parse<WeightedSocket[]> = value => {
	if (isSocketHandler(value)) {
		return [{ socket: value, weight: 0 }];
	}

	if (!Array.isArray(value) || !value.length) {
		return undefined;
	}

	const sockets: WeightedSocket[] = [];

	for (const socket of value) {
		if (
			Object.prototype.hasOwnProperty.call(socket, 'socket') &&
			isSocketHandler(socket.socket)
		) {
			sockets.push({
				socket: socket.socket,
				weight: toNonNegativeNumber(socket.weight) ?? 0,
			});
		} else if (isSocketHandler(socket)) {
			sockets.push({ socket, weight: 0 });
		}
	}

	return sockets;
};

/**
 * The address of record. It must carry a user part.
 */
const toUri: Parse<URI> = value => {
	const uri = URI.parse(withScheme(value));

	return uri?.user ? uri : undefined;
};

/**
 * The registrar. It is a SIP URI with no user part.
 */
const toRegistrarUri: Parse<URI> = value => {
	const uri = URI.parse(withScheme(value));

	return uri && !uri.user ? uri : undefined;
};

const toContactUri: Parse<URI> = value => {
	if (typeof value !== 'string') {
		return undefined;
	}

	const uri = grammar.parse(value, 'SIP_URI');

	return uri === -1 ? undefined : uri;
};

const toAuthorizationUser: Parse<string> = value => {
	const user = String(value);

	return grammar.parse(`"${user}"`, 'quoted_string') === -1 ? undefined : user;
};

const toInstanceId: Parse<string> = value => {
	let instanceId = String(value);

	if (/^uuid:/i.test(instanceId)) {
		instanceId = instanceId.slice(5);
	}

	return grammar.parse(instanceId, 'uuid') === -1 ? undefined : instanceId;
};

// A number is accepted so that a `0` is usable as a display name.
const toDisplayName: Parse<string> = value =>
	typeof value === 'string' || typeof value === 'number'
		? String(value)
		: undefined;

const toExtraHeaders: Parse<string[]> = value =>
	Array.isArray(value) && value.length
		? value.filter(header => typeof header === 'string')
		: undefined;

const toRefreshMethod: Parse<string> = value => {
	if (typeof value !== 'string') {
		return undefined;
	}

	const method = value.toUpperCase();

	return method === Method.INVITE || method === Method.UPDATE
		? method
		: undefined;
};

const toFromTagTrail: Parse<string | (() => string)> = value =>
	// NOTE: Whether it really takes no argument and returns a string cannot be
	// verified at runtime.
	typeof value === 'function' ? (value as () => string) : String(value);

/**
 * What a URI parameter reads as. The scheme is `sip:` if the application
 * left it out.
 */
function withScheme(value: unknown): string {
	const uri = String(value);

	return /^sip:/i.test(uri) ? uri : `${SIP}:${uri}`;
}

/**
 * The address of record without its user part, parameters and headers.
 * REGISTER requests go there if no registrar is configured.
 */
function registrarOf(uri: URI): URI {
	return new URI(uri.scheme, undefined, uri.host, uri.port);
}

/**
 * Read a parameter the application must provide.
 *
 * @throws
 * - `ConfigurationError` if it is missing or invalid.
 */
function mandatory<T>(
	src: Record<string, unknown>,
	parameter: string,
	parse: Parse<T>
): T {
	if (!Object.prototype.hasOwnProperty.call(src, parameter)) {
		throw new ConfigurationError(parameter);
	}

	return parsed(src[parameter], parameter, parse);
}

/**
 * Read a parameter the application may provide, `undefined` if it gave
 * none, so that whoever asks for it spells out its default.
 *
 * @throws
 * - `ConfigurationError` if it is invalid.
 */
function optional<T>(
	src: Record<string, unknown>,
	parameter: string,
	parse: Parse<T>
): T | undefined {
	const value = src[parameter];

	// `null`, an empty string, an empty array or a NaN all say the same as
	// giving no value at all.
	return isEmpty(value) ? undefined : parsed(value, parameter, parse);
}

/**
 * What a given value parses to.
 *
 * @throws
 * - `ConfigurationError` if the parameter cannot take it.
 */
function parsed<T>(value: unknown, parameter: string, parse: Parse<T>): T {
	const result = parse(value);

	if (result === undefined) {
		throw new ConfigurationError(parameter, value);
	}

	return result;
}

/**
 * Validate what the application configured the UA to authenticate with.
 *
 * @param src - What the application gave to the UA.
 * @param uri - The address of record, whose user part is the username when
 *   none is configured.
 *
 * @throws
 * - `ConfigurationError` if a credential is invalid.
 *
 * @internal
 */
export const loadCredentials = (
	src: Record<string, unknown>,
	uri: URI
): Credentials =>
	new Credentials({
		authorizationUser:
			optional(src, 'authorizationUser', toAuthorizationUser) ?? uri.user,
		password: optional(src, 'password', toAnyText),
		realm: optional(src, 'realm', toAnyText),
		ha1: optional(src, 'ha1', toAnyText),
		authorizationJwt: optional(src, 'authorizationJwt', toText),
	});

/**
 * Validate the sockets the UA is to connect through.
 *
 * @param src - What the application gave to the UA.
 *
 * @throws
 * - `ConfigurationError` if they are missing or invalid.
 *
 * @internal
 */
export const loadSockets = (src: Record<string, unknown>): WeightedSocket[] =>
	mandatory(src, 'sockets', toWeightedSockets);

/**
 * Validate what the application configured and build the configuration of a
 * UA out of it, filling in what the UA works out for itself.
 *
 * @param src - What the application gave to the UA.
 *
 * @throws
 * - `ConfigurationError` if a mandatory parameter is missing or any given
 *   parameter is invalid.
 *
 * @internal
 */
export const load = (src: Record<string, unknown>): Configuration => {
	const uri = mandatory(src, 'uri', toUri);
	const contactUri = optional(src, 'contactUri', toContactUri);
	// The Contact decides the host we announce. Without one, both are built
	// out of a random `.invalid` host name.
	const viaHost = contactUri?.host ?? `${createRandomToken(12)}.invalid`;

	const configuration: Configuration = {
		displayName: optional(src, 'displayName', toDisplayName),
		extraHeaders: optional(src, 'extraHeaders', toExtraHeaders),
		uri,
		contactUri:
			contactUri ??
			new URI(
				'sip',
				createRandomToken(8),
				viaHost,
				undefined,
				new Map([['transport', 'ws']])
			),
		instanceId: optional(src, 'instanceId', toInstanceId) ?? newUUID(),
		usePreloadedRoute: optional(src, 'usePreloadedRoute', toBoolean) ?? false,
		sessionTimers: optional(src, 'sessionTimers', toBoolean) ?? true,
		sessionTimersRefreshMethod:
			optional(src, 'sessionTimersRefreshMethod', toRefreshMethod) ??
			Method.UPDATE,
		sessionTimersForceRefresher:
			optional(src, 'sessionTimersForceRefresher', toBoolean) ?? false,
		noAnswerTimeout: optional(src, 'noAnswerTimeout', toPositiveNumber) ?? 60,
		register: optional(src, 'register', toBoolean) ?? true,
		registerExpires:
			optional(src, 'registerExpires', toNonNegativeNumber) ?? 600,
		registerFromTagTrail:
			optional(src, 'registerFromTagTrail', toFromTagTrail) ?? '',
		registrarServer:
			optional(src, 'registrarServer', toRegistrarUri) ?? registrarOf(uri),
		connectionRecoveryMaxInterval:
			optional(src, 'connectionRecoveryMaxInterval', toPositiveNumber) ??
			CONNECTION_RECOVERY_MAX_INTERVAL_SEC,
		connectionRecoveryMinInterval:
			optional(src, 'connectionRecoveryMinInterval', toPositiveNumber) ??
			CONNECTION_RECOVERY_MIN_INTERVAL_SEC,
		userAgent: optional(src, 'userAgent', toText),
	};

	for (const parameter of Object.keys(configuration)) {
		Object.defineProperty(configuration, parameter, {
			writable: Object.prototype.hasOwnProperty.call(
				MUTABLE_PARAMETERS,
				parameter
			),
			configurable: false,
		});
	}

	return configuration;
};

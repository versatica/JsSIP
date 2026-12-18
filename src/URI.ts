/**
 * The SIP URI, and the types its parameters and headers are held in.
 *
 * @module URI
 */

import { SIP } from './constants';
import * as grammar from './grammar';
import { escapeUser, headerize } from './utils';

/**
 * Scheme of a SIP URI. `sip` and `sips` are the ones SIP defines, but the
 * grammar accepts any other.
 */
export type URIScheme = 'sip' | string;

/**
 * URI parameters, indexed by their lowercased name. A parameter with no
 * value, such as the `lr` of a loose route, is held as `null`.
 *
 * @remarks
 * - A `Map` rather than an object, so that a name the prototype already
 *   defines does not break the lookup.
 */
export type Parameters = Map<string, string | null>;

/**
 * What a {@link URI} takes its parameters as: the {@link Parameters} it
 * holds them in, or the plain object the constructor has always accepted.
 */
export type ParametersInit = Parameters | Record<string, string | null>;

/**
 * URI headers, indexed by their capitalized name. A header may appear
 * several times, hence the array.
 *
 * @remarks
 * - A `Map` rather than an object, for the reason given on
 *   {@link Parameters}.
 */
export type Headers = Map<string, string[]>;

/**
 * What a {@link URI} takes its headers as: the {@link Headers} it holds them
 * in, or the plain object the constructor has always accepted.
 */
export type HeadersInit = Headers | Record<string, string[]>;

/**
 * The entries of either form, so that both can be read the same way.
 *
 * @remarks
 * - Only the own properties of an object are read, so a name that
 *   `Object.prototype` holds is not mistaken for one that was given.
 */
export function entriesOf<T>(
	given: Map<string, T> | Record<string, T> | null | undefined
): [string, T][] {
	if (!given) {
		return [];
	}

	return given instanceof Map ? [...given] : Object.entries(given);
}

/**
 * Represents a SIP URI and provides a set of attributes and methods to
 * retrieve and set the different parts of a URI.
 *
 * It can be represented in its full form, including parameters and headers,
 * and in the AoR form. It can also be cloned, so a second URI can be formed
 * from itself.
 *
 * @example
 * ```ts
 * const uri = new JsSIP.URI('sip', 'alice', 'example.com', 5060);
 *
 * uri.setParam('transport', 'ws');
 *
 * uri.toString(); // 'sip:alice@example.com:5060;transport=ws'
 * uri.toAor(); // 'sip:alice@example.com'
 * ```
 */
export class URI {
	/**
	 * Parse the given string into a {@link URI}.
	 *
	 * @returns `undefined` if the string is not a valid SIP URI.
	 *
	 * @example
	 * ```ts
	 * const uri = JsSIP.URI.parse('sip:alice@example.com');
	 * ```
	 */
	static parse(uri: string): URI | undefined {
		const parsed = grammar.parse(uri, 'SIP_URI') as URI | -1;

		if (parsed !== -1) {
			return parsed;
		} else {
			return undefined;
		}
	}

	#scheme: string;
	#user?: string;
	#host: string;
	#port?: number | null;
	#parameters: Parameters = new Map();
	#headers: Headers = new Map();

	/**
	 * @param scheme - URI scheme, `sip` when not given.
	 * @param user - User part of the URI, if any.
	 * @param host - Host part of the URI. The only mandatory one.
	 * @param port - Port of the URI, if any.
	 * @param parameters - URI parameters, added through {@link URI.setParam}.
	 * @param headers - URI headers, added through {@link URI.setHeader}.
	 *
	 * @throws
	 * - `TypeError` if `host` is not given.
	 */
	constructor(
		scheme: URIScheme | undefined,
		user: string | undefined,
		host: string,
		port?: number | null,
		parameters?: ParametersInit | null,
		headers?: HeadersInit | null
	) {
		// Checks.
		if (!host) {
			throw new TypeError('missing or invalid "host" parameter');
		}

		this.#scheme = scheme || SIP;
		this.#user = user;
		this.#host = host;
		this.#port = port;

		for (const [param, value] of entriesOf(parameters)) {
			this.setParam(param, value);
		}

		for (const [header, value] of entriesOf(headers)) {
			this.setHeader(header, value);
		}
	}

	/**
	 * Scheme of the URI, usually `sip` or `sips`.
	 */
	get scheme(): string {
		return this.#scheme;
	}

	/**
	 * Set the scheme of the URI, lowercasing the given value.
	 */
	set scheme(value: string) {
		this.#scheme = value.toLowerCase();
	}

	/**
	 * User part of the URI, `undefined` when the URI has none.
	 */
	get user(): string | undefined {
		return this.#user;
	}

	/**
	 * Set the user part of the URI, or remove it by giving `undefined`.
	 */
	set user(value: string | undefined) {
		this.#user = value;
	}

	/**
	 * Host part of the URI, either a domain or an IP address.
	 */
	get host(): string {
		return this.#host;
	}

	/**
	 * Set the host part of the URI, lowercasing the given value.
	 */
	set host(value: string) {
		this.#host = value.toLowerCase();
	}

	/**
	 * Port of the URI, `null` when the URI has none.
	 */
	get port(): number | null | undefined {
		return this.#port;
	}

	/**
	 * Set the port of the URI.
	 *
	 * @remarks
	 * - A string is accepted and converted into a number. A value that is not
	 *   a number becomes `null`.
	 */
	set port(value: number | string | null | undefined) {
		this.#port = value === 0 ? value : parseInt(String(value), 10) || null;
	}

	/**
	 * Set the given URI parameter.
	 *
	 * @param key - Parameter name, lowercased.
	 * @param value - Parameter value. A parameter with no value, such as the
	 *   `lr` of a loose route, is set by giving `null` or nothing.
	 *
	 * @example
	 * ```ts
	 * uri.setParam('transport', 'ws');
	 * uri.setParam('lr');
	 * ```
	 */
	setParam(key: string, value?: string | number | null): void {
		if (key) {
			this.#parameters.set(
				key.toLowerCase(),
				typeof value === 'undefined' || value === null ? null : value.toString()
			);
		}
	}

	/**
	 * Get the value of the given URI parameter.
	 *
	 * @returns `null` if the parameter has no value, `undefined` if the URI
	 *   does not have it.
	 */
	getParam(key: string): string | null | undefined {
		if (key) {
			return this.#parameters.get(key.toLowerCase());
		}

		return undefined;
	}

	/**
	 * Whether the URI has the given parameter.
	 *
	 * @returns `undefined` if no parameter name is given.
	 */
	hasParam(key: string): boolean | undefined {
		if (key) {
			return this.#parameters.has(key.toLowerCase());
		}

		return undefined;
	}

	/**
	 * Remove the given URI parameter.
	 *
	 * @returns The value it had, `null` if it had none, `undefined` if the URI
	 *   did not have the parameter.
	 */
	deleteParam(parameter: string): string | null | undefined {
		parameter = parameter.toLowerCase();

		if (this.#parameters.has(parameter)) {
			const value = this.#parameters.get(parameter)!;

			this.#parameters.delete(parameter);

			return value;
		}

		return undefined;
	}

	/**
	 * Remove every URI parameter.
	 */
	clearParams(): void {
		this.#parameters.clear();
	}

	/**
	 * Set the given URI header.
	 *
	 * @param name - Header field name, which gets capitalized as it is written
	 *   in SIP messages.
	 * @param value - A single value or several of them.
	 */
	setHeader(name: string, value: string | string[]): void {
		this.#headers.set(headerize(name), Array.isArray(value) ? value : [value]);
	}

	/**
	 * Get the values of the given URI header.
	 *
	 * @returns `undefined` if the URI does not have it.
	 */
	getHeader(name: string): string[] | undefined {
		if (name) {
			return this.#headers.get(headerize(name));
		}

		return undefined;
	}

	/**
	 * Whether the URI has the given header.
	 *
	 * @returns `undefined` if no header name is given.
	 */
	hasHeader(name: string): boolean | undefined {
		if (name) {
			return this.#headers.has(headerize(name));
		}

		return undefined;
	}

	/**
	 * Remove the given URI header.
	 *
	 * @returns The values it had, `undefined` if the URI did not have the
	 *   header.
	 */
	deleteHeader(header: string): string[] | undefined {
		header = headerize(header);

		const value = this.#headers.get(header);

		this.#headers.delete(header);

		return value;
	}

	/**
	 * Remove every URI header.
	 */
	clearHeaders(): void {
		this.#headers.clear();
	}

	/**
	 * A copy of the URI that shares nothing with it, so that either can be
	 * modified without affecting the other.
	 */
	clone(): URI {
		return new URI(
			this.#scheme,
			this.#user,
			this.#host,
			this.#port,
			new Map(this.#parameters),
			// The values are arrays, so they are copied too.
			new Map([...this.#headers].map(([name, value]) => [name, [...value]]))
		);
	}

	/**
	 * The URI as it is written in a SIP message, with its parameters and
	 * headers.
	 *
	 * @example
	 * ```ts
	 * uri.toString(); // 'sip:alice@example.com:5060;transport=ws'
	 * ```
	 */
	toString(): string {
		const headers = [];

		let uri = `${this.#scheme}:`;

		if (this.#user) {
			uri += `${escapeUser(this.#user)}@`;
		}

		uri += this.toHostPort() + this.toParams();

		for (const [header, values] of this.#headers) {
			for (const value of values) {
				headers.push(`${header}=${value}`);
			}
		}

		if (headers.length > 0) {
			uri += `?${headers.join('&')}`;
		}

		return uri;
	}

	/**
	 * The host of the URI and its port, when it has one.
	 *
	 * @example
	 * ```ts
	 * uri.toHostPort(); // 'example.com:5060'
	 * ```
	 */
	toHostPort(): string {
		if (this.#port || this.#port === 0) {
			return `${this.#host}:${this.#port}`;
		}

		return this.#host;
	}

	/**
	 * The parameters of the URI as they are written in a SIP message, each one
	 * with the semicolon that introduces it, and an empty string when the URI
	 * has none.
	 *
	 * @example
	 * ```ts
	 * uri.toParams(); // ';transport=ws;lr'
	 * ```
	 */
	toParams(): string {
		let params = '';

		for (const [parameter, value] of this.#parameters) {
			params += `;${parameter}`;

			if (value !== null) {
				params += `=${value}`;
			}
		}

		return params;
	}

	/**
	 * The address of record of the URI, so its scheme, user and host without
	 * any parameter nor header.
	 *
	 * @param show_port - Whether to include the port, which is left out by
	 *   default.
	 *
	 * @example
	 * ```ts
	 * uri.toAor(); // 'sip:alice@example.com'
	 * uri.toAor(true); // 'sip:alice@example.com:5060'
	 * ```
	 */
	toAor(show_port?: boolean): string {
		let aor = `${this.#scheme}:`;

		if (this.#user) {
			aor += `${escapeUser(this.#user)}@`;
		}

		aor += this.#host;

		if (show_port && (this.#port || this.#port === 0)) {
			aor += `:${this.#port}`;
		}

		return aor;
	}
}

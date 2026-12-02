import * as Grammar from './Grammar';
import URI = require('./URI');

/**
 * Represents a `name-addr` or an `addr-spec` value as stated in the BNF
 * grammar of [RFC 3261](https://datatracker.ietf.org/doc/html/rfc3261).
 *
 * A `name-addr` value is in the form `"display name" <URI>`. An `addr-spec`
 * value is in the form `URI`.
 *
 * @remarks
 * - Its parameters are those of the header field, not those of the URI. The
 *   latter live in the {@link URI} reachable through
 *   {@link NameAddrHeader.uri}.
 *
 * @example
 * ```ts
 * const uri = new JsSIP.URI('sip', 'alice', 'example.com');
 * const from = new JsSIP.NameAddrHeader(uri, 'Alice');
 *
 * from.setParam('tag', '1928301774');
 *
 * from.toString(); // '"Alice" <sip:alice@example.com>;tag=1928301774'
 * ```
 */
class NameAddrHeader {
	/**
	 * Parse the given string into a {@link NameAddrHeader}.
	 *
	 * @returns `undefined` if the string is not a valid name address header
	 *   field value.
	 *
	 * @example
	 * ```ts
	 * const to = JsSIP.NameAddrHeader.parse('"Bob" <sip:bob@example.com>');
	 * ```
	 */
	static parse(name_addr_header: string): NameAddrHeader | undefined {
		const parsed = Grammar.parse(name_addr_header, 'Name_Addr_Header') as
			| NameAddrHeader
			| -1;

		if (parsed !== -1) {
			return parsed;
		} else {
			return undefined;
		}
	}

	#uri: URI;
	#display_name?: string;
	#parameters: URI.Parameters;

	/**
	 * @param uri - Address the header field points at.
	 * @param display_name - Display name shown before the address, if any.
	 * @param parameters - Header field parameters, added through
	 *   {@link NameAddrHeader.setParam}.
	 *
	 * @throws
	 * - `TypeError` if `uri` is not a {@link URI}.
	 */
	constructor(
		uri: URI,
		display_name?: string,
		parameters?: URI.Parameters | null
	) {
		// Checks.
		if (!uri || !(uri instanceof URI)) {
			throw new TypeError('missing or invalid "uri" parameter');
		}

		// Initialize parameters.
		this.#uri = uri;
		this.#parameters = {};
		this.display_name = display_name;

		for (const param in parameters) {
			if (Object.prototype.hasOwnProperty.call(parameters, param)) {
				this.setParam(param, parameters[param]);
			}
		}
	}

	/**
	 * Address the header field points at.
	 *
	 * @remarks
	 * - Read only, but the {@link URI} itself can be modified.
	 */
	get uri(): URI {
		return this.#uri;
	}

	/**
	 * Display name shown before the address, `undefined` when the header field
	 * has none.
	 */
	get display_name(): string | undefined {
		return this.#display_name;
	}

	/**
	 * Set the display name, or remove it by giving `undefined`.
	 *
	 * @remarks
	 * - A number is accepted and converted into a string.
	 * - It is quoted and escaped by {@link NameAddrHeader.toString}, so it must
	 *   be given unquoted.
	 */
	set display_name(value: string | number | undefined) {
		this.#display_name = value === 0 ? '0' : (value as string | undefined);
	}

	/**
	 * Set the given header field parameter.
	 *
	 * @param key - Parameter name, lowercased.
	 * @param value - Parameter value. A parameter with no value is set by
	 *   giving `null` or nothing.
	 *
	 * @example
	 * ```ts
	 * nameAddrHeader.setParam('tag', '1928301774');
	 * ```
	 */
	setParam(key: string, value?: string | number | null): void {
		if (key) {
			this.#parameters[key.toLowerCase()] =
				typeof value === 'undefined' || value === null
					? null
					: value.toString();
		}
	}

	/**
	 * Get the value of the given header field parameter.
	 *
	 * @returns `null` if the parameter has no value, `undefined` if the header
	 *   field does not have it.
	 */
	getParam(key: string): string | null | undefined {
		if (key) {
			return this.#parameters[key.toLowerCase()];
		}

		return undefined;
	}

	/**
	 * Whether the header field has the given parameter.
	 *
	 * @returns `undefined` if no parameter name is given.
	 */
	hasParam(key: string): boolean | undefined {
		if (key) {
			return (
				(Object.prototype.hasOwnProperty.call(
					this.#parameters,
					key.toLowerCase()
				) &&
					true) ||
				false
			);
		}

		return undefined;
	}

	/**
	 * Remove the given header field parameter.
	 *
	 * @returns The value it had, `null` if it had none, `undefined` if the
	 *   header field did not have the parameter.
	 */
	deleteParam(parameter: string): string | null | undefined {
		parameter = parameter.toLowerCase();
		if (Object.prototype.hasOwnProperty.call(this.#parameters, parameter)) {
			const value = this.#parameters[parameter];

			delete this.#parameters[parameter];

			return value;
		}

		return undefined;
	}

	/**
	 * Remove every header field parameter.
	 */
	clearParams(): void {
		this.#parameters = {};
	}

	/**
	 * A copy of the header field value that shares nothing with it, its
	 * {@link URI} included, so that either can be modified without affecting
	 * the other.
	 */
	clone(): NameAddrHeader {
		return new NameAddrHeader(
			this.#uri.clone(),
			this.#display_name,
			JSON.parse(JSON.stringify(this.#parameters)) as URI.Parameters
		);
	}

	#quote(str: string): string {
		return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
	}

	/**
	 * The header field value as it is written in a SIP message, with the
	 * display name quoted, the address between angle brackets and the
	 * parameters appended.
	 *
	 * @example
	 * ```ts
	 * nameAddrHeader.toString();
	 * // '"Alice" <sip:alice@example.com>;tag=1928301774'
	 * ```
	 */
	toString(): string {
		let body = this.#display_name
			? `"${this.#quote(this.#display_name)}" `
			: '';

		body += `<${this.#uri.toString()}>`;

		for (const parameter in this.#parameters) {
			if (Object.prototype.hasOwnProperty.call(this.#parameters, parameter)) {
				body += `;${parameter}`;

				if (this.#parameters[parameter] !== null) {
					body += `=${this.#parameters[parameter]}`;
				}
			}
		}

		return body;
	}
}

// NOTE: Exported with `export =` because the pegjs generated `Grammar.js` does
// `var NameAddrHeader = require('./NameAddrHeader')` and then
// `new NameAddrHeader(...)`.
export = NameAddrHeader;

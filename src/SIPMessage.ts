import type { EventEmitter } from 'events';

import * as JsSIP_C from './Constants';
import { Logger } from './Logger';
import * as Grammar from './Grammar';
import type { Status as TransactionStatus } from './Transactions';
import type { Transport } from './Transport';
import {
	cloneArray,
	createRandomToken,
	headerize,
	newTag,
	str_utf8_length,
} from './Utils';
import NameAddrHeader = require('./NameAddrHeader');
import URI = require('./URI');

// NOTE: `sdp-transform` ships no type declarations and `@types/sdp-transform`
// is not a dependency of this project, so it is consumed through a `require()`
// narrowed to the single function used here.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sdp_transform = require('sdp-transform') as {
	parse(sdp: string): SDP;
};

const logger = new Logger('SIPMessage');

/**
 * A single media description of a parsed SDP.
 */
export type SDPMediaDescription = {
	/**
	 * Media type, such as `audio` or `video`.
	 */
	type: string;
	/**
	 * Direction attribute of the media description, such as `sendrecv` or
	 * `inactive`. Only set when the media description carries one.
	 */
	direction?: string;
	/**
	 * Every other attribute, as `sdp-transform` returns it.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	[key: string]: any;
};

/**
 * An SDP as returned by `sdp-transform`'s `parse()`.
 */
export type SDP = {
	/**
	 * Media descriptions of the session, one per `m=` line.
	 */
	media: SDPMediaDescription[];
	/**
	 * Direction attribute of the session, only set when the session level
	 * carries one.
	 */
	direction?: string;
	/**
	 * Every other attribute, as `sdp-transform` returns it.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	[key: string]: any;
};

/**
 * A header value as stored by an `OutgoingRequest`.
 *
 * @remarks
 * - It is not just `string` because `Max-Forwards` is stored as the
 *   {@link Constants.MAX_FORWARDS} number.
 */
export type OutgoingHeaderValue = string | number;

/**
 * A header entry as stored by an `IncomingMessage`.
 */
export type IncomingHeader = {
	/**
	 * Value of the header field, as it arrived on the wire.
	 */
	raw: string;
	/**
	 * Parsed value, only set once the header field has been read through
	 * {@link IncomingMessage.parseHeader}.
	 */
	parsed?: Grammar.Grammar;
};

/**
 * Parameters that take priority over the `ua.configuration` ones.
 */
export type OutgoingRequestParams = {
	/**
	 * Sequence number of the CSeq header field. A random one when not given.
	 */
	cseq?: number;
	/**
	 * Value of the Call-ID header field. A random one when not given.
	 */
	call_id?: string;
	/**
	 * Address of the From header field. The one the UA is configured with when
	 * not given.
	 */
	from_uri?: URI;
	/**
	 * Tag parameter of the From header field. A random one when not given.
	 */
	from_tag?: string;
	/**
	 * Display name of the From header field.
	 */
	from_display_name?: string;
	/**
	 * Address of the To header field. The Request-URI when not given.
	 */
	to_uri?: URI;
	/**
	 * Tag parameter of the To header field.
	 */
	to_tag?: string;
	/**
	 * Display name of the To header field.
	 */
	to_display_name?: string;
	/**
	 * Values of the Route header field, in the order they are written.
	 */
	route_set?: OutgoingHeaderValue[];
};

// TODO: The `*Like` types below are structural views of modules that are still
// JavaScript. They are declared here so that this module stays a leaf of the
// TypeScript migration. The real classes satisfy them structurally, so each one
// must be replaced with a plain type import once its module is ported.
//
// Note that importing those modules only for their types does not create a
// runtime require cycle, since type imports are erased.

/**
 * The client transaction an outgoing INVITE is bound to.
 *
 * TODO: Replace with `import type { InviteClientTransaction } from
 * './Transactions'` once `Transactions` is ported to TypeScript.
 *
 * @internal
 */
export interface ClientTransactionLike {
	cancel(reason?: string): void;
}

/**
 * The server transaction an incoming request is bound to.
 *
 * TODO: Replace with the `NonInviteServerTransaction | InviteServerTransaction`
 * union from './Transactions'. Only `state` is typed from there for now, since
 * importing the classes themselves (and not just their types) would create a
 * runtime require cycle.
 *
 * @internal
 */
export interface ServerTransactionLike extends EventEmitter {
	state: TransactionStatus;

	receiveResponse(
		code: number,
		response: string,
		onSuccess?: () => void,
		onFailure?: () => void
	): void;
}

/**
 * The `UA` surface SIP messages depend on.
 *
 * TODO: Replace with `import type { UA } from './UA'` once `UA` is ported to
 * TypeScript. Note that `UA.d.ts` currently declares neither `configuration`
 * nor `transport`, even though `UA` exposes both as public getters, so that
 * gap must be closed first.
 *
 * TODO: The `configuration` shape below is `Config.Configuration` plus the
 * `jssip_id` that `UA` adds, so it can only be replaced once `UA` is ported.
 * Note it is not the `UAConfiguration` input type declared in `UA.d.ts`.
 *
 * @internal
 */
export interface UALike {
	readonly configuration: {
		uri: URI;
		display_name?: string | null;
		jssip_id: string;
		session_timers?: boolean;
		use_preloaded_route?: boolean;
		user_agent?: string | null;
		extra_headers?: string[] | null;
	};
	readonly contact: {
		pub_gruu?: string | null;
		temp_gruu?: string | null;
	};
	readonly transport: Transport;
}

/**
 * Holds a SIP request to be sent.
 */
export class OutgoingRequest {
	/**
	 * The UA that sends the request.
	 */
	ua: UALike;
	/**
	 * Header fields set by the library, indexed by their capitalized name. A
	 * header field may appear several times, hence the array.
	 */
	headers: Record<string, OutgoingHeaderValue[]>;
	/**
	 * Request method, such as `INVITE` or `BYE`.
	 */
	method: string;
	/**
	 * The request target URI.
	 */
	ruri: URI;
	/**
	 * Body of the request, `undefined` when it carries none.
	 */
	body?: string;
	/**
	 * Header fields the application added through the `extraHeaders` option,
	 * each a whole `Name: value` line written as given.
	 */
	extraHeaders: string[];
	/**
	 * Value of the To header field.
	 */
	to: NameAddrHeader;
	/**
	 * Value of the From header field.
	 */
	from: NameAddrHeader;
	/**
	 * Value of the Call-ID header field.
	 */
	call_id: string;
	/**
	 * The CSeq number.
	 */
	cseq: number;

	/**
	 * `declare` makes TypeScript generate no field declaration for
	 * these, so they do not become own properties set to `undefined` on every
	 * instance, which is what `useDefineForClassFields` would otherwise do.
	 * `sdp` is created by `parseSDP()` and `transaction` is assigned by
	 * `Transactions` when the request is sent.
	 */
	declare sdp?: SDP;
	/**
	 * Client transaction the request is sent over, assigned once it is sent.
	 */
	declare transaction?: ClientTransactionLike | null;

	/**
	 * @param method - Request method, such as `INVITE` or `BYE`.
	 * @param ruri - Request-URI, so the address the request is sent to.
	 * @param ua - The UA that sends the request.
	 * @param params - Values that take priority over the ones the UA is
	 *   configured with.
	 * @param extraHeaders - Whole `Name: value` header field lines to add to
	 *   the request.
	 * @param body - Body of the request, if any.
	 *
	 * @throws
	 * - `TypeError` if `method`, `ruri` or `ua` is not given.
	 */
	constructor(
		method: string,
		ruri: URI,
		ua: UALike,
		params?: OutgoingRequestParams | null,
		extraHeaders?: string[] | null,
		body?: string
	) {
		// Mandatory parameters check.
		if (!method || !ruri || !ua) {
			throw new TypeError(
				'missing or invalid "method", "ruri" or "ua" parameter'
			);
		}

		params = params || {};

		this.ua = ua;
		this.headers = {};
		this.method = method;
		this.ruri = ruri;
		this.body = body;
		this.extraHeaders = cloneArray(extraHeaders);

		if (this.ua.configuration.extra_headers) {
			this.extraHeaders = this.extraHeaders.concat(
				this.ua.configuration.extra_headers
			);
		}

		// Fill the Common SIP Request Headers.

		// Route.
		if (params.route_set) {
			this.setHeader('route', params.route_set);
		} else if (ua.configuration.use_preloaded_route) {
			this.setHeader('route', `<${ua.transport.sip_uri};lr>`);
		}

		// Via. Empty header, will be filled by the client transaction.
		this.setHeader('via', '');

		// Max-Forwards.
		this.setHeader('max-forwards', JsSIP_C.MAX_FORWARDS);

		// To
		const to_uri = params.to_uri || ruri;
		const to_params = params.to_tag ? { tag: params.to_tag } : null;
		// NOTE: `NameAddrHeader` tolerates a `null` display name, its setter
		// stores it as is, hence the cast.
		const to_display_name = (
			typeof params.to_display_name !== 'undefined'
				? params.to_display_name
				: null
		) as string | undefined;

		this.to = new NameAddrHeader(to_uri, to_display_name, to_params);
		this.setHeader('to', this.to.toString());

		// From.
		const from_uri = params.from_uri || ua.configuration.uri;
		const from_params = { tag: params.from_tag || newTag() };
		let display_name: string | null;

		if (typeof params.from_display_name !== 'undefined') {
			display_name = params.from_display_name;
		} else if (ua.configuration.display_name) {
			display_name = ua.configuration.display_name;
		} else {
			display_name = null;
		}

		this.from = new NameAddrHeader(
			from_uri,
			display_name as string | undefined,
			from_params
		);
		this.setHeader('from', this.from.toString());

		// Call-ID.
		const call_id =
			params.call_id || ua.configuration.jssip_id + createRandomToken(15);

		this.call_id = call_id;
		this.setHeader('call-id', call_id);

		// CSeq.
		const cseq = params.cseq || Math.floor(Math.random() * 10000);

		this.cseq = cseq;
		this.setHeader('cseq', `${cseq} ${method}`);
	}

	/**
	 * Replace the given header field by the given value.
	 *
	 * @param name - Header field name, which gets capitalized as it is written
	 *   in SIP messages.
	 * @param value - A single value or several of them, one per header field
	 *   line.
	 *
	 * @remarks
	 * - Any header field of the same name previously added through the
	 *   `extraHeaders` option is removed first.
	 */
	setHeader(
		name: string,
		value: OutgoingHeaderValue | OutgoingHeaderValue[]
	): void {
		// Remove the header from extraHeaders if present.
		const regexp = new RegExp(`^\\s*${name}\\s*:`, 'i');

		for (let idx = 0; idx < this.extraHeaders.length; idx++) {
			if (regexp.test(this.extraHeaders[idx]!)) {
				this.extraHeaders.splice(idx, 1);
			}
		}

		this.headers[headerize(name)] = Array.isArray(value) ? value : [value];
	}

	/**
	 * Get the value of the first header field of the given name.
	 *
	 * @returns `undefined` if the request has no such header field.
	 *
	 * @remarks
	 * - Looks in `extraHeaders` too when the library did not set the header
	 *   field itself.
	 */
	getHeader(name: string): OutgoingHeaderValue | undefined {
		const headers = this.headers[headerize(name)];

		if (headers) {
			if (headers[0]) {
				return headers[0];
			}
		} else {
			const regexp = new RegExp(`^\\s*${name}\\s*:`, 'i');

			for (const header of this.extraHeaders) {
				if (regexp.test(header)) {
					return header.substring(header.indexOf(':') + 1).trim();
				}
			}
		}

		return;
	}

	/**
	 * Get the values of every header field of the given name.
	 *
	 * @returns An empty array if the request has no such header field.
	 */
	getHeaders(name: string): OutgoingHeaderValue[] {
		const headers = this.headers[headerize(name)];
		const result: OutgoingHeaderValue[] = [];

		if (headers) {
			for (const header of headers) {
				result.push(header);
			}

			return result;
		} else {
			const regexp = new RegExp(`^\\s*${name}\\s*:`, 'i');

			for (const header of this.extraHeaders) {
				if (regexp.test(header)) {
					result.push(header.substring(header.indexOf(':') + 1).trim());
				}
			}

			return result;
		}
	}

	/**
	 * Whether the request carries a header field of the given name.
	 */
	hasHeader(name: string): boolean {
		if (this.headers[headerize(name)]) {
			return true;
		} else {
			const regexp = new RegExp(`^\\s*${name}\\s*:`, 'i');

			for (const header of this.extraHeaders) {
				if (regexp.test(header)) {
					return true;
				}
			}
		}

		return false;
	}

	/**
	 * Parse the body of the request as a session description and cache the
	 * result in {@link OutgoingRequest.sdp}.
	 *
	 * @param force - Parse again even if the body was already parsed.
	 */
	parseSDP(force?: boolean): SDP {
		if (!force && this.sdp) {
			return this.sdp;
		} else {
			this.sdp = sdp_transform.parse(this.body || '');

			return this.sdp;
		}
	}

	/**
	 * The request as it travels on the wire.
	 */
	toString(): string {
		let msg = `${this.method} ${this.ruri} SIP/2.0\r\n`;

		for (const headerName in this.headers) {
			if (Object.prototype.hasOwnProperty.call(this.headers, headerName)) {
				for (const headerValue of this.headers[headerName]!) {
					msg += `${headerName}: ${headerValue}\r\n`;
				}
			}
		}

		for (const header of this.extraHeaders) {
			msg += `${header.trim()}\r\n`;
		}

		// Supported.
		const supported: string[] = [];

		switch (this.method) {
			case JsSIP_C.REGISTER: {
				supported.push('path', 'gruu');
				break;
			}
			case JsSIP_C.INVITE: {
				if (this.ua.configuration.session_timers) {
					supported.push('timer');
				}
				if (this.ua.contact.pub_gruu || this.ua.contact.temp_gruu) {
					supported.push('gruu');
				}
				supported.push('ice', 'replaces');
				break;
			}
			case JsSIP_C.UPDATE: {
				if (this.ua.configuration.session_timers) {
					supported.push('timer');
				}
				supported.push('ice');
				break;
			}
		}

		supported.push('outbound');

		const userAgent = this.ua.configuration.user_agent || JsSIP_C.USER_AGENT;

		// Allow.
		msg += `Allow: ${JsSIP_C.ALLOWED_METHODS}\r\n`;
		msg += `Supported: ${supported}\r\n`;
		msg += `User-Agent: ${userAgent}\r\n`;

		if (this.body) {
			const length = str_utf8_length(this.body);

			msg += `Content-Length: ${length}\r\n\r\n`;
			msg += this.body;
		} else {
			msg += 'Content-Length: 0\r\n\r\n';
		}

		return msg;
	}

	/**
	 * A copy of the request whose header fields can be modified without
	 * affecting the original.
	 */
	clone(): OutgoingRequest {
		const request = new OutgoingRequest(this.method, this.ruri, this.ua);

		Object.keys(this.headers).forEach(name => {
			request.headers[name] = this.headers[name]!.slice();
		});

		request.body = this.body;
		request.extraHeaders = cloneArray(this.extraHeaders);
		request.to = this.to;
		request.from = this.from;
		request.call_id = this.call_id;
		request.cseq = this.cseq;

		return request;
	}
}

/**
 * Holds the INVITE request that starts an outgoing session, which can be
 * cancelled before it is answered.
 */
export class InitialOutgoingInviteRequest extends OutgoingRequest {
	/**
	 * Unlike in `OutgoingRequest`, declared normally, so every instance
	 * gets it as an own property initialized to `null`.
	 */
	override transaction: ClientTransactionLike | null = null;

	constructor(
		ruri: URI,
		ua: UALike,
		params?: OutgoingRequestParams | null,
		extraHeaders?: string[] | null,
		body?: string
	) {
		super(JsSIP_C.INVITE, ruri, ua, params, extraHeaders, body);
	}

	/**
	 * Cancel the INVITE, so that the session is given up before the peer
	 * answers it.
	 *
	 * @param reason - Value of the Reason header field of the CANCEL.
	 */
	cancel(reason?: string): void {
		this.transaction!.cancel(reason);
	}

	/**
	 * A copy of the request that is bound to the same client transaction.
	 */
	override clone(): InitialOutgoingInviteRequest {
		const request = new InitialOutgoingInviteRequest(this.ruri, this.ua);

		Object.keys(this.headers).forEach(name => {
			request.headers[name] = this.headers[name]!.slice();
		});

		request.body = this.body;
		request.extraHeaders = cloneArray(this.extraHeaders);
		request.to = this.to;
		request.from = this.from;
		request.call_id = this.call_id;
		request.cseq = this.cseq;

		request.transaction = this.transaction;

		return request;
	}
}

/**
 * The header fields of an `IncomingMessage`, indexed by their capitalized
 * name. A header field may appear several times, hence the array.
 */
export type IncomingHeaders = Record<string, IncomingHeader[]>;

/**
 * Everything needed to build an `IncomingMessage`.
 *
 * @remarks
 * - Every member that is optional is so because the corresponding header
 *   field may be missing or unparseable.
 */
export type IncomingMessageParams = {
	/**
	 * The message as it arrived on the wire.
	 */
	data: string;
	/**
	 * Header fields of the message.
	 */
	headers: IncomingHeaders;
	/**
	 * Request method. For a response, the method of the request it answers.
	 */
	method: string;
	/**
	 * Value of the topmost Via header field.
	 */
	via?: Grammar.ViaHeader;
	/**
	 * Branch parameter of the topmost Via header field.
	 */
	via_branch?: string;
	/**
	 * Value of the Call-ID header field.
	 */
	call_id?: string;
	/**
	 * Sequence number of the CSeq header field.
	 */
	cseq?: number;
	/**
	 * Value of the From header field.
	 */
	from: NameAddrHeader;
	/**
	 * Tag parameter of the From header field.
	 *
	 * @remarks
	 * - `null` when the tag parameter is present but valueless (`;tag`),
	 *   `undefined` when it is absent altogether.
	 */
	from_tag?: string | null;
	/**
	 * Value of the To header field.
	 */
	to: NameAddrHeader;
	/**
	 * Tag parameter of the To header field, with the same distinction between
	 * `null` and `undefined` as {@link IncomingMessageParams.from_tag}.
	 */
	to_tag?: string | null;
	/**
	 * Body of the message, an empty string when it carries none.
	 */
	body: string;
	/**
	 * Interval (in seconds) of the Session-Expires header field.
	 */
	session_expires?: number;
	/**
	 * Refresher parameter of the Session-Expires header field.
	 */
	session_expires_refresher?: string;
	/**
	 * Value of the Refer-To header field.
	 */
	refer_to?: Grammar.ReferToHeader;
	/**
	 * Value of the Replaces header field.
	 */
	replaces?: Grammar.ReplacesHeader;
	/**
	 * Value of the Event header field.
	 */
	event?: Grammar.EventHeader;
};

/**
 * Everything needed to build an `IncomingRequest`.
 */
export type IncomingRequestParams = IncomingMessageParams & {
	/**
	 * The UA that received the request.
	 */
	ua: UALike;
	/**
	 * Request-URI, so the address the request was sent to.
	 */
	ruri: URI;
};

/**
 * Everything needed to build an `IncomingResponse`.
 */
export type IncomingResponseParams = IncomingMessageParams & {
	/**
	 * Status code of the response, between 100 and 699.
	 */
	status_code: number;
	/**
	 * Reason phrase of the response, as the peer wrote it.
	 */
	reason_phrase: string;
};

/**
 * Holds a received SIP request or response.
 *
 * @remarks
 * - The application gets an {@link IncomingRequest} or an
 *   {@link IncomingResponse} rather than this class.
 */
export class IncomingMessage {
	// Header store operations.
	//
	// They are static so that `IncomingMessageBuilder` can collect and parse
	// header fields before any `IncomingMessage` exists. The instance methods
	// of the same name delegate to them.

	/**
	 * Insert a header of the given name and value into the last position of the
	 * given header store.
	 */
	static addHeader(
		headers: IncomingHeaders,
		name: string,
		value: string
	): void {
		const header: IncomingHeader = { raw: value };

		name = headerize(name);

		const existing = headers[name];

		if (existing) {
			existing.push(header);
		} else {
			headers[name] = [header];
		}
	}

	/**
	 * Replace the value of the given header by the value.
	 */
	static setHeader(
		headers: IncomingHeaders,
		name: string,
		value: string
	): void {
		headers[headerize(name)] = [{ raw: value }];
	}

	/**
	 * Get the value of the given header name at the first position, or undefined
	 * if the header field is not present.
	 */
	static getHeader(headers: IncomingHeaders, name: string): string | undefined {
		const header = headers[headerize(name)];

		if (header?.[0]) {
			return header[0].raw;
		}

		return undefined;
	}

	/**
	 * Get the header/s of the given name.
	 */
	static getHeaders(headers: IncomingHeaders, name: string): string[] {
		const found = headers[headerize(name)];
		const result: string[] = [];

		if (!found) {
			return [];
		}

		for (const header of found) {
			result.push(header.raw);
		}

		return result;
	}

	/**
	 * Verify the existence of the given header.
	 */
	static hasHeader(headers: IncomingHeaders, name: string): boolean {
		return headers[headerize(name)] ? true : false;
	}

	/**
	 * Parse the given header on the given index, caching the result.
	 */
	/**
	 * Parse the given header on the given index, caching the result. Returns
	 * undefined if the header field is not present or cannot be parsed.
	 */
	static parseHeader<T = unknown>(
		headers: IncomingHeaders,
		name: string,
		idx = 0
	): T | undefined {
		name = headerize(name);

		const found = headers[name];

		if (!found) {
			logger.debug(`header "${name}" not present`);

			return undefined;
		} else if (idx >= found.length) {
			logger.debug(`not so many "${name}" headers present`);

			return undefined;
		}

		const header = found[idx]!;
		const value = header.raw;

		if (header.parsed) {
			return header.parsed as T;
		}

		// Substitute '-' by '_' for grammar rule matching.
		const parsed = Grammar.parse(value, name.replace(/-/g, '_'));

		if (parsed === -1) {
			found.splice(idx, 1); // delete from headers
			logger.debug(
				`error parsing "${name}" header field with value "${value}"`
			);

			return undefined;
		} else {
			header.parsed = parsed;

			return parsed as T;
		}
	}

	/**
	 * The message as it arrived on the wire.
	 */
	data: string;
	/**
	 * Header fields of the message, indexed by their capitalized name. Each
	 * entry keeps the raw value and, once read, its parsed form.
	 */
	headers: IncomingHeaders;
	/**
	 * Method of the incoming SIP message. For a response, the method of the
	 * request it answers.
	 */
	method: string;
	/**
	 * Value of the topmost Via header field.
	 */
	via?: Grammar.ViaHeader;
	/**
	 * Branch parameter of the topmost Via header field, which identifies the
	 * transaction.
	 */
	via_branch?: string;
	/**
	 * Value of the Call-ID header field.
	 */
	call_id?: string;
	/**
	 * Sequence number of the CSeq header field.
	 */
	cseq?: number;
	/**
	 * Value of the From header field of the incoming SIP message.
	 */
	from: NameAddrHeader;
	/**
	 * Tag parameter of the From header field.
	 */
	from_tag?: string | null;
	/**
	 * Value of the To header field of the incoming SIP message.
	 */
	to: NameAddrHeader;
	/**
	 * Tag parameter of the To header field.
	 */
	to_tag?: string | null;
	/**
	 * Body of the SIP message, an empty string when it carries none.
	 */
	body: string;
	/**
	 * Body parsed as a session description, `null` until
	 * {@link IncomingMessage.parseSDP} is called.
	 */
	sdp: SDP | null;

	/**
	 * Interval (in seconds) of the Session-Expires header field, only set when
	 * the message carries one.
	 */
	session_expires?: number;
	/**
	 * Refresher parameter of the Session-Expires header field, so which side
	 * refreshes the session. Only set when the message carries one.
	 */
	session_expires_refresher?: string;
	/**
	 * Value of the Refer-To header field, only set when the message carries
	 * one.
	 */
	refer_to?: Grammar.ReferToHeader;
	/**
	 * Value of the Replaces header field, only set when the message carries
	 * one.
	 */
	replaces?: Grammar.ReplacesHeader;
	/**
	 * Value of the Event header field, only set when the message carries one.
	 */
	event?: Grammar.EventHeader;

	constructor({
		data,
		headers,
		method,
		via,
		via_branch,
		call_id,
		cseq,
		from,
		from_tag,
		to,
		to_tag,
		body,
		session_expires,
		session_expires_refresher,
		refer_to,
		replaces,
		event,
	}: IncomingMessageParams) {
		this.data = data;
		this.headers = headers;
		this.method = method;
		this.via = via;
		this.via_branch = via_branch;
		this.call_id = call_id;
		this.cseq = cseq;
		this.from = from;
		this.from_tag = from_tag;
		this.to = to;
		this.to_tag = to_tag;
		this.body = body;
		this.sdp = null;
		this.session_expires = session_expires;
		this.session_expires_refresher = session_expires_refresher;
		this.refer_to = refer_to;
		this.replaces = replaces;
		this.event = event;
	}

	/**
	 * Insert a header of the given name and value into the last position of the
	 * header array.
	 */
	addHeader(name: string, value: string): void {
		IncomingMessage.addHeader(this.headers, name, value);
	}

	/**
	 * Get the value of the given header name at the given position.
	 */
	getHeader(name: string): string | undefined {
		return IncomingMessage.getHeader(this.headers, name);
	}

	/**
	 * Get the header/s of the given name.
	 */
	getHeaders(name: string): string[] {
		return IncomingMessage.getHeaders(this.headers, name);
	}

	/**
	 * Verify the existence of the given header.
	 */
	hasHeader(name: string): boolean {
		return IncomingMessage.hasHeader(this.headers, name);
	}

	/**
	 * Parse the header field of the given name at the given position.
	 *
	 * @param name - Header field name.
	 * @param idx - Position among the header fields of that name.
	 *
	 * @returns `undefined` if the message has no such header field or it
	 *   cannot be parsed.
	 *
	 * @remarks
	 * - The result is cached, so parsing the same header field again is cheap.
	 *
	 * @example
	 * ```ts
	 * const event = message.parseHeader<EventHeader>('event');
	 * ```
	 */
	parseHeader<T = unknown>(name: string, idx = 0): T | undefined {
		return IncomingMessage.parseHeader<T>(this.headers, name, idx);
	}

	/**
	 * Alias of {@link IncomingMessage.parseHeader}.
	 *
	 * @example
	 * ```ts
	 * message.s('via', 3).port;
	 * ```
	 */
	s<T = unknown>(name: string, idx?: number): T | undefined {
		return this.parseHeader<T>(name, idx);
	}

	/**
	 * Replace every header field of the given name by a single one with the
	 * given value.
	 */
	setHeader(name: string, value: string): void {
		IncomingMessage.setHeader(this.headers, name, value);
	}

	/**
	 * Parse the body of the message as a session description and cache the
	 * result in {@link IncomingMessage.sdp}.
	 *
	 * @param force - Parse again even if the body was already parsed.
	 */
	parseSDP(force?: boolean): SDP {
		if (!force && this.sdp) {
			return this.sdp;
		} else {
			this.sdp = sdp_transform.parse(this.body || '');

			return this.sdp;
		}
	}

	/**
	 * The message as it arrived on the wire.
	 */
	toString(): string {
		return this.data;
	}
}

/**
 * Holds a received SIP request.
 */
export class IncomingRequest extends IncomingMessage {
	/**
	 * The UA that received the request.
	 */
	ua: UALike;
	/**
	 * Request URI of the SIP message.
	 */
	ruri: URI;
	/**
	 * Transport the request arrived through, `null` until the UA routes it.
	 */
	transport: Transport | null;
	/**
	 * Server transaction the request belongs to, `null` until the UA creates
	 * it.
	 */
	server_transaction: ServerTransactionLike | null;

	constructor({ ua, ruri, ...params }: IncomingRequestParams) {
		super(params);

		this.ua = ua;
		this.ruri = ruri;
		this.transport = null;
		this.server_transaction = null;
	}

	/**
	 * Answer the request through its server transaction, so that the response
	 * is retransmitted as the transaction requires.
	 *
	 * @param code - Status code of the response, between 100 and 699.
	 * @param reason - Reason phrase. The one
	 *   {@link Constants.REASON_PHRASE} gives for the status code when not
	 *   given.
	 * @param extraHeaders - Whole `Name: value` header field lines to add to
	 *   the response.
	 * @param body - Body of the response, if any.
	 * @param onSuccess - Called once the response has been sent.
	 * @param onFailure - Called if the response could not be sent.
	 *
	 * @throws
	 * - `TypeError` if `code` is not between 100 and 699.
	 *
	 * @example
	 * ```ts
	 * request.reply(486); // Busy Here
	 * ```
	 */
	reply(
		code: number,
		reason?: string | null,
		extraHeaders?: string[] | null,
		body?: string | null,
		onSuccess?: () => void,
		onFailure?: () => void
	): void {
		const supported: string[] = [];
		// NOTE: `getHeader()` may return undefined, but a To header field is
		// guaranteed here: `IncomingMessageBuilder` refuses to build a message
		// whose To header field is missing or unparseable.
		let to = this.getHeader('To');

		// NOTE: `code` is normalized into a local rather than onto the parameter
		// itself, so that the `TypeError` below reports the value as it was given.
		const status_code: number | null = code || null;

		reason = reason || null;

		// Validate code and reason values.
		if (!status_code || status_code < 100 || status_code > 699) {
			throw new TypeError(`Invalid status_code: ${status_code}`);
		} else if (
			reason &&
			typeof reason !== 'string' &&
			// NOTE: `reason` is statically a string here, but the runtime check is
			// kept as is for JavaScript callers passing a `String` object.
			!((reason as unknown) instanceof String)
		) {
			throw new TypeError(`Invalid reason_phrase: ${reason}`);
		}

		reason = reason || JsSIP_C.REASON_PHRASE[status_code] || '';
		extraHeaders = cloneArray(extraHeaders);

		if (this.ua.configuration.extra_headers) {
			extraHeaders = extraHeaders.concat(this.ua.configuration.extra_headers);
		}

		let response = `SIP/2.0 ${status_code} ${reason}\r\n`;

		if (
			this.method === JsSIP_C.INVITE &&
			status_code > 100 &&
			status_code <= 200
		) {
			const headers = this.getHeaders('record-route');

			for (const header of headers) {
				response += `Record-Route: ${header}\r\n`;
			}
		}

		const vias = this.getHeaders('via');

		for (const via of vias) {
			response += `Via: ${via}\r\n`;
		}

		if (!this.to_tag && status_code > 100) {
			to += `;tag=${newTag()}`;
		} else if (this.to_tag && !this.to.hasParam('tag')) {
			to += `;tag=${this.to_tag}`;
		}

		response += `To: ${to}\r\n`;
		response += `From: ${this.getHeader('From')}\r\n`;
		response += `Call-ID: ${this.call_id}\r\n`;
		response += `CSeq: ${this.cseq} ${this.method}\r\n`;

		for (const header of extraHeaders) {
			response += `${header.trim()}\r\n`;
		}

		// Supported.
		switch (this.method) {
			case JsSIP_C.INVITE: {
				if (this.ua.configuration.session_timers) {
					supported.push('timer');
				}
				if (this.ua.contact.pub_gruu || this.ua.contact.temp_gruu) {
					supported.push('gruu');
				}
				supported.push('ice', 'replaces');
				break;
			}
			case JsSIP_C.UPDATE: {
				if (this.ua.configuration.session_timers) {
					supported.push('timer');
				}
				if (body) {
					supported.push('ice');
				}
				supported.push('replaces');
			}
		}

		supported.push('outbound');

		// Allow and Accept.
		if (this.method === JsSIP_C.OPTIONS) {
			response += `Allow: ${JsSIP_C.ALLOWED_METHODS}\r\n`;
			response += `Accept: ${JsSIP_C.ACCEPTED_BODY_TYPES}\r\n`;
		} else if (status_code === 405) {
			response += `Allow: ${JsSIP_C.ALLOWED_METHODS}\r\n`;
		} else if (status_code === 415) {
			response += `Accept: ${JsSIP_C.ACCEPTED_BODY_TYPES}\r\n`;
		}

		response += `Supported: ${supported}\r\n`;

		if (body) {
			const length = str_utf8_length(body);

			response += 'Content-Type: application/sdp\r\n';
			response += `Content-Length: ${length}\r\n\r\n`;
			response += body;
		} else {
			response += `Content-Length: ${0}\r\n\r\n`;
		}

		this.server_transaction!.receiveResponse(
			status_code,
			response,
			onSuccess,
			onFailure
		);
	}

	/**
	 * Answer the request straight over the transport, without a server
	 * transaction, so the response is sent once and never retransmitted.
	 *
	 * @param code - Status code of the response, between 100 and 699.
	 * @param reason - Reason phrase. The one
	 *   {@link Constants.REASON_PHRASE} gives for the status code when not
	 *   given.
	 *
	 * @throws
	 * - `TypeError` if `code` is not between 100 and 699.
	 *
	 * @remarks
	 * - Used for requests the UA rejects before creating a transaction for
	 *   them, such as those that fail the sanity checks.
	 */
	reply_sl(code: number | null = null, reason: string | null = null): void {
		const vias = this.getHeaders('via');

		// Validate code and reason values.
		if (!code || code < 100 || code > 699) {
			throw new TypeError(`Invalid status_code: ${code}`);
		} else if (
			reason &&
			typeof reason !== 'string' &&
			// NOTE: `reason` is statically a string here, but the runtime check is
			// kept as is for JavaScript callers passing a `String` object.
			!((reason as unknown) instanceof String)
		) {
			throw new TypeError(`Invalid reason_phrase: ${reason}`);
		}

		reason = reason || JsSIP_C.REASON_PHRASE[code] || '';

		let response = `SIP/2.0 ${code} ${reason}\r\n`;

		for (const via of vias) {
			response += `Via: ${via}\r\n`;
		}

		// NOTE: `getHeader()` may return undefined, but a To header field is
		// guaranteed here: `IncomingMessageBuilder` refuses to build a message
		// whose To header field is missing or unparseable.
		let to = this.getHeader('To');

		if (!this.to_tag && code > 100) {
			to += `;tag=${newTag()}`;
		} else if (this.to_tag && !this.to.hasParam('tag')) {
			to += `;tag=${this.to_tag}`;
		}

		response += `To: ${to}\r\n`;
		response += `From: ${this.getHeader('From')}\r\n`;
		response += `Call-ID: ${this.call_id}\r\n`;
		response += `CSeq: ${this.cseq} ${this.method}\r\n`;

		if (this.ua.configuration.extra_headers) {
			for (const header of this.ua.configuration.extra_headers) {
				response += `${header.trim()}\r\n`;
			}
		}

		response += `Content-Length: ${0}\r\n\r\n`;

		this.transport!.send(response);
	}
}

/**
 * Holds a received SIP response.
 */
export class IncomingResponse extends IncomingMessage {
	/**
	 * Status code of the response, between 100 and 699.
	 */
	status_code: number;
	/**
	 * Reason phrase of the response, as the peer wrote it.
	 */
	reason_phrase: string;

	constructor({
		status_code,
		reason_phrase,
		...params
	}: IncomingResponseParams) {
		super(params);

		this.status_code = status_code;
		this.reason_phrase = reason_phrase;
	}
}

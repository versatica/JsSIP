import * as grammar from './grammar.js';
import { Logger } from './Logger.js';
import { NameAddrHeader } from './NameAddrHeader.js';
import {
	type IncomingHeaders,
	IncomingMessage,
	type IncomingMessageParams,
	IncomingRequest,
	IncomingResponse,
} from './SIPMessage.js';
import type { UAContext } from './UACore.js';
import { URI } from './URI.js';

const logger = new Logger('IncomingMessageBuilder');

/**
 * Collects the header fields of an incoming SIP message as they are scanned
 * and, once the whole message has been read, builds the corresponding
 * `IncomingRequest` or `IncomingResponse`.
 *
 * It exists so that every mandatory field of an `IncomingMessage` is provided
 * at construction time, rather than assigned onto a half built instance.
 */
export class IncomingMessageBuilder {
	readonly #headers: IncomingHeaders = {};
	#via?: grammar.ViaHeader;
	#viaBranch?: string;
	#callId?: string;
	#cseq?: number;
	/**
	 * The method as given by the CSeq header field. A response takes its
	 * `method` from here, a request takes it from the request line.
	 */
	#cseqMethod?: string;
	#from?: NameAddrHeader;
	#to?: NameAddrHeader;
	/**
	 * `undefined` when the tag parameter is absent, and also when it is
	 * present with no value (`;tag`).
	 */
	#fromTag?: string;
	#toTag?: string;
	// Only set when the corresponding header field is present.
	#sessionExpires?: number;
	#sessionExpiresRefresher?: string;
	#referTo?: grammar.ReferToHeader;
	#replaces?: grammar.ReplacesHeader;
	#event?: grammar.EventHeader;

	/**
	 * Whether the given header field is present.
	 */
	hasHeader(name: string): boolean {
		return IncomingMessage.hasHeader(this.#headers, name);
	}

	/**
	 * Value of the given header field, or undefined if not present.
	 */
	getHeader(name: string): string | undefined {
		return IncomingMessage.getHeader(this.#headers, name);
	}

	/**
	 * Interpret a single raw header field, storing it and, when it is a well
	 * known one, extracting the message attributes it carries.
	 *
	 * Returns false if the header field is present but cannot be parsed.
	 */
	addRawHeader(name: string, value: string): boolean {
		let parsed;

		// If header-field is well-known, parse it.
		switch (name.toLowerCase()) {
			case 'via':
			case 'v': {
				IncomingMessage.addHeader(this.#headers, 'via', value);

				if (IncomingMessage.getHeaders(this.#headers, 'via').length === 1) {
					parsed = IncomingMessage.parseHeader<grammar.ViaHeader>(
						this.#headers,
						'Via'
					);

					if (parsed) {
						this.#via = parsed;
						this.#viaBranch = parsed.branch;
					}
				} else {
					parsed = 0;
				}

				break;
			}

			case 'from':
			case 'f': {
				IncomingMessage.setHeader(this.#headers, 'from', value);
				parsed = IncomingMessage.parseHeader<NameAddrHeader>(
					this.#headers,
					'from'
				);

				if (parsed) {
					this.#from = parsed;
					this.#fromTag = parsed.getParam('tag') ?? undefined;
				}

				break;
			}

			case 'to':
			case 't': {
				IncomingMessage.setHeader(this.#headers, 'to', value);
				parsed = IncomingMessage.parseHeader<NameAddrHeader>(
					this.#headers,
					'to'
				);

				if (parsed) {
					this.#to = parsed;
					this.#toTag = parsed.getParam('tag') ?? undefined;
				}

				break;
			}

			case 'record-route': {
				parsed = grammar.parse(value, 'Record_Route');

				if (parsed === -1) {
					parsed = undefined;
				} else {
					for (const header of parsed) {
						IncomingMessage.addHeader(
							this.#headers,
							'record-route',
							value.substring(header.possition, header.offset)
						);
						this.#headers['Record-Route']![
							IncomingMessage.getHeaders(this.#headers, 'record-route').length -
								1
						]!.parsed = header.parsed;
					}
				}

				break;
			}

			case 'call-id':
			case 'i': {
				IncomingMessage.setHeader(this.#headers, 'call-id', value);
				parsed = IncomingMessage.parseHeader(this.#headers, 'call-id');

				if (parsed) {
					this.#callId = value;
				}

				break;
			}

			case 'contact':
			case 'm': {
				parsed = grammar.parse(value, 'Contact');

				if (parsed === -1) {
					parsed = undefined;
				} else {
					for (const header of parsed) {
						IncomingMessage.addHeader(
							this.#headers,
							'contact',
							value.substring(header.possition, header.offset)
						);
						this.#headers['Contact']![
							IncomingMessage.getHeaders(this.#headers, 'contact').length - 1
						]!.parsed = header.parsed;
					}
				}

				break;
			}

			case 'content-length':
			case 'l': {
				IncomingMessage.setHeader(this.#headers, 'content-length', value);
				parsed = IncomingMessage.parseHeader(this.#headers, 'content-length');

				break;
			}

			case 'content-type':
			case 'c': {
				IncomingMessage.setHeader(this.#headers, 'content-type', value);
				parsed = IncomingMessage.parseHeader(this.#headers, 'content-type');

				break;
			}

			case 'cseq': {
				IncomingMessage.setHeader(this.#headers, 'cseq', value);
				parsed = IncomingMessage.parseHeader<grammar.CSeqHeader>(
					this.#headers,
					'cseq'
				);

				if (parsed) {
					this.#cseq = parsed.value;

					// NOTE: Only a response uses it, but it is recorded
					// unconditionally so that the builder does not need to know
					// which kind of message is being built.
					this.#cseqMethod = parsed.method;
				}

				break;
			}

			case 'max-forwards': {
				IncomingMessage.setHeader(this.#headers, 'max-forwards', value);
				parsed = IncomingMessage.parseHeader(this.#headers, 'max-forwards');

				break;
			}

			case 'www-authenticate': {
				IncomingMessage.setHeader(this.#headers, 'www-authenticate', value);
				parsed = IncomingMessage.parseHeader(this.#headers, 'www-authenticate');

				break;
			}

			case 'proxy-authenticate': {
				IncomingMessage.setHeader(this.#headers, 'proxy-authenticate', value);
				parsed = IncomingMessage.parseHeader(
					this.#headers,
					'proxy-authenticate'
				);

				break;
			}

			case 'session-expires':
			case 'x': {
				IncomingMessage.setHeader(this.#headers, 'session-expires', value);
				parsed = IncomingMessage.parseHeader<grammar.SessionExpiresHeader>(
					this.#headers,
					'session-expires'
				);

				if (parsed) {
					this.#sessionExpires = parsed.expires;
					this.#sessionExpiresRefresher = parsed.refresher;
				}

				break;
			}

			case 'refer-to':
			case 'r': {
				IncomingMessage.setHeader(this.#headers, 'refer-to', value);
				parsed = IncomingMessage.parseHeader<grammar.ReferToHeader>(
					this.#headers,
					'refer-to'
				);

				if (parsed) {
					this.#referTo = parsed;
				}

				break;
			}

			case 'replaces': {
				IncomingMessage.setHeader(this.#headers, 'replaces', value);
				parsed = IncomingMessage.parseHeader<grammar.ReplacesHeader>(
					this.#headers,
					'replaces'
				);

				if (parsed) {
					this.#replaces = parsed;
				}

				break;
			}

			case 'event':
			case 'o': {
				IncomingMessage.setHeader(this.#headers, 'event', value);
				parsed = IncomingMessage.parseHeader<grammar.EventHeader>(
					this.#headers,
					'event'
				);

				if (parsed) {
					this.#event = parsed;
				}

				break;
			}

			default: {
				// Do not parse this header.
				IncomingMessage.addHeader(this.#headers, name, value);
				parsed = 0;
			}
		}

		return parsed !== undefined;
	}

	/**
	 * Build the `IncomingRequest`, or undefined if a mandatory header field is
	 * missing.
	 */
	buildRequest(
		context: UAContext,
		data: string,
		method: string,
		ruri: URI,
		body: string
	): IncomingRequest | undefined {
		const params = this.#params(data, method, body);

		if (!params) {
			return undefined;
		}

		return new IncomingRequest({ ...params, context, ruri });
	}

	/**
	 * Build the `IncomingResponse`, or undefined if a mandatory header field is
	 * missing.
	 */
	buildResponse(
		data: string,
		statusCode: number,
		reasonPhrase: string,
		body: string
	): IncomingResponse | undefined {
		// RFC 3261 8.1.3.3. A response takes its method from its CSeq.
		if (this.#cseqMethod === undefined) {
			logger.debug('missing mandatory header field : cseq, dropping message');

			return undefined;
		}

		const params = this.#params(data, this.#cseqMethod, body);

		if (!params) {
			return undefined;
		}

		return new IncomingResponse({ ...params, statusCode, reasonPhrase });
	}

	#params(
		data: string,
		method: string,
		body: string
	): IncomingMessageParams | undefined {
		// RFC 3261 8.1.1. From and To are mandatory in every SIP message.
		if (this.#from === undefined) {
			logger.debug('missing mandatory header field : from, dropping message');

			return undefined;
		}

		if (this.#to === undefined) {
			logger.debug('missing mandatory header field : to, dropping message');

			return undefined;
		}

		return {
			data,
			headers: this.#headers,
			method,
			via: this.#via,
			viaBranch: this.#viaBranch,
			callId: this.#callId,
			cseq: this.#cseq,
			from: this.#from,
			fromTag: this.#fromTag,
			to: this.#to,
			toTag: this.#toTag,
			body,
			sessionExpires: this.#sessionExpires,
			sessionExpiresRefresher: this.#sessionExpiresRefresher,
			referTo: this.#referTo,
			replaces: this.#replaces,
			event: this.#event,
		};
	}
}

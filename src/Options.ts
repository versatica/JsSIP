/**
 * Capability querying with SIP OPTIONS requests.
 *
 * @module Options
 */

import { Cause, type Direction, Method, type Originator } from './Constants';
import { EnhancedEventEmitter } from './enhancedEvents';
import { NotSupportedError } from './Exceptions';
import { Logger } from './Logger';
import { NameAddrHeader } from './NameAddrHeader';
import { RequestSender } from './RequestSender';
import {
	type IncomingRequest,
	type IncomingResponse,
	OutgoingRequest,
} from './SIPMessage';
import type { UACore } from './UACore';
import { URI } from './URI';
import * as Utils from './Utils';

const logger = new Logger('Options');

/**
 * Reported when the OPTIONS got a 2xx response.
 */
export type OptionsSucceededEvent = {
	/**
	 * Always `'remote'`, since only the peer can answer an OPTIONS.
	 */
	originator: Originator;
	/**
	 * The 2xx response, whose Allow, Accept and Supported header fields
	 * report what the peer can do.
	 */
	response: IncomingResponse;
};

/**
 * Reported when the OPTIONS could not be answered.
 */
export type OptionsFailedEvent = {
	/**
	 * `'remote'` when the peer answered with a negative response, `'system'`
	 * when the request timed out or the transport failed.
	 */
	originator: Originator;
	/**
	 * The negative response, and `null` when the originator is `'system'`.
	 */
	response: IncomingResponse | null;
	/**
	 * Why the OPTIONS was not answered.
	 */
	cause: Cause;
};

/**
 * The events an {@link Options} emits.
 */
export type OptionsEventMap = {
	/**
	 * The OPTIONS got a final positive response.
	 */
	succeeded: [event: OptionsSucceededEvent];
	/**
	 * The OPTIONS got no final positive response.
	 */
	failed: [event: OptionsFailedEvent];
	// Private events.
	/**
	 * @internal
	 */
	'@new': [data: NewOptionsData];
	/**
	 * @internal
	 */
	'@closed': [];
};

/**
 * What an OPTIONS reports about itself as soon as it has a direction, so
 * that the UA can hold it and report it in turn.
 *
 * @internal
 */
export type NewOptionsData = {
	originator: Originator;
	message: Options;
	request: OutgoingRequest | IncomingRequest;
};

/**
 * The listeners the application registers through the `eventHandlers` option
 * of `send()`.
 */
export type OptionsEventHandlers = {
	[K in keyof OptionsEventMap]: (...args: OptionsEventMap[K]) => void;
};

/**
 * Options accepted by `send()`.
 */
export type SendOptionsOptions = {
	/**
	 * Whole `Name: value` header field lines to add to the OPTIONS.
	 */
	extraHeaders?: string[] | null;
	/**
	 * Value of the Content-Type header field.
	 *
	 * @defaultValue `'application/sdp'`
	 */
	contentType?: string;
	/**
	 * Listeners registered before the OPTIONS is sent, so that no event is
	 * missed.
	 */
	eventHandlers?: Partial<OptionsEventHandlers> | null;
};

/**
 * Options accepted by `accept()`.
 */
export type AcceptOptions = {
	/**
	 * Whole `Name: value` header field lines to add to the response.
	 */
	extraHeaders?: string[] | null;
	/**
	 * Body of the response.
	 *
	 * @remarks
	 * - Give its Content-Type header field in `extraHeaders`. A body with
	 *   none is labelled `application/sdp`.
	 */
	body?: string;
};

/**
 * Options accepted by `reject()`.
 */
export type RejectOptions = {
	/**
	 * Whole `Name: value` header field lines to add to the response.
	 */
	extraHeaders?: string[] | null;
	/**
	 * Body of the response.
	 *
	 * @remarks
	 * - Give its Content-Type header field in `extraHeaders`. A body with
	 *   none is labelled `application/sdp`.
	 */
	body?: string;
	/**
	 * Status code of the response, between 300 and 699.
	 *
	 * @defaultValue `480`
	 */
	status_code?: number;
	/**
	 * Reason phrase of the response.
	 */
	reason_phrase?: string;
};

/**
 * SIP OPTIONS capabilities querying.
 *
 * @example
 * ```ts
 * const options = ua.sendOptions('sip:bob@example.com', undefined, {
 *   eventHandlers: {
 *     succeeded: ({ response }) => console.log(response.getHeader('Allow')),
 *     failed: ({ cause }) => console.log('not answered', cause),
 *   },
 * });
 *
 * options.data = { probe: 'keepalive' };
 * ```
 */
export class Options extends EnhancedEventEmitter<OptionsEventMap> {
	#ua: UACore;
	#request?: OutgoingRequest | IncomingRequest;
	#closed = false;
	#direction?: Direction;
	#localIdentity?: NameAddrHeader;
	#remoteIdentity?: NameAddrHeader;
	// Whether an incoming OPTIONS has been replied.
	#isReplied = false;
	// Custom object for high level use.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	#data: any = {};

	/**
	 * @param ua - The UA that sends or received the OPTIONS.
	 *
	 * @remarks
	 * - What `ua.sendOptions()` calls, and what the UA builds for a received
	 *   OPTIONS. The application must not call it.
	 *
	 * @internal
	 */
	constructor(ua: UACore) {
		super();

		this.#ua = ua;
	}

	/**
	 * Who sent the OPTIONS: `outgoing` when the local user did, `incoming`
	 * when the remote peer did.
	 */
	get direction(): Direction | null {
		return this.#direction ?? null;
	}

	/**
	 * Custom object for high level use, empty to begin with.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	get data(): any {
		return this.#data;
	}

	/**
	 * Set the custom object for high level use.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	set data(data: any) {
		this.#data = data;
	}

	/**
	 * Local identity. The From header field value when the direction is
	 * `outgoing`, the To header field value when it is `incoming`.
	 */
	get local_identity(): NameAddrHeader | null {
		return this.#localIdentity ?? null;
	}

	/**
	 * Remote identity. The To header field value when the direction is
	 * `outgoing`, the From header field value when it is `incoming`.
	 */
	get remote_identity(): NameAddrHeader | null {
		return this.#remoteIdentity ?? null;
	}

	/**
	 * Send an OPTIONS request to the given target.
	 *
	 * @param target - Address of the remote peer.
	 * @param body - Content of the request, if any.
	 * @param options - Content type and extra header fields of the OPTIONS,
	 *   plus the listeners to register before it goes out.
	 *
	 * @throws
	 * - `TypeError` if `target` is not given, or if it cannot be turned into a
	 *   valid SIP URI.
	 */
	send(
		target: string | URI,
		body?: string,
		options: SendOptionsOptions = {}
	): void {
		const originalTarget = target;

		if (target === undefined) {
			throw new TypeError('A target is required for OPTIONS');
		}

		// Check target validity.
		const uri = Utils.normalizeTarget(target, this.#ua.hostPortParams);

		if (!uri) {
			throw new TypeError(`Invalid target: ${originalTarget.toString()}`);
		}

		// Get call options.
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const eventHandlers = Utils.cloneObject(options.eventHandlers);
		const contentType = options.contentType || 'application/sdp';

		// Set event handlers. They are registered one by one, rather than by
		// iterating the object, so that each listener keeps the signature of the
		// event it is registered for.
		if (eventHandlers.succeeded) {
			this.on('succeeded', eventHandlers.succeeded);
		}

		if (eventHandlers.failed) {
			this.on('failed', eventHandlers.failed);
		}

		extraHeaders.push(`Content-Type: ${contentType}`);

		const request = new OutgoingRequest(
			Method.OPTIONS,
			uri,
			this.#ua,
			null,
			extraHeaders
		);

		this.#request = request;

		if (body) {
			request.body = body;
		}

		const requestSender = new RequestSender(this.#ua, request);

		requestSender.on('@requesttimeout', () => {
			this.#onRequestTimeout();
		});

		requestSender.on('@transporterror', () => {
			this.#onTransportError();
		});

		requestSender.on('@receiveresponse', response => {
			this.#receiveResponse(response);
		});

		this.#newOptions('local', request);

		requestSender.send();
	}

	/**
	 * Take over a received OPTIONS request.
	 *
	 * @remarks
	 * - Called by the `UA`. The application must not call it.
	 *
	 * @internal
	 */
	init_incoming(request: IncomingRequest): void {
		this.#request = request;

		this.#newOptions('remote', request);

		// Reply with a 200 OK if the user didn't reply.
		if (!this.#isReplied) {
			this.#isReplied = true;
			request.reply(200);
		}

		this.#close();
	}

	/**
	 * Accept the incoming OPTIONS, answering it with a 200.
	 *
	 * @param options - Body and extra header fields of the response.
	 *
	 * @throws
	 * - {@link NotSupportedError} if the OPTIONS is outgoing.
	 * - `Error` if the OPTIONS was already replied.
	 */
	accept(options: AcceptOptions = {}): void {
		if (this.#direction !== 'incoming') {
			throw new NotSupportedError(
				'"accept" not supported for outgoing Options'
			);
		}

		if (this.#isReplied) {
			throw new Error('incoming Options already replied');
		}

		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const body = options.body;

		this.#isReplied = true;
		this.#incomingRequest().reply(200, null, extraHeaders, body);
	}

	/**
	 * Reject the incoming OPTIONS.
	 *
	 * @param options - Status code, reason phrase, body and extra header
	 *   fields of the response.
	 *
	 * @throws
	 * - {@link NotSupportedError} if the OPTIONS is outgoing.
	 * - `Error` if the OPTIONS was already replied.
	 * - `TypeError` if `status_code` is not between 300 and 699.
	 */
	reject(options: RejectOptions = {}): void {
		if (this.#direction !== 'incoming') {
			throw new NotSupportedError(
				'"reject" not supported for outgoing Options'
			);
		}

		if (this.#isReplied) {
			throw new Error('incoming Options already replied');
		}

		const status_code = options.status_code || 480;

		if (status_code < 300 || status_code >= 700) {
			throw new TypeError(`Invalid status_code: ${status_code}`);
		}

		const reason_phrase = options.reason_phrase;
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const body = options.body;

		this.#isReplied = true;
		this.#incomingRequest().reply(
			status_code,
			reason_phrase,
			extraHeaders,
			body
		);
	}

	/**
	 * The received request, which `accept()` and `reject()` reply to once they
	 * have checked that the OPTIONS is an incoming one.
	 */
	#incomingRequest(): IncomingRequest {
		return this.#request as IncomingRequest;
	}

	#receiveResponse(response: IncomingResponse): void {
		if (this.#closed) {
			return;
		}

		switch (true) {
			case /^1[0-9]{2}$/.test(String(response.status_code)): {
				// Ignore provisional responses.
				break;
			}

			case /^2[0-9]{2}$/.test(String(response.status_code)): {
				this.#succeeded('remote', response);

				break;
			}

			default: {
				const cause = Utils.sipErrorCause(response.status_code);

				this.#failed('remote', response, cause);

				break;
			}
		}
	}

	#onRequestTimeout(): void {
		if (this.#closed) {
			return;
		}

		this.#failed('system', null, Cause.REQUEST_TIMEOUT);
	}

	#onTransportError(): void {
		if (this.#closed) {
			return;
		}

		this.#failed('system', null, Cause.CONNECTION_ERROR);
	}

	#close(): void {
		this.#closed = true;
		this.emit('@closed');
	}

	// Internal callbacks.

	#newOptions(
		originator: Originator,
		request: OutgoingRequest | IncomingRequest
	): void {
		if (originator === 'remote') {
			this.#direction = 'incoming';
			this.#localIdentity = request.to;
			this.#remoteIdentity = request.from;
		} else if (originator === 'local') {
			this.#direction = 'outgoing';
			this.#localIdentity = request.from;
			this.#remoteIdentity = request.to;
		}

		this.emit('@new', {
			originator,
			message: this,
			request,
		});
	}

	#failed(
		originator: Originator,
		response: IncomingResponse | null,
		cause: Cause
	): void {
		logger.debug('OPTIONS failed');

		this.#close();

		this.emit('failed', {
			originator,
			response: response || null,
			cause,
		});
	}

	#succeeded(originator: Originator, response: IncomingResponse): void {
		logger.debug('OPTIONS succeeded');

		this.#close();

		this.emit('succeeded', {
			originator,
			response,
		});
	}
}

/**
 * Instant messaging with SIP MESSAGE requests.
 *
 * @module Message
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
	type OutgoingRequestParams,
} from './SIPMessage';
import type { UACore } from './UACore';
import { URI } from './URI';
import * as Utils from './Utils';

const logger = new Logger('Message');

/**
 * Reported when the MESSAGE got a 2xx response.
 */
export type MessageSucceededEvent = {
	/**
	 * Always `'remote'`, since only the peer can accept a MESSAGE.
	 */
	originator: Originator;
	/**
	 * The 2xx response that accepted it.
	 */
	response: IncomingResponse;
};

/**
 * Reported when the MESSAGE could not be delivered.
 */
export type MessageFailedEvent = {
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
	 * Why the MESSAGE was not delivered.
	 */
	cause: Cause;
};

/**
 * The events a {@link Message} emits.
 */
export type MessageEventMap = {
	/**
	 * The MESSAGE got a final positive response.
	 */
	succeeded: [event: MessageSucceededEvent];
	/**
	 * The MESSAGE got no final positive response.
	 */
	failed: [event: MessageFailedEvent];
	// Private events.
	/**
	 * @internal
	 */
	'@new': [data: NewMessageData];
	/**
	 * @internal
	 */
	'@closed': [];
};

/**
 * What a message reports about itself as soon as it has a direction, so that
 * the UA can hold it and report it in turn.
 *
 * @internal
 */
export type NewMessageData = {
	originator: Originator;
	message: Message;
	request: OutgoingRequest | IncomingRequest;
};

/**
 * The listeners the application registers through the `eventHandlers` option
 * of `send()`.
 */
export type MessageEventHandlers = {
	[K in keyof MessageEventMap]: (...args: MessageEventMap[K]) => void;
};

/**
 * Options accepted by `send()`.
 */
export type SendMessageOptions = {
	/**
	 * Whole `Name: value` header field lines to add to the MESSAGE.
	 */
	extraHeaders?: string[] | null;
	/**
	 * Value of the Content-Type header field.
	 *
	 * @defaultValue `'text/plain'`
	 */
	contentType?: string;
	/**
	 * Listeners registered before the MESSAGE is sent, so that no event is
	 * missed.
	 */
	eventHandlers?: Partial<MessageEventHandlers> | null;
	/**
	 * User part of the From header field, which also adds a
	 * P-Preferred-Identity header field with the configured address.
	 */
	fromUserName?: string;
	/**
	 * Display name of the From header field.
	 */
	fromDisplayName?: string;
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
 * Sends and receives SIP MESSAGE requests, so instant messages outside of a
 * session.
 *
 * @example
 * ```ts
 * const message = ua.sendMessage('sip:bob@example.com', 'Hello there', {
 *   eventHandlers: {
 *     succeeded: () => console.log('delivered'),
 *     failed: ({ cause }) => console.log('not delivered', cause),
 *   },
 * });
 *
 * message.data = { conversation: 42 };
 * ```
 */
export class Message extends EnhancedEventEmitter<MessageEventMap> {
	#ua: UACore;
	#request?: OutgoingRequest | IncomingRequest;
	#closed = false;
	#direction?: Direction;
	#localIdentity?: NameAddrHeader;
	#remoteIdentity?: NameAddrHeader;
	// Whether an incoming message has been replied.
	#isReplied = false;
	// Custom message empty object for high level use.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	#data: any = {};

	/**
	 * @param ua - The UA that sends or received the MESSAGE.
	 *
	 * @remarks
	 * - What `ua.sendMessage()` calls, and what the UA builds for a received
	 *   MESSAGE. The application must not call it.
	 *
	 * @internal
	 */
	constructor(ua: UACore) {
		super();

		this.#ua = ua;
	}

	/**
	 * Whether the message was sent or received.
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
	 * Address of the local peer.
	 */
	get local_identity(): NameAddrHeader | null {
		return this.#localIdentity ?? null;
	}

	/**
	 * Address of the remote peer.
	 */
	get remote_identity(): NameAddrHeader | null {
		return this.#remoteIdentity ?? null;
	}

	/**
	 * Send a MESSAGE request to the given target.
	 *
	 * @param target - Address of the remote peer.
	 * @param body - Content of the message.
	 * @param options - Content type and extra header fields of the MESSAGE,
	 *   plus the listeners to register before it goes out.
	 *
	 * @throws
	 * - `TypeError` if `target` or `body` is not given, or if `target` cannot
	 *   be turned into a valid SIP URI.
	 */
	send(
		target: string | URI,
		body: string,
		options: SendMessageOptions = {}
	): void {
		const originalTarget = target;

		if (target === undefined || body === undefined) {
			throw new TypeError('Not enough arguments');
		}

		// Check target validity.
		const uri = Utils.normalizeTarget(target, this.#ua.hostPortParams);

		if (!uri) {
			throw new TypeError(`Invalid target: ${originalTarget.toString()}`);
		}

		// Get call options.
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const eventHandlers = Utils.cloneObject(options.eventHandlers);
		const contentType = options.contentType || 'text/plain';

		const requestParams: OutgoingRequestParams = {};

		if (options.fromUserName) {
			requestParams.from_uri = new URI(
				'sip',
				options.fromUserName,
				this.#ua.configuration.uri.host
			);

			extraHeaders.push(
				`P-Preferred-Identity: ${this.#ua.configuration.uri.toString()}`
			);
		}

		if (options.fromDisplayName) {
			requestParams.from_display_name = options.fromDisplayName;
		}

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
			Method.MESSAGE,
			uri,
			this.#ua,
			requestParams,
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

		this.#newMessage('local', request);

		requestSender.send();
	}

	/**
	 * Take over a received MESSAGE request.
	 *
	 * @remarks
	 * - Called by the `UA`. The application must not call it.
	 *
	 * @internal
	 */
	init_incoming(request: IncomingRequest): void {
		this.#request = request;

		this.#newMessage('remote', request);

		// Reply with a 200 OK if the user didn't reply.
		if (!this.#isReplied) {
			this.#isReplied = true;
			request.reply(200);
		}

		this.#close();
	}

	/**
	 * Accept the incoming message, answering it with a 200.
	 *
	 * @param options - Body and extra header fields of the response.
	 *
	 * @throws
	 * - {@link NotSupportedError} if the message is outgoing.
	 * - `Error` if the message was already replied.
	 */
	accept(options: AcceptOptions = {}): void {
		if (this.#direction !== 'incoming') {
			throw new NotSupportedError(
				'"accept" not supported for outgoing Message'
			);
		}

		if (this.#isReplied) {
			throw new Error('incoming Message already replied');
		}

		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const body = options.body;

		this.#isReplied = true;
		this.#incomingRequest().reply(200, null, extraHeaders, body);
	}

	/**
	 * Reject the incoming message.
	 *
	 * @param options - Status code, reason phrase, body and extra header
	 *   fields of the response.
	 *
	 * @throws
	 * - {@link NotSupportedError} if the message is outgoing.
	 * - `Error` if the message was already replied.
	 * - `TypeError` if `status_code` is not between 300 and 699.
	 */
	reject(options: RejectOptions = {}): void {
		if (this.#direction !== 'incoming') {
			throw new NotSupportedError(
				'"reject" not supported for outgoing Message'
			);
		}

		if (this.#isReplied) {
			throw new Error('incoming Message already replied');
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
	 * have checked that the message is an incoming one.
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

	#newMessage(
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
		logger.debug('MESSAGE failed');

		this.#close();

		this.emit('failed', {
			originator,
			response: response || null,
			cause,
		});
	}

	#succeeded(originator: Originator, response: IncomingResponse): void {
		logger.debug('MESSAGE succeeded');

		this.#close();

		this.emit('succeeded', {
			originator,
			response,
		});
	}
}

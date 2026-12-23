/**
 * Application data carried in SIP INFO requests.
 *
 * @module RTCSession/Info
 */

import type { Direction, Originator } from '../common.js';
import { Method } from '../constants.js';
import type { CreateRequestSender } from '../Dialog/RequestSender.js';
import { EnhancedEventEmitter } from '../enhancedEvents.js';
import { Logger } from '../Logger.js';
import type { IncomingRequest, IncomingResponse } from '../SIPMessage.js';
import { cloneArray } from '../utils.js';

const logger = new Logger('RTCSession:Info');

/**
 * Reported when the INFO got a final response.
 */
export type InfoEvent = {
	/**
	 * Always `remote`, since the response the event reports is the peer's.
	 */
	originator: Originator;
	/**
	 * The final response the INFO got.
	 */
	response: IncomingResponse;
};

/**
 * What an INFO reports about itself as soon as it has a direction, so that
 * the session can report it in turn.
 *
 * @internal
 */
export type NewInfoData = {
	/**
	 * Which side sent the INFO.
	 */
	originator: Originator;
	/**
	 * The INFO request.
	 */
	request?: IncomingRequest;
};

/**
 * The events an {@link Info} emits.
 */
export type InfoEvents = {
	/**
	 * The INFO got a positive final response.
	 */
	succeeded: [event: InfoEvent];
	/**
	 * The INFO got no positive final response.
	 */
	failed: [event: InfoEvent];
	// Private events.
	/**
	 * @internal
	 */
	'@newinfo': [data: NewInfoData];
	/**
	 * @internal
	 */
	'@transporterror': [];
	/**
	 * @internal
	 */
	'@requesttimeout': [];
	/**
	 * @internal
	 */
	'@dialogerror': [];
};

/**
 * Options accepted by `send()`.
 */
export type SendInfoOptions = {
	/**
	 * Value of the Content-Type header field.
	 */
	contentType: string;
	/**
	 * Body of the INFO.
	 */
	body?: string;
	/**
	 * Whole `Name: value` header field lines to add to the INFO.
	 */
	extraHeaders?: string[];
};

/**
 * Sends and receives SIP INFO requests within a session, so application data
 * carried along an established call.
 *
 * @remarks
 * - Applications get one from the session's `newInfo` event, and send one
 *   with `RTCSession.sendInfo()`.
 *
 * @example
 * ```ts
 * session.on('newInfo', ({ info }) => {
 *   console.log(info.contentType, info.body);
 * });
 * ```
 */
export class Info extends EnhancedEventEmitter<InfoEvents> {
	readonly #createRequestSender: CreateRequestSender;
	#direction?: Direction;
	#contentType?: string;
	#body?: string;
	/**
	 * The received INFO request, only set on an incoming one.
	 */
	request?: IncomingRequest;

	/**
	 * @remarks
	 * - Built by the `RTCSession`. The application must not build one.
	 *
	 * @internal
	 */
	constructor({
		createRequestSender,
	}: {
		createRequestSender: CreateRequestSender;
	}) {
		super();

		this.#createRequestSender = createRequestSender;
	}

	/**
	 * Whether the INFO was sent or received.
	 */
	get direction(): Direction | undefined {
		return this.#direction;
	}

	/**
	 * Value of the Content-Type header field.
	 */
	get contentType(): string | undefined {
		return this.#contentType;
	}

	/**
	 * Body of the INFO.
	 */
	get body(): string | undefined {
		return this.#body;
	}

	/**
	 * Send an INFO request within the session.
	 *
	 * @throws
	 * - `TypeError` if `contentType` is not given.
	 *
	 * @remarks
	 * - Called by the `RTCSession`. Applications send one through its
	 *   `sendInfo()` instead.
	 *
	 * @internal
	 */
	send(options: SendInfoOptions): void {
		const { contentType, body } = options;

		this.#direction = 'outgoing';

		if (contentType === undefined) {
			throw new TypeError('Not enough arguments');
		}

		this.#contentType = contentType;
		this.#body = body;

		const extraHeaders = cloneArray(options.extraHeaders);

		extraHeaders.push(`Content-Type: ${contentType}`);

		const requestSender = this.#createRequestSender(Method.INFO, {
			extraHeaders,
			body,
		});

		if (!requestSender) {
			logger.warn('send() | no dialog to send the INFO within');

			return;
		}

		this.emit('@newinfo', { originator: 'local', request: this.request });

		requestSender.on('@successresponse', response => {
			this.emit('succeeded', {
				originator: 'remote',
				response,
			});
		});

		requestSender.on('@errorresponse', response => {
			this.emit('failed', {
				originator: 'remote',
				response,
			});
		});

		requestSender.on('@transporterror', () => {
			this.emit('@transporterror');
		});

		requestSender.on('@requesttimeout', () => {
			this.emit('@requesttimeout');
		});

		requestSender.on('@dialogerror', () => {
			this.emit('@dialogerror');
		});

		requestSender.send();
	}

	/**
	 * Take over a received INFO request, answering it with a 200.
	 *
	 * @internal
	 */
	initIncoming(request: IncomingRequest): void {
		this.#direction = 'incoming';
		this.request = request;

		request.reply(200);

		this.#contentType = request.hasHeader('Content-Type')
			? request.getHeader('Content-Type')!.toLowerCase()
			: undefined;
		this.#body = request.body;

		this.emit('@newinfo', { originator: 'remote', request });
	}
}

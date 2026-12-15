/**
 * Application data carried in SIP INFO requests.
 *
 * @module RTCSession/Info
 */

import { type Direction, Method, type Originator } from '../Constants';
import type { GetRequestSender } from '../Dialog/RequestSender';
import { EnhancedEventEmitter } from '../enhancedEvents';
import type { IncomingRequest, IncomingResponse } from '../SIPMessage';
import * as Utils from '../Utils';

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
 * The events an {@link Info} emits.
 */
export type InfoEventMap = {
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
	'@newinfo': [originator: Originator, request: IncomingRequest | undefined];
	/**
	 * @internal
	 */
	'@getrequestsender': GetRequestSender;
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
	 * Whole `Name: value` header field lines to add to the INFO.
	 */
	extraHeaders?: string[] | null;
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
export class Info extends EnhancedEventEmitter<InfoEventMap> {
	#direction?: Direction;
	#contentType?: string;
	#body?: string;
	/**
	 * The received INFO request, only set on an incoming one.
	 */
	request?: IncomingRequest;

	/**
	 * Whether the INFO was sent or received.
	 */
	get direction(): Direction | null {
		return this.#direction ?? null;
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
	send(
		contentType: string,
		body?: string,
		options: SendInfoOptions = {}
	): void {
		this.#direction = 'outgoing';

		if (contentType === undefined) {
			throw new TypeError('Not enough arguments');
		}

		this.#contentType = contentType;
		this.#body = body;

		const extraHeaders = Utils.cloneArray(options.extraHeaders);

		extraHeaders.push(`Content-Type: ${contentType}`);

		this.emit('@newinfo', 'local', this.request);

		this.emit(
			'@getrequestsender',
			Method.INFO,
			{
				extraHeaders,
				body,
			},
			requestSender => {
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
		);
	}

	/**
	 * Take over a received INFO request, answering it with a 200.
	 *
	 * @internal
	 */
	init_incoming(request: IncomingRequest): void {
		this.#direction = 'incoming';
		this.request = request;

		request.reply(200);

		this.#contentType = request.hasHeader('Content-Type')
			? request.getHeader('Content-Type')!.toLowerCase()
			: undefined;
		this.#body = request.body;

		this.emit('@newinfo', 'remote', request);
	}
}

/**
 * Application data carried in SIP INFO requests.
 *
 * @module RTCSession/Info
 */

import { type Direction, Method, type Originator } from '../Constants';
import type { DialogSendRequestOptions } from '../Dialog';
import { EnhancedEventEmitter } from '../enhancedEvents';
import { InvalidStateError } from '../Exceptions';
import { Status } from '../RTCSession';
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
	succeeded: (event: InfoEvent) => void;
	/**
	 * The INFO got no positive final response.
	 */
	failed: (event: InfoEvent) => void;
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
 * The `RTCSession` surface an info depends on.
 *
 * TODO: Replace with `import type { RTCSession } from '../RTCSession'` once
 * `RTCSession` is ported to TypeScript.
 *
 * @internal
 */
export interface InfoSession {
	readonly status: Status;

	sendRequest(method: string, options?: DialogSendRequestOptions): void;
	newInfo(data: {
		originator: Originator;
		info: Info;
		request: IncomingRequest | undefined;
	}): void;
	onTransportError(): void;
	onRequestTimeout(): void;
	onDialogError(): void;
}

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
export class Info extends EnhancedEventEmitter {
	#session: InfoSession;
	#direction?: Direction;
	#contentType?: string;
	#body?: string;
	/**
	 * The received INFO request, only set on an incoming one.
	 */
	request?: IncomingRequest;

	/**
	 * @param session - The call the INFO belongs to.
	 *
	 * @internal
	 */
	constructor(session: InfoSession) {
		super();

		this.#session = session;
	}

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
	 * - {@link InvalidStateError} if the session is neither confirmed nor
	 *   waiting for the ACK.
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

		// Check RTCSession Status.
		if (
			this.#session.status !== Status.CONFIRMED &&
			this.#session.status !== Status.WAITING_FOR_ACK
		) {
			throw new InvalidStateError(this.#session.status);
		}

		this.#contentType = contentType;
		this.#body = body;

		const extraHeaders = Utils.cloneArray(options.extraHeaders);

		extraHeaders.push(`Content-Type: ${contentType}`);

		this.#session.newInfo({
			originator: 'local',
			info: this,
			request: this.request,
		});

		this.#session.sendRequest(Method.INFO, {
			extraHeaders,
			eventHandlers: {
				onSuccessResponse: response => {
					this.emit('succeeded', {
						originator: 'remote',
						response,
					});
				},
				onErrorResponse: response => {
					this.emit('failed', {
						originator: 'remote',
						response,
					});
				},
				onTransportError: () => {
					this.#session.onTransportError();
				},
				onRequestTimeout: () => {
					this.#session.onRequestTimeout();
				},
				onDialogError: () => {
					this.#session.onDialogError();
				},
			},
			body,
		});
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

		this.#session.newInfo({
			originator: 'remote',
			info: this,
			request,
		});
	}
}

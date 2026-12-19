/**
 * The transferor side of a call transfer.
 *
 * @module RTCSession/ReferSubscriber
 */

import { Cause } from '../common.js';
import { Method } from '../constants.js';
import type { DialogId } from '../Dialog.js';
import type { CreateRequestSender } from '../Dialog/RequestSender.js';
import { EnhancedEventEmitter } from '../enhancedEvents.js';
import * as grammar from '../grammar.js';
import { Logger } from '../Logger.js';
import type { IncomingRequest, IncomingResponse } from '../SIPMessage.js';
import { URI } from '../URI.js';
import * as utils from '../utils.js';

const logger = new Logger('RTCSession:ReferSubscriber');

/**
 * Reported when the REFER got a final positive response.
 */
export type ReferRequestSucceededEvent = {
	/**
	 * The 2xx response that accepted the REFER.
	 */
	response: IncomingResponse;
};

/**
 * Reported when the REFER was not accepted.
 */
export type ReferRequestFailedEvent = {
	/**
	 * Why the REFER failed.
	 */
	cause: Cause;
	/**
	 * The response that failed the REFER, or `undefined` when the request
	 * never got one.
	 */
	response?: IncomingResponse;
};

/**
 * Reported for each NOTIFY the peer sends about how the transfer is going.
 */
export type ReferNotifyEvent = {
	/**
	 * The NOTIFY that arrived.
	 */
	request: IncomingRequest;
	/**
	 * Status line of the `message/sipfrag` body of the NOTIFY, so the status
	 * the transferred call has reached.
	 */
	statusLine: grammar.StatusLine;
};

/**
 * The events a {@link ReferSubscriber} emits.
 */
export type ReferSubscriberEvents = {
	/**
	 * The REFER got a positive final response, so the peer took the transfer
	 * on.
	 */
	requestSucceeded: [event: ReferRequestSucceededEvent];
	/**
	 * The REFER got no positive final response.
	 */
	requestFailed: [event: ReferRequestFailedEvent];
	/**
	 * The REFER was challenged and sent again, so {@link ReferSubscriber.id}
	 * has changed.
	 */
	authenticated: [];
	/**
	 * A NOTIFY reported a 100, so the transferred call is being placed.
	 */
	trying: [event: ReferNotifyEvent];
	/**
	 * A NOTIFY reported another provisional status, so the transferred call
	 * is ringing.
	 */
	progress: [event: ReferNotifyEvent];
	/**
	 * A NOTIFY reported a 2xx, so the transferred call was answered.
	 */
	accepted: [event: ReferNotifyEvent];
	/**
	 * A NOTIFY reported a failure, so the transferred call never got
	 * established.
	 */
	failed: [event: ReferNotifyEvent];
};

/**
 * The listeners the application registers through the `eventHandlers` option
 * of `send()`.
 */
export type ReferSubscriberEventHandlers = {
	[K in keyof ReferSubscriberEvents]: (
		...args: ReferSubscriberEvents[K]
	) => void;
};

/**
 * What is read of the session a transfer asks to replace, which is what
 * names its dialog in the Replaces header field.
 *
 * @internal
 */
export interface ReplacedSession {
	readonly dialog?: { id: DialogId };
	readonly request?: { callId?: string };
	readonly fromTag?: string;
	readonly toTag?: string;
}

/**
 * What a refer subscriber is built with.
 *
 * @internal
 */
export type ReferSubscriberOptions = {
	/**
	 * Our own address, which the REFER is referred by.
	 */
	localUri: URI;
	/**
	 * Builds the sender that sends the REFER.
	 */
	createRequestSender: CreateRequestSender;
	/**
	 * The address the call puts in its Contact header field.
	 */
	contact?: string;
};

/**
 * Options accepted by `sendRefer()`.
 */
export type SendReferOptions = {
	/**
	 * Who to transfer the call to.
	 */
	target: URI | string;
	/**
	 * Whole `Name: value` header field lines to add to the REFER.
	 */
	extraHeaders?: string[];
	/**
	 * Listeners registered before the REFER is sent, so that no event is
	 * missed.
	 */
	eventHandlers?: Partial<ReferSubscriberEventHandlers>;
	/**
	 * Session the transfer is to replace, which adds a `Replaces` parameter to
	 * the Refer-To URI per
	 * [RFC 3891](https://datatracker.ietf.org/doc/html/rfc3891).
	 */
	replaces?: ReplacedSession;
};

/**
 * Asks the peer to transfer the call, by sending a REFER and following the
 * NOTIFY requests that report how it goes, per
 * [RFC 3515](https://datatracker.ietf.org/doc/html/rfc3515).
 *
 * @remarks
 * - Applications get one from `RTCSession.refer()`.
 *
 * @example
 * ```ts
 * session.refer({
 *   target: 'sip:carol@example.com',
 *   eventHandlers: {
 *     accepted: () => console.log('transfer accepted'),
 *     failed: () => console.log('transfer failed'),
 *   },
 * });
 * ```
 */
export class ReferSubscriber extends EnhancedEventEmitter<ReferSubscriberEvents> {
	readonly #createRequestSender: CreateRequestSender;
	readonly #localUri: URI;
	readonly #contact?: string;
	#id?: number;

	/**
	 * @remarks
	 * - Built by the `RTCSession`. The application must not build one.
	 *
	 * @internal
	 */
	constructor({
		localUri,
		createRequestSender,
		contact,
	}: ReferSubscriberOptions) {
		super();

		this.#createRequestSender = createRequestSender;
		this.#localUri = localUri;
		this.#contact = contact;
	}

	/**
	 * Sequence number of the REFER, which is the `id` parameter of the Event
	 * header field of the NOTIFY requests that answer it.
	 *
	 * @remarks
	 * - `undefined` until the REFER is sent, and renewed when the REFER is
	 *   challenged, which the `authenticated` event reports.
	 */
	get id(): number | undefined {
		return this.#id;
	}

	/**
	 * Ask the peer to transfer the call to the given target.
	 *
	 * @remarks
	 * - Called by the `RTCSession`. Applications ask for a transfer through
	 *   its `refer()` instead.
	 *
	 * @internal
	 */
	sendRefer(options: SendReferOptions): void {
		logger.debug('sendRefer()');

		const { target } = options;
		const extraHeaders = utils.cloneArray(options.extraHeaders);
		const eventHandlers = utils.cloneObject(options.eventHandlers);

		// Set event handlers. They are registered one by one, rather than by
		// iterating the object, so that each listener keeps the signature of the
		// event it is registered for.
		if (eventHandlers.requestSucceeded) {
			this.on('requestSucceeded', eventHandlers.requestSucceeded);
		}

		if (eventHandlers.requestFailed) {
			this.on('requestFailed', eventHandlers.requestFailed);
		}

		if (eventHandlers.authenticated) {
			this.on('authenticated', eventHandlers.authenticated);
		}

		if (eventHandlers.trying) {
			this.on('trying', eventHandlers.trying);
		}

		if (eventHandlers.progress) {
			this.on('progress', eventHandlers.progress);
		}

		if (eventHandlers.accepted) {
			this.on('accepted', eventHandlers.accepted);
		}

		if (eventHandlers.failed) {
			this.on('failed', eventHandlers.failed);
		}

		// Replaces URI header field.
		let replaces = undefined;

		if (options.replaces) {
			const dialog = options.replaces.dialog;

			// RFC 3891 section 3: to-tag is the remote tag and from-tag the local
			// tag of the dialog to replace, whoever sent the initial INVITE.
			if (dialog) {
				replaces = dialog.id.callId;
				replaces += `;to-tag=${dialog.id.remoteTag}`;
				replaces += `;from-tag=${dialog.id.localTag}`;
			} else {
				replaces = `${options.replaces.request?.callId}`;
				replaces += `;to-tag=${options.replaces.toTag}`;
				replaces += `;from-tag=${options.replaces.fromTag}`;
			}

			replaces = encodeURIComponent(replaces);
		}

		// Refer-To header field.
		const referTo = `Refer-To: <${target}${replaces ? `?Replaces=${replaces}` : ''}>`;

		extraHeaders.push(referTo);

		// Referred-By header field (if not already present).
		if (
			!extraHeaders.some(header =>
				header.toLowerCase().startsWith('referred-by:')
			)
		) {
			const uri = this.#localUri;

			const referredBy = `Referred-By: <${uri.scheme}:${uri.user}@${uri.host}>`;

			extraHeaders.push(referredBy);
		}

		extraHeaders.push(`Contact: ${this.#contact}`);

		const requestSender = this.#createRequestSender(Method.REFER, {
			extraHeaders,
		});

		if (!requestSender) {
			this.#requestFailed({ cause: Cause.DIALOG_ERROR });

			return;
		}

		requestSender.on('@successresponse', response => {
			this.#requestSucceeded(response);
		});

		requestSender.on('@errorresponse', response => {
			this.#requestFailed({ cause: Cause.REJECTED, response });
		});

		requestSender.on('@transporterror', () => {
			this.#requestFailed({ cause: Cause.CONNECTION_ERROR });
		});

		requestSender.on('@requesttimeout', () => {
			this.#requestFailed({ cause: Cause.REQUEST_TIMEOUT });
		});

		requestSender.on('@dialogerror', () => {
			this.#requestFailed({ cause: Cause.DIALOG_ERROR });
		});

		requestSender.on('@authenticated', authenticatedRequest => {
			this.#id = authenticatedRequest.cseq;
			this.emit('authenticated');
		});

		requestSender.send();

		this.#id = requestSender.request.cseq;
	}

	/**
	 * Take over a NOTIFY reporting how the transfer is going.
	 *
	 * @remarks
	 * - A NOTIFY with no body, or one whose body does not start with a status
	 *   line, is discarded, so no event is reported for it.
	 *
	 * @internal
	 */
	receiveNotify(request: IncomingRequest): void {
		logger.debug('receiveNotify()');

		if (!request.body) {
			return;
		}

		const statusLine: grammar.StatusLine | -1 = grammar.parse(
			request.body.trim().split('\r\n', 1)[0]!,
			'Status_Line'
		);

		if (statusLine === -1) {
			logger.debug(
				`receiveNotify() | error parsing NOTIFY body: "${request.body}"`
			);

			return;
		}

		const statusCode = statusLine.statusCode;

		if (statusCode === 100) {
			this.emit('trying', { request, statusLine });
		} else if (statusCode < 200) {
			this.emit('progress', { request, statusLine });
		} else if (statusCode < 300) {
			this.emit('accepted', { request, statusLine });
		} else {
			this.emit('failed', { request, statusLine });
		}
	}

	#requestSucceeded(response: IncomingResponse): void {
		logger.debug('REFER succeeded');

		this.emit('requestSucceeded', {
			response,
		});
	}

	#requestFailed(event: ReferRequestFailedEvent): void {
		logger.debug('REFER failed');

		this.emit('requestFailed', event);
	}
}

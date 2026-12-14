/**
 * The transferor side of a call transfer.
 *
 * @module RTCSession/ReferSubscriber
 */

import { Cause, Method } from '../Constants';
import type { DialogId, DialogSendRequestOptions } from '../Dialog';
import { EnhancedEventEmitter } from '../enhancedEvents';
import * as Grammar from '../Grammar';
import { Logger } from '../Logger';
import type {
	IncomingRequest,
	IncomingResponse,
	OutgoingRequest,
} from '../SIPMessage';
import { URI } from '../URI';
import * as Utils from '../Utils';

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
	 * The response that failed the REFER, or `null` when the request never
	 * got one.
	 */
	response: IncomingResponse | null;
	/**
	 * Why the REFER failed.
	 */
	cause: Cause;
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
	status_line: Grammar.StatusLine;
};

/**
 * The events a {@link ReferSubscriber} emits.
 */
export type ReferSubscriberEventMap = {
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
	[K in keyof ReferSubscriberEventMap]: (
		...args: ReferSubscriberEventMap[K]
	) => void;
};

/**
 * The `RTCSession` surface the session to be replaced is read through.
 *
 * TODO: Replace with `import type { RTCSession } from '../RTCSession'` once
 * `RTCSession` is ported to TypeScript.
 *
 * @internal
 */
export interface ReplacedSession {
	readonly dialog: { id: DialogId } | null;
	readonly request: { call_id?: string } | null;
	readonly from_tag: string | null;
	readonly to_tag: string | null;
}

/**
 * Options accepted by `sendRefer()`.
 */
export type SendReferOptions = {
	/**
	 * Whole `Name: value` header field lines to add to the REFER.
	 */
	extraHeaders?: string[] | null;
	/**
	 * Listeners registered before the REFER is sent, so that no event is
	 * missed.
	 */
	eventHandlers?: Partial<ReferSubscriberEventHandlers> | null;
	/**
	 * Session the transfer is to replace, which adds a `Replaces` parameter to
	 * the Refer-To URI per
	 * [RFC 3891](https://datatracker.ietf.org/doc/html/rfc3891).
	 */
	replaces?: ReplacedSession | null;
};

/**
 * The `RTCSession` surface a refer subscriber depends on.
 *
 * TODO: Replace with `import type { RTCSession } from '../RTCSession'` once
 * `RTCSession` is ported to TypeScript.
 *
 * @internal
 */
export interface ReferSubscriberSession {
	readonly contact: string | null;
	readonly ua: {
		readonly configuration: { uri: URI };
	};

	sendRequest(
		method: string,
		options?: DialogSendRequestOptions
	): OutgoingRequest | undefined;
}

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
 * session.refer('sip:carol@example.com', {
 *   eventHandlers: {
 *     accepted: () => console.log('transfer accepted'),
 *     failed: () => console.log('transfer failed'),
 *   },
 * });
 * ```
 */
export class ReferSubscriber extends EnhancedEventEmitter {
	#session: ReferSubscriberSession;
	#id?: number;

	/**
	 * @param session - The call to be transferred.
	 *
	 * @internal
	 */
	constructor(session: ReferSubscriberSession) {
		super();

		this.#session = session;
	}

	/**
	 * Sequence number of the REFER, which is the `id` parameter of the Event
	 * header field of the NOTIFY requests that answer it.
	 *
	 * @remarks
	 * - `null` until the REFER is sent, and renewed when the REFER is
	 *   challenged, which the `authenticated` event reports.
	 */
	get id(): number | null {
		return this.#id ?? null;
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
	sendRefer(target: URI | string, options: SendReferOptions = {}): void {
		logger.debug('sendRefer()');

		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const eventHandlers = Utils.cloneObject(options.eventHandlers);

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
		let replaces = null;

		if (options.replaces) {
			const dialog = options.replaces.dialog;

			// RFC 3891 section 3: to-tag is the remote tag and from-tag the local
			// tag of the dialog to replace, whoever sent the initial INVITE.
			if (dialog) {
				replaces = dialog.id.call_id;
				replaces += `;to-tag=${dialog.id.remote_tag}`;
				replaces += `;from-tag=${dialog.id.local_tag}`;
			} else {
				replaces = `${options.replaces.request?.call_id}`;
				replaces += `;to-tag=${options.replaces.to_tag}`;
				replaces += `;from-tag=${options.replaces.from_tag}`;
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
			const uri = this.#session.ua.configuration.uri;

			const referredBy = `Referred-By: <${uri.scheme}:${uri.user}@${uri.host}>`;

			extraHeaders.push(referredBy);
		}

		extraHeaders.push(`Contact: ${this.#session.contact}`);

		const request = this.#session.sendRequest(Method.REFER, {
			extraHeaders,
			eventHandlers: {
				onSuccessResponse: response => {
					this.#requestSucceeded(response);
				},
				onErrorResponse: response => {
					this.#requestFailed(response, Cause.REJECTED);
				},
				onTransportError: () => {
					this.#requestFailed(null, Cause.CONNECTION_ERROR);
				},
				onRequestTimeout: () => {
					this.#requestFailed(null, Cause.REQUEST_TIMEOUT);
				},
				onDialogError: () => {
					this.#requestFailed(null, Cause.DIALOG_ERROR);
				},
				onAuthenticated: authenticated_request => {
					this.#id = authenticated_request.cseq;
					this.emit('authenticated');
				},
			},
		});

		// The session only builds a refer subscriber once it holds a dialog, so
		// the REFER was certainly sent.
		this.#id = request!.cseq;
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

		const status_line: Grammar.StatusLine | -1 = Grammar.parse(
			request.body.trim().split('\r\n', 1)[0]!,
			'Status_Line'
		);

		if (status_line === -1) {
			logger.debug(
				`receiveNotify() | error parsing NOTIFY body: "${request.body}"`
			);

			return;
		}

		// The grammar only accepts a three digit status code, so matching the
		// written form tells the ranges apart.
		const status_code = String(status_line.status_code);

		switch (true) {
			case /^100$/.test(status_code): {
				this.emit('trying', {
					request,
					status_line,
				});

				break;
			}

			case /^1[0-9]{2}$/.test(status_code): {
				this.emit('progress', {
					request,
					status_line,
				});

				break;
			}

			case /^2[0-9]{2}$/.test(status_code): {
				this.emit('accepted', {
					request,
					status_line,
				});

				break;
			}

			default: {
				this.emit('failed', {
					request,
					status_line,
				});

				break;
			}
		}
	}

	#requestSucceeded(response: IncomingResponse): void {
		logger.debug('REFER succeeded');

		this.emit('requestSucceeded', {
			response,
		});
	}

	#requestFailed(response: IncomingResponse | null, cause: Cause): void {
		logger.debug('REFER failed');

		this.emit('requestFailed', {
			response: response || null,
			cause,
		});
	}
}

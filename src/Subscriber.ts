/**
 * The subscriber side of a subscription.
 *
 * @module Subscriber
 */

import { Method } from './constants.js';
import { Dialog, type DialogId } from './Dialog.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { InvalidStateError } from './exceptions.js';
import * as grammar from './grammar.js';
import { Logger } from './Logger.js';
import { RequestSender } from './RequestSender.js';
import {
	type IncomingRequest,
	type IncomingResponse,
	OutgoingRequest,
	type OutgoingRequestParams,
} from './SIPMessage.js';
import { Status as UAStatus } from './UA.js';
import type { UACore } from './UACore.js';
import { URI } from './URI.js';
import * as utils from './utils.js';

export type { DialogId } from './Dialog.js';

const logger = new Logger('Subscriber');

/**
 * Why the subscription ended, as reported by the `terminated` event.
 */
export enum TerminationCode {
	/**
	 * No response to a SUBSCRIBE arrived before its transaction timed out.
	 */
	SUBSCRIBE_RESPONSE_TIMEOUT = 0,
	/**
	 * A SUBSCRIBE could not be sent because the transport failed.
	 */
	SUBSCRIBE_TRANSPORT_ERROR = 1,
	/**
	 * A SUBSCRIBE was answered with a failure response.
	 */
	SUBSCRIBE_NON_OK_RESPONSE = 2,
	/**
	 * A SUBSCRIBE was accepted with a 2xx carrying no Contact header field,
	 * which leaves no dialog to run the subscription in.
	 */
	SUBSCRIBE_WRONG_OK_RESPONSE = 3,
	/**
	 * A SUBSCRIBE was challenged and the configured credentials did not
	 * answer the challenge.
	 */
	SUBSCRIBE_AUTHENTICATION_FAILED = 4,
	/**
	 * The final NOTIFY did not arrive within 32 seconds of the un-SUBSCRIBE
	 * being accepted.
	 */
	UNSUBSCRIBE_TIMEOUT = 5,
	/**
	 * The notifier ended the subscription, with a NOTIFY whose
	 * Subscription-State header field reads `terminated`.
	 */
	FINAL_NOTIFY_RECEIVED = 6,
	/**
	 * A NOTIFY arrived that the subscription cannot take: one with no Event
	 * or Subscription-State header field, one whose Event does not match the
	 * SUBSCRIBE, or one whose subscription state is not a known one.
	 */
	WRONG_NOTIFY_RECEIVED = 7,
	/**
	 * The UA was stopped while the un-SUBSCRIBE waited for its final NOTIFY,
	 * which a stopped UA would drop.
	 */
	UA_STOPPED = 8,
}

/**
 * State of the subscription.
 *
 * @remarks
 * - `INIT` until `subscribe()` sends the initial SUBSCRIBE, then
 *   `WAITING_NOTIFY` until the first NOTIFY says whether it is `PENDING` or
 *   `ACTIVE`.
 */
export enum State {
	/**
	 * The notifier took the subscription but is not reporting the event yet.
	 */
	PENDING = 0,
	/**
	 * The notifier is reporting the event.
	 */
	ACTIVE = 1,
	/**
	 * The subscription is over and the subscriber is of no further use.
	 */
	TERMINATED = 2,
	/**
	 * Built, with nothing sent yet.
	 */
	INIT = 3,
	/**
	 * The initial SUBSCRIBE went out and the first NOTIFY, the one saying
	 * whether the subscription is pending or active, has not arrived.
	 */
	WAITING_NOTIFY = 4,
}

// RFC 6665 3.1.1, default expires value.
const DEFAULT_EXPIRES_SEC = 900;

// How long to wait for the final NOTIFY once the un-SUBSCRIBE is accepted.
const FINAL_NOTIFY_TIMEOUT_SEC = 32;

/**
 * Reported when the subscription ends, for whatever reason.
 */
export type SubscriberTerminatedEvent = {
	/**
	 * Why the subscription ended.
	 */
	terminationCode: TerminationCode;
	/**
	 * Reason parameter of the Subscription-State header field of the final
	 * NOTIFY, when one carried it.
	 */
	reason?: string;
	/**
	 * Its `retry-after` parameter, in seconds.
	 */
	retryAfter?: number;
	/**
	 * The negative response that ended the subscription, when one did.
	 */
	response?: IncomingResponse;
};

/**
 * Reported for each NOTIFY carrying a body.
 */
export type SubscriberNotifyEvent = {
	/**
	 * Whether this is the last NOTIFY of the subscription.
	 */
	isFinal: boolean;
	/**
	 * The NOTIFY request itself.
	 */
	request: IncomingRequest;
	/**
	 * Body of the NOTIFY.
	 */
	body: string;
	/**
	 * Value of its Content-Type header field.
	 */
	contentType?: string;
};

/**
 * The events a {@link Subscriber} emits.
 */
export type SubscriberEvents = {
	/**
	 * The notifier has not accepted the subscription yet.
	 */
	pending: [];
	/**
	 * The initial SUBSCRIBE got a 2xx response.
	 */
	accepted: [];
	/**
	 * The notifier has accepted the subscription.
	 */
	active: [];
	/**
	 * The subscription ended, for whatever reason.
	 */
	terminated: [event: SubscriberTerminatedEvent];
	/**
	 * A NOTIFY carrying a body arrived.
	 */
	notify: [event: SubscriberNotifyEvent];
	// Private events.
	/**
	 * @internal
	 */
	'@new': [];
	/**
	 * @internal
	 */
	'@closed': [];
};

/**
 * Options accepted by the constructor.
 */
export type SubscriberOptions = {
	/**
	 * Who to subscribe to.
	 */
	target: string | URI;
	/**
	 * Value of the Event header field, so the event name optionally followed
	 * by `;id=xxx`.
	 */
	eventName: string;
	/**
	 * Value of the Accept header field.
	 */
	accept: string;
	/**
	 * How long (in seconds) to ask the subscription to last.
	 *
	 * @defaultValue `900`
	 */
	expires?: number;
	/**
	 * Value of the Content-Type header field, needed only to subscribe with
	 * a body.
	 */
	contentType?: string;
	/**
	 * Value of the Allow-Events header field.
	 */
	allowEvents?: string;
	/**
	 * Parameters of the initial SUBSCRIBE, which take priority over the ones
	 * the UA is configured with.
	 *
	 * @remarks
	 * - `fromTag`, `toTag` and `callId` are always the subscriber's own.
	 */
	params?: OutgoingRequestParams;
	/**
	 * Whole `Name: value` header field lines to add to every SUBSCRIBE. A
	 * `Contact` among them replaces the one the UA would use.
	 */
	extraHeaders?: string[];
};

// A SUBSCRIBE held back until the dialog exists.
type QueuedSubscribe = {
	headers: string[];
	body?: string;
};

/**
 * Subscribes to an event the peer reports, and follows the NOTIFY requests
 * that carry it, per
 * [RFC 6665](https://datatracker.ietf.org/doc/html/rfc6665).
 *
 * @remarks
 * - Applications get one from `UA.subscribe()`, and nothing is sent until
 *   {@link Subscriber.subscribe} is called.
 *
 * @example
 * ```ts
 * const subscriber = ua.subscribe({
 *   target: 'sip:bob@example.com',
 *   eventName: 'presence',
 *   accept: 'application/pidf+xml',
 * });
 *
 * subscriber.on('notify', ({ body }) => console.log(body));
 * subscriber.subscribe();
 * ```
 */
export class Subscriber extends EnhancedEventEmitter<SubscriberEvents> {
	readonly #ua: UACore;
	readonly #target: URI;
	readonly #expires: number;
	readonly #contentType?: string;
	readonly #params: OutgoingRequestParams;
	#state: State = State.INIT;
	#dialog?: Dialog;
	// Whether the 2xx response to the initial SUBSCRIBE was already processed.
	#accepted = false;
	// CSeq of the initial SUBSCRIBE. The dialog created by an early NOTIFY
	// must continue this sequence (RFC 6665 4.1.2.4).
	#initialCseq?: number;
	// To refresh subscription.
	#expiresTimer?: ReturnType<typeof setTimeout>;
	#expiresTimestamp?: number;
	// To prevent duplicate terminated call.
	#terminated = false;
	readonly #eventName: string;
	readonly #eventId?: string;
	readonly #headers: string[];
	// To enqueue SUBSCRIBE requests created before the reception of the
	// initial subscribe OK response.
	#queue: QueuedSubscribe[] = [];
	#data: unknown = {};

	/**
	 * @param ua - The UA that sends the SUBSCRIBE.
	 * @param target - Who to subscribe to.
	 * @param eventName - Value of the Event header field, so the event name
	 *   optionally followed by `;id=xxx`.
	 * @param accept - Value of the Accept header field.
	 * @param options - What the subscriber sends the SUBSCRIBE with.
	 *
	 * @throws
	 * - `TypeError` if `target`, `eventName` or `accept` is missing, if
	 *   `eventName` is not a valid Event header field value, or if `target`
	 *   is not a valid target.
	 *
	 * @remarks
	 * - What `ua.subscribe()` calls. The application must not call it.
	 *
	 * @internal
	 */
	constructor(ua: UACore, options: SubscriberOptions) {
		logger.debug('new');

		super();

		let { expires } = options;
		const {
			target,
			eventName,
			accept,
			contentType,
			allowEvents,
			params,
			extraHeaders,
		} = options;

		// Check that arguments are defined.
		if (!target) {
			throw new TypeError('Not enough arguments: Missing target');
		}

		if (!eventName) {
			throw new TypeError('Not enough arguments: Missing eventName');
		}

		if (!accept) {
			throw new TypeError('Not enough arguments: Missing accept');
		}

		const eventHeader: grammar.EventHeader | -1 = grammar.parse(
			eventName,
			'Event'
		);

		if (eventHeader === -1) {
			throw new TypeError('Missing Event header field');
		}

		this.#ua = ua;

		const normalized = utils.normalizeTarget(target, this.#ua.hostPortParams);

		if (!normalized) {
			throw new TypeError(`Invalid target: ${target.toString()}`);
		}

		this.#target = normalized;

		if (expires === undefined || !utils.isDecimal(expires) || expires <= 0) {
			expires = DEFAULT_EXPIRES_SEC;
		}

		this.#expires = expires;

		// Used to subscribe with body.
		this.#contentType = contentType;

		// Set initial subscribe parameters.
		this.#params = utils.cloneObject(params);

		if (!this.#params.fromUri) {
			this.#params.fromUri = this.#ua.configuration.uri;
		}

		this.#params.fromTag = utils.newTag();
		this.#params.toTag = undefined;
		this.#params.callId = utils.createRandomToken(20);

		// Create subscribe cseq if not defined custom cseq.
		if (this.#params.cseq === undefined) {
			this.#params.cseq = Math.floor(Math.random() * 10000 + 1);
		}

		this.#eventName = eventHeader.event;
		this.#eventId = eventHeader.params?.get('id');

		let eventValue = this.#eventName;

		if (this.#eventId) {
			eventValue += `;id=${this.#eventId}`;
		}

		this.#headers = utils.cloneArray(extraHeaders);
		this.#headers = this.#headers.concat([
			`Event: ${eventValue}`,
			`Expires: ${this.#expires}`,
			`Accept: ${accept}`,
		]);

		if (!this.#headers.find(header => header.startsWith('Contact'))) {
			const contact = `Contact: ${this.#ua.contact.toString()}`;

			this.#headers.push(contact);
		}

		if (allowEvents) {
			this.#headers.push(`Allow-Events: ${allowEvents}`);
		}
	}

	/**
	 * State of the subscription.
	 */
	get state(): State {
		return this.#state;
	}

	/**
	 * Id of the dialog the subscription runs in, or `undefined` until the
	 * notifier answers the initial SUBSCRIBE.
	 */
	get id(): DialogId | undefined {
		return this.#dialog ? this.#dialog.id : undefined;
	}

	/**
	 * Anything the application wants to keep along with the subscriber.
	 */
	get data(): unknown {
		return this.#data;
	}

	/**
	 * Replaces whatever was kept along with the subscriber.
	 */
	set data(data: unknown) {
		this.#data = data;
	}

	/**
	 * @internal
	 */
	onRequestTimeout(): void {
		this.#terminateDialog({
			terminationCode: TerminationCode.SUBSCRIBE_RESPONSE_TIMEOUT,
		});
	}

	/**
	 * @internal
	 */
	onTransportError(): void {
		this.#terminateDialog({
			terminationCode: TerminationCode.SUBSCRIBE_TRANSPORT_ERROR,
		});
	}

	/**
	 * Whether this subscriber is still waiting for the NOTIFY that creates
	 * the subscription dialog and the given NOTIFY belongs to its initial
	 * SUBSCRIBE.
	 *
	 * @param callId - Call-ID of the received NOTIFY.
	 * @param toTag - To tag of the received NOTIFY.
	 *
	 * @remarks
	 * - Called by the `UA`. The application must not call it.
	 * - [RFC 6665 Section 4.1.2.4](https://datatracker.ietf.org/doc/html/rfc6665#section-4.1.2.4):
	 *   the first NOTIFY may arrive before the 2xx response to the initial
	 *   SUBSCRIBE, in which case it is the one creating the dialog.
	 *
	 * @internal
	 */
	matchEarlyNotify(callId?: string, toTag?: string): boolean {
		return (
			this.#dialog === undefined &&
			this.#state === State.WAITING_NOTIFY &&
			callId === this.#params.callId &&
			toTag === this.#params.fromTag
		);
	}

	/**
	 * Take over the NOTIFY that arrived before the 2xx response to the
	 * initial SUBSCRIBE, which creates the subscription dialog.
	 *
	 * @remarks
	 * - Called by the `UA`. The application must not call it.
	 *
	 * @internal
	 */
	receiveEarlyNotify(request: IncomingRequest): void {
		let dialog;

		try {
			dialog = this.#ua.createDialog(request, 'UAS');
		} catch {
			// NOTIFY without Contact.
			request.reply(400);

			return;
		}

		// The dialog is created by an incoming request, so it has no local
		// sequence number yet. Continue the sequence of the initial SUBSCRIBE,
		// otherwise the refresh would use a random (possibly lower) CSeq.
		dialog.localSeqnum = this.#initialCseq;

		dialog.on('@request', received => {
			this.receiveRequest(received);
		});

		this.#dialog = dialog;

		logger.debug('dialog created by the NOTIFY preceding the SUBSCRIBE 2xx');

		dialog.receiveRequest(request);
	}

	/**
	 * Take over a request the dialog received.
	 *
	 * @remarks
	 * - Called by the `Dialog`. The application must not call it.
	 * - Anything other than a NOTIFY is answered 405.
	 *
	 * @internal
	 */
	receiveRequest(request: IncomingRequest): void {
		if (request.method !== Method.NOTIFY) {
			logger.warn('received non-NOTIFY request');
			request.reply(405);

			return;
		}

		// RFC 6665 8.2.1. Check if event header matches.
		const eventHeader = request.parseHeader<grammar.EventHeader>('Event');

		if (!eventHeader) {
			logger.warn('missing Event header');
			request.reply(400);
			this.#terminateDialog({
				terminationCode: TerminationCode.WRONG_NOTIFY_RECEIVED,
			});

			return;
		}

		const eventName = eventHeader.event;
		const eventId = eventHeader.params?.get('id');

		if (eventName !== this.#eventName || eventId !== this.#eventId) {
			logger.warn('Event header does not match the one in SUBSCRIBE request');
			request.reply(489);
			this.#terminateDialog({
				terminationCode: TerminationCode.WRONG_NOTIFY_RECEIVED,
			});

			return;
		}

		// Process Subscription-State header.
		const subsState =
			request.parseHeader<grammar.SubscriptionStateHeader>(
				'subscription-state'
			);

		if (!subsState) {
			logger.warn('missing Subscription-State header');
			request.reply(400);
			this.#terminateDialog({
				terminationCode: TerminationCode.WRONG_NOTIFY_RECEIVED,
			});

			return;
		}

		const newState = this.#parseSubscriptionState(subsState.state);

		if (newState === undefined) {
			logger.warn(
				`Invalid Subscription-State header value: ${subsState.state}`
			);
			request.reply(400);
			this.#terminateDialog({
				terminationCode: TerminationCode.WRONG_NOTIFY_RECEIVED,
			});

			return;
		}

		request.reply(200);

		const prevState = this.#state;

		if (prevState !== State.TERMINATED && newState !== State.TERMINATED) {
			this.#state = newState;

			if (subsState.expires !== undefined) {
				const expires = subsState.expires;
				const expiresTimestamp = new Date().getTime() + expires * 1000;
				const maxTimeDeviation = 2000;

				// Expiration time is shorter and the difference is not too small.
				// Before the first refresh is scheduled there is no timestamp to
				// compare against, and nothing to bring forward either.
				if (
					this.#expiresTimestamp !== undefined &&
					this.#expiresTimestamp - expiresTimestamp > maxTimeDeviation
				) {
					logger.debug('update sending re-SUBSCRIBE time');

					this.#scheduleSubscribe(expires);
				}
			}
		}

		if (prevState !== State.PENDING && newState === State.PENDING) {
			this.emit('pending');
		} else if (prevState !== State.ACTIVE && newState === State.ACTIVE) {
			this.emit('active');
		}

		const body = request.body;

		// Check if the notify is final.
		const isFinal = newState === State.TERMINATED;

		// Notify event fired only for notify with body.
		if (body) {
			const contentType = request.getHeader('content-type');

			this.emit('notify', { isFinal, request, body, contentType });
		}

		if (isFinal) {
			const reason = subsState.reason;
			let retryAfter = undefined;
			const retryAfterParam = subsState.params?.get('retry-after');

			if (typeof retryAfterParam === 'string') {
				retryAfter = parseInt(retryAfterParam);
			}

			this.#terminateDialog({
				terminationCode: TerminationCode.FINAL_NOTIFY_RECEIVED,
				reason,
				retryAfter,
			});
		}
	}

	/**
	 * Send the initial SUBSCRIBE, and every refresh of it afterwards.
	 *
	 * @param body - Body of the SUBSCRIBE, sent with the content type the
	 *   subscriber was built with.
	 *
	 * @throws
	 * - `TypeError` if a body is given and no content type was configured.
	 *
	 * @remarks
	 * - Refreshes are sent on their own, so calling this once is enough to
	 *   keep the subscription alive.
	 */
	subscribe(body?: string): void {
		logger.debug('subscribe()');

		if (this.#state === State.INIT) {
			this.#sendInitialSubscribe({ headers: this.#headers, body });
		} else {
			this.#sendSubsequentSubscribe({ headers: this.#headers, body });
		}
	}

	/**
	 * End the subscription, by sending a SUBSCRIBE with `Expires: 0`.
	 *
	 * @param body - Body of the un-SUBSCRIBE.
	 *
	 * @throws
	 * - {@link InvalidStateError} if nothing was subscribed to yet.
	 * - `TypeError` if a body is given and no content type was configured.
	 *
	 * @remarks
	 * - The subscriber stays alive until the final NOTIFY arrives, or for
	 *   32 seconds if it never does.
	 * - Calling it again while that is pending does nothing.
	 */
	terminate(body?: string): void {
		logger.debug('terminate()');

		if (this.#state === State.INIT) {
			throw new InvalidStateError(this.#state);
		}

		// Prevent duplication un-subscribe sending.
		if (this.#terminated) {
			return;
		}

		this.#terminated = true;

		// No refresh from now on.
		clearTimeout(this.#expiresTimer);
		this.#expiresTimer = undefined;

		// Set header Expires: 0.
		const headers = this.#headers.map(header => {
			return header.startsWith('Expires') ? 'Expires: 0' : header;
		});

		this.#sendSubsequentSubscribe({ headers, body });
	}

	#terminateDialog(event: SubscriberTerminatedEvent): void {
		// To prevent duplicate emit terminated event.
		if (this.#state === State.TERMINATED) {
			return;
		}

		this.#state = State.TERMINATED;

		// Clear timers.
		clearTimeout(this.#expiresTimer);

		if (this.#dialog) {
			this.#dialog.terminate();
			this.#dialog = undefined;
		}

		this.emit('@closed');

		logger.debug(`emit "terminated" code=${event.terminationCode}`);

		this.emit('terminated', event);
	}

	#sendInitialSubscribe({ headers, body }: QueuedSubscribe): void {
		if (body) {
			if (!this.#contentType) {
				throw new TypeError('contentType is undefined');
			}

			headers = utils.cloneArray(headers);
			headers.push(`Content-Type: ${this.#contentType}`);
		}

		this.#state = State.WAITING_NOTIFY;

		this.emit('@new');

		const request = new OutgoingRequest(
			Method.SUBSCRIBE,
			this.#target,
			this.#ua,
			this.#params,
			headers,
			body
		);

		this.#initialCseq = request.cseq;

		const requestSender = new RequestSender(this.#ua, request);

		requestSender.on('@requesttimeout', () => {
			this.onRequestTimeout();
		});

		requestSender.on('@transporterror', () => {
			this.onTransportError();
		});

		requestSender.on('@authenticated', authenticatedRequest => {
			// The SUBSCRIBE is re-sent with an increased CSeq.
			this.#initialCseq = authenticatedRequest.cseq;

			if (this.#dialog) {
				this.#dialog.localSeqnum = this.#initialCseq;
			}
		});

		requestSender.on('@receiveresponse', response => {
			this.#receiveSubscribeResponse(response);
		});

		requestSender.send();
	}

	#sendSubsequentSubscribe({ headers, body }: QueuedSubscribe): void {
		if (this.#state === State.TERMINATED) {
			return;
		}

		if (!this.#dialog) {
			logger.debug('enqueue subscribe');

			this.#queue.push({ body, headers: utils.cloneArray(headers) });

			return;
		}

		if (body) {
			if (!this.#contentType) {
				throw new TypeError('contentType is undefined');
			}

			headers = utils.cloneArray(headers);
			headers.push(`Content-Type: ${this.#contentType}`);
		}

		const requestSender = this.#dialog.createRequestSender(Method.SUBSCRIBE, {
			body,
			extraHeaders: headers,
		});

		requestSender.on('@requesttimeout', () => {
			this.onRequestTimeout();
		});

		requestSender.on('@transporterror', () => {
			this.onTransportError();
		});

		requestSender.on('@successresponse', response => {
			this.#receiveSubscribeResponse(response);
		});

		requestSender.on('@errorresponse', response => {
			this.#receiveSubscribeResponse(response);
		});

		requestSender.on('@dialogerror', response => {
			this.#receiveSubscribeResponse(response);
		});

		requestSender.send();
	}

	#receiveSubscribeResponse(response: IncomingResponse): void {
		if (this.#state === State.TERMINATED) {
			return;
		}

		if (response.statusCode >= 200 && response.statusCode < 300) {
			// Create dialog, unless an early NOTIFY already created it.
			if (this.#dialog === undefined) {
				let dialog;

				try {
					dialog = this.#ua.createDialog(response, 'UAC');
				} catch {
					// OK response without Contact.
					this.#terminateDialog({
						terminationCode: TerminationCode.SUBSCRIBE_WRONG_OK_RESPONSE,
						response,
					});

					return;
				}

				dialog.on('@request', request => {
					this.receiveRequest(request);
				});

				this.#dialog = dialog;
			}

			// The initial SUBSCRIBE is accepted. Refreshes land here too.
			if (!this.#accepted) {
				this.#accepted = true;

				this.emit('accepted');

				// Subsequent subscribes saved in the queue until dialog created.
				const queue = this.#queue;

				this.#queue = [];

				for (const subscribe of queue) {
					logger.debug('dequeue subscribe');

					this.#sendSubsequentSubscribe(subscribe);
				}
			}

			// Un-SUBSCRIBE accepted: no refresh, only the final NOTIFY to wait for
			// (RFC 6665 4.1.2.3).
			if (this.#terminated) {
				// A stopped UA drops every incoming request, the final NOTIFY too.
				if (this.#ua.status === UAStatus.USER_CLOSED) {
					this.#terminateDialog({
						terminationCode: TerminationCode.UA_STOPPED,
						response,
					});
				} else {
					this.#scheduleFinalNotifyTimeout();
				}

				return;
			}

			// Check expires value.
			const expiresValue = response.getHeader('expires');

			let expires = Number(expiresValue);

			if (!utils.isDecimal(expiresValue) || expires <= 0) {
				logger.warn(
					`response with no usable Expires header field, setting a default value of ${DEFAULT_EXPIRES_SEC}`
				);

				// RFC 6665 3.1.1 subscribe OK response must contain Expires header.
				// Use workaround expires value.
				expires = DEFAULT_EXPIRES_SEC;
			}

			if (expires > 0) {
				this.#scheduleSubscribe(expires);
			}
		} else if (response.statusCode === 401 || response.statusCode === 407) {
			this.#terminateDialog({
				terminationCode: TerminationCode.SUBSCRIBE_AUTHENTICATION_FAILED,
				response,
			});
		} else if (response.statusCode >= 300) {
			this.#terminateDialog({
				terminationCode: TerminationCode.SUBSCRIBE_NON_OK_RESPONSE,
				response,
			});
		}
	}

	#scheduleSubscribe(expires: number): void {
		// If the expires time is less than 140 seconds we do not support Chrome
		// intensive timer throttling mode. In this case, the re-subcribe is sent
		// 5 seconds before the subscription expiration.
		//
		// When Chrome is in intensive timer throttling mode, in the worst case,
		// the timer will be 60 seconds late. We give the server 10 seconds to
		// make sure it will execute the command even if it is heavily loaded.
		// As a result, we order the time no later than 70 seconds before the
		// subscription expiration. Resulting time calculated as half time
		// interval + (half interval - 70) * random.
		//
		// E.g. expires is 140, re-subscribe will be ordered to send in 70 sec.
		//      expires is 600, re-subscribe will be ordered to send in
		//      300 + (0 .. 230) seconds.

		const timeout =
			expires >= 140
				? (expires * 1000) / 2 +
					Math.floor((expires / 2 - 70) * 1000 * Math.random())
				: expires * 1000 - 5000;

		this.#expiresTimestamp = new Date().getTime() + expires * 1000;

		logger.debug(
			`next SUBSCRIBE will be sent in ${Math.floor(timeout / 1000)} sec`
		);

		clearTimeout(this.#expiresTimer);
		this.#expiresTimer = setTimeout(() => {
			this.#expiresTimer = undefined;
			this.#sendSubsequentSubscribe({ headers: this.#headers });
		}, timeout);
	}

	#scheduleFinalNotifyTimeout(): void {
		clearTimeout(this.#expiresTimer);
		this.#expiresTimer = setTimeout(() => {
			this.#expiresTimer = undefined;
			logger.debug('no final NOTIFY received after un-SUBSCRIBE');
			this.#terminateDialog({
				terminationCode: TerminationCode.UNSUBSCRIBE_TIMEOUT,
			});
		}, FINAL_NOTIFY_TIMEOUT_SEC * 1000);
	}

	#parseSubscriptionState(strState: string): State | undefined {
		switch (strState) {
			case 'pending': {
				return State.PENDING;
			}

			case 'active': {
				return State.ACTIVE;
			}

			case 'terminated': {
				return State.TERMINATED;
			}

			case 'init': {
				return State.INIT;
			}

			case 'notifyWait': {
				return State.WAITING_NOTIFY;
			}

			default: {
				return undefined;
			}
		}
	}
}

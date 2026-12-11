/**
 * The subscriber side of a subscription.
 *
 * @module Subscriber
 */

import type { UA } from './UA';
import { EventEmitter } from 'events';

import * as JsSIP_C from './Constants';
import { Dialog } from './Dialog';
import type { DialogId } from './Dialog';
import { InvalidStateError } from './Exceptions';
import * as Grammar from './Grammar';
import { Logger } from './Logger';
import { RequestSender } from './RequestSender';
import * as SIPMessage from './SIPMessage';
import type {
	IncomingRequest,
	IncomingResponse,
	OutgoingRequestParams,
} from './SIPMessage';
import * as Utils from './Utils';
import { URI } from './URI';

export type { DialogId } from './Dialog';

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

/**
 * The subscriber termination codes and states.
 *
 * @remarks
 * - {@link TerminationCode} and {@link State} hold the same values under
 *   shorter names, and are what the subscriber itself is typed with. For
 *   internal use.
 *
 * @internal
 */
export const C = {
	// Termination codes.
	SUBSCRIBE_RESPONSE_TIMEOUT: TerminationCode.SUBSCRIBE_RESPONSE_TIMEOUT,
	SUBSCRIBE_TRANSPORT_ERROR: TerminationCode.SUBSCRIBE_TRANSPORT_ERROR,
	SUBSCRIBE_NON_OK_RESPONSE: TerminationCode.SUBSCRIBE_NON_OK_RESPONSE,
	SUBSCRIBE_WRONG_OK_RESPONSE: TerminationCode.SUBSCRIBE_WRONG_OK_RESPONSE,
	SUBSCRIBE_AUTHENTICATION_FAILED:
		TerminationCode.SUBSCRIBE_AUTHENTICATION_FAILED,
	UNSUBSCRIBE_TIMEOUT: TerminationCode.UNSUBSCRIBE_TIMEOUT,
	FINAL_NOTIFY_RECEIVED: TerminationCode.FINAL_NOTIFY_RECEIVED,
	WRONG_NOTIFY_RECEIVED: TerminationCode.WRONG_NOTIFY_RECEIVED,
	UA_STOPPED: TerminationCode.UA_STOPPED,

	// Subscriber states.
	STATE_PENDING: State.PENDING,
	STATE_ACTIVE: State.ACTIVE,
	STATE_TERMINATED: State.TERMINATED,
	STATE_INIT: State.INIT,
	STATE_WAITING_NOTIFY: State.WAITING_NOTIFY,

	// RFC 6665 3.1.1, default expires value.
	DEFAULT_EXPIRES_SEC: 900,

	// How long to wait for the final NOTIFY once the un-SUBSCRIBE is accepted.
	FINAL_NOTIFY_TIMEOUT_SEC: 32,
};

/**
 * The events a {@link Subscriber} emits.
 */
export type SubscriberEventMap = {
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
	 * The subscription ended, for whatever reason. `reason`, `retryAfter`
	 * and `response` are only set by the terminations that have them.
	 */
	terminated: [
		terminationCode: TerminationCode,
		reason: string | undefined,
		retryAfter: number | undefined,
		response: IncomingResponse | undefined,
	];
	/**
	 * A NOTIFY carrying a body arrived. `isFinal` marks the last one of the
	 * subscription.
	 */
	notify: [
		isFinal: boolean,
		request: IncomingRequest,
		body: string,
		contentType: string | undefined,
	];
};

/**
 * Options accepted by the constructor.
 */
export type SubscriberOptions = {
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
	 * - `from_tag`, `to_tag` and `call_id` are always the subscriber's own.
	 */
	params?: OutgoingRequestParams | null;
	/**
	 * Whole `Name: value` header field lines to add to every SUBSCRIBE. A
	 * `Contact` among them replaces the one the UA would use.
	 */
	extraHeaders?: string[] | null;
};

// A SUBSCRIBE held back until the dialog exists.
type QueuedSubscribe = {
	body: string | null;
	headers: string[];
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
 * const subscriber = ua.subscribe(
 *   'sip:bob@example.com',
 *   'presence',
 *   'application/pidf+xml'
 * );
 *
 * subscriber.on('notify', (isFinal, request, body) => console.log(body));
 * subscriber.subscribe();
 * ```
 */
export class Subscriber extends EventEmitter<SubscriberEventMap> {
	/**
	 * {@link C}, reachable without the instance.
	 *
	 * @internal
	 */
	static get C(): typeof C {
		return C;
	}

	/**
	 * The UA the subscriber belongs to.
	 *
	 * @internal
	 */
	readonly ua: UA;

	#target: URI;
	#expires: number;
	#content_type: string | undefined;
	#params: OutgoingRequestParams;
	#state: State = State.INIT;
	#dialog: Dialog | null = null;

	// Whether the 2xx response to the initial SUBSCRIBE was already processed.
	#accepted = false;

	// CSeq of the initial SUBSCRIBE. The dialog created by an early NOTIFY
	// must continue this sequence (RFC 6665 4.1.2.4).
	#initial_cseq: number | undefined;

	// To refresh subscription.
	#expires_timer: ReturnType<typeof setTimeout> | null = null;
	#expires_timestamp: number | null = null;

	// To prevent duplicate terminated call.
	#terminated = false;

	#event_name: string;
	#event_id: string | null | undefined;
	#headers: string[];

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
	constructor(
		ua: UA,
		target: string | URI,
		eventName: string,
		accept: string,
		options: SubscriberOptions = {}
	) {
		logger.debug('new');

		super();

		let { expires } = options;
		const { contentType, allowEvents, params, extraHeaders } = options;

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

		const event_header: Grammar.EventHeader | -1 = Grammar.parse(
			eventName,
			'Event'
		);

		if (event_header === -1) {
			throw new TypeError('Missing Event header field');
		}

		this.ua = ua;

		const normalized = this.ua.normalizeTarget(target);

		if (!normalized) {
			throw new TypeError(`Invalid target: ${target.toString()}`);
		}

		this.#target = normalized;

		if (expires === undefined || !Utils.isDecimal(expires) || expires <= 0) {
			expires = C.DEFAULT_EXPIRES_SEC;
		}

		this.#expires = expires;

		// Used to subscribe with body.
		this.#content_type = contentType;

		// Set initial subscribe parameters.
		this.#params = Utils.cloneObject(params);

		if (!this.#params.from_uri) {
			this.#params.from_uri = this.ua.configuration.uri;
		}

		this.#params.from_tag = Utils.newTag();
		this.#params.to_tag = undefined;
		this.#params.call_id = Utils.createRandomToken(20);

		// Create subscribe cseq if not defined custom cseq.
		if (this.#params.cseq === undefined) {
			this.#params.cseq = Math.floor(Math.random() * 10000 + 1);
		}

		this.#event_name = event_header.event;
		this.#event_id = event_header.params?.['id'];

		let eventValue = this.#event_name;

		if (this.#event_id) {
			eventValue += `;id=${this.#event_id}`;
		}

		this.#headers = Utils.cloneArray(extraHeaders);
		this.#headers = this.#headers.concat([
			`Event: ${eventValue}`,
			`Expires: ${this.#expires}`,
			`Accept: ${accept}`,
		]);

		if (!this.#headers.find(header => header.startsWith('Contact'))) {
			const contact = `Contact: ${this.ua.contact.toString()}`;

			this.#headers.push(contact);
		}

		if (allowEvents) {
			this.#headers.push(`Allow-Events: ${allowEvents}`);
		}
	}

	/**
	 * {@link C}.
	 *
	 * @internal
	 */
	get C(): typeof C {
		return C;
	}

	/**
	 * State of the subscription.
	 */
	get state(): State {
		return this.#state;
	}

	/**
	 * Id of the dialog the subscription runs in, or `null` until the
	 * notifier answers the initial SUBSCRIBE.
	 */
	get id(): DialogId | null {
		return this.#dialog ? this.#dialog.id : null;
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
		this.#terminateDialog(TerminationCode.SUBSCRIBE_RESPONSE_TIMEOUT);
	}

	/**
	 * @internal
	 */
	onTransportError(): void {
		this.#terminateDialog(TerminationCode.SUBSCRIBE_TRANSPORT_ERROR);
	}

	/**
	 * Whether this subscriber is still waiting for the NOTIFY that creates
	 * the subscription dialog and the given NOTIFY belongs to its initial
	 * SUBSCRIBE.
	 *
	 * @param call_id - Call-ID of the received NOTIFY.
	 * @param to_tag - To tag of the received NOTIFY.
	 *
	 * @remarks
	 * - Called by the `UA`. The application must not call it.
	 * - [RFC 6665 Section 4.1.2.4](https://datatracker.ietf.org/doc/html/rfc6665#section-4.1.2.4):
	 *   the first NOTIFY may arrive before the 2xx response to the initial
	 *   SUBSCRIBE, in which case it is the one creating the dialog.
	 *
	 * @internal
	 */
	matchEarlyNotify(
		call_id: string | undefined,
		to_tag: string | null | undefined
	): boolean {
		return (
			this.#dialog === null &&
			this.#state === State.WAITING_NOTIFY &&
			call_id === this.#params.call_id &&
			to_tag === this.#params.from_tag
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
			dialog = Dialog.Create(this, request, 'UAS');
		} catch {
			// NOTIFY without Contact.
			request.reply(400);

			return;
		}

		// The dialog is created by an incoming request, so it has no local
		// sequence number yet. Continue the sequence of the initial SUBSCRIBE,
		// otherwise the refresh would use a random (possibly lower) CSeq.
		dialog.local_seqnum = this.#initial_cseq;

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
		if (request.method !== JsSIP_C.NOTIFY) {
			logger.warn('received non-NOTIFY request');
			request.reply(405);

			return;
		}

		// RFC 6665 8.2.1. Check if event header matches.
		const event_header = request.parseHeader<Grammar.EventHeader>('Event');

		if (!event_header) {
			logger.warn('missing Event header');
			request.reply(400);
			this.#terminateDialog(TerminationCode.WRONG_NOTIFY_RECEIVED);

			return;
		}

		const event_name = event_header.event;
		const event_id = event_header.params?.['id'];

		if (event_name !== this.#event_name || event_id !== this.#event_id) {
			logger.warn('Event header does not match the one in SUBSCRIBE request');
			request.reply(489);
			this.#terminateDialog(TerminationCode.WRONG_NOTIFY_RECEIVED);

			return;
		}

		// Process Subscription-State header.
		const subs_state =
			request.parseHeader<Grammar.SubscriptionStateHeader>(
				'subscription-state'
			);

		if (!subs_state) {
			logger.warn('missing Subscription-State header');
			request.reply(400);
			this.#terminateDialog(TerminationCode.WRONG_NOTIFY_RECEIVED);

			return;
		}

		const new_state = this.#parseSubscriptionState(subs_state.state);

		if (new_state === undefined) {
			logger.warn(
				`Invalid Subscription-State header value: ${subs_state.state}`
			);
			request.reply(400);
			this.#terminateDialog(TerminationCode.WRONG_NOTIFY_RECEIVED);

			return;
		}
		request.reply(200);

		const prev_state = this.#state;

		if (prev_state !== State.TERMINATED && new_state !== State.TERMINATED) {
			this.#state = new_state;

			if (subs_state.expires !== undefined) {
				const expires = subs_state.expires;
				const expires_timestamp = new Date().getTime() + expires * 1000;
				const max_time_deviation = 2000;

				// Expiration time is shorter and the difference is not too small.
				// Before the first refresh is scheduled there is no timestamp to
				// compare against, and nothing to bring forward either.
				if (
					this.#expires_timestamp !== null &&
					this.#expires_timestamp - expires_timestamp > max_time_deviation
				) {
					logger.debug('update sending re-SUBSCRIBE time');

					this.#scheduleSubscribe(expires);
				}
			}
		}

		if (prev_state !== State.PENDING && new_state === State.PENDING) {
			logger.debug('emit "pending"');

			this.emit('pending');
		} else if (prev_state !== State.ACTIVE && new_state === State.ACTIVE) {
			logger.debug('emit "active"');

			this.emit('active');
		}

		const body = request.body;

		// Check if the notify is final.
		const is_final = new_state === State.TERMINATED;

		// Notify event fired only for notify with body.
		if (body) {
			const content_type = request.getHeader('content-type');

			logger.debug('emit "notify"');

			this.emit('notify', is_final, request, body, content_type);
		}

		if (is_final) {
			const reason = subs_state.reason;
			let retry_after = undefined;
			const retry_after_param = subs_state.params?.['retry-after'];

			if (typeof retry_after_param === 'string') {
				retry_after = parseInt(retry_after_param);
			}

			this.#terminateDialog(
				TerminationCode.FINAL_NOTIFY_RECEIVED,
				reason,
				retry_after
			);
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
	subscribe(body: string | null = null): void {
		logger.debug('subscribe()');

		if (this.#state === State.INIT) {
			this.#sendInitialSubscribe(body, this.#headers);
		} else {
			this.#sendSubsequentSubscribe(body, this.#headers);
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
	terminate(body: string | null = null): void {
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
		clearTimeout(this.#expires_timer!);
		this.#expires_timer = null;

		// Set header Expires: 0.
		const headers = this.#headers.map(header => {
			return header.startsWith('Expires') ? 'Expires: 0' : header;
		});

		this.#sendSubsequentSubscribe(body, headers);
	}

	#terminateDialog(
		terminationCode: TerminationCode,
		reason: string | undefined = undefined,
		retryAfter: number | undefined = undefined,
		response: IncomingResponse | undefined = undefined
	): void {
		// To prevent duplicate emit terminated event.
		if (this.#state === State.TERMINATED) {
			return;
		}

		this.#state = State.TERMINATED;

		// Clear timers.
		clearTimeout(this.#expires_timer!);

		if (this.#dialog) {
			this.#dialog.terminate();
			this.#dialog = null;
		}

		this.ua.destroySubscriber(this);

		logger.debug(`emit "terminated" code=${terminationCode}`);

		this.emit('terminated', terminationCode, reason, retryAfter, response);
	}

	#sendInitialSubscribe(body: string | null, headers: string[]): void {
		if (body) {
			if (!this.#content_type) {
				throw new TypeError('content_type is undefined');
			}

			headers = Utils.cloneArray(headers);
			headers.push(`Content-Type: ${this.#content_type}`);
		}

		this.#state = State.WAITING_NOTIFY;

		this.ua.newSubscriber(this);

		const request = new SIPMessage.OutgoingRequest(
			JsSIP_C.SUBSCRIBE,
			this.#target,
			this.ua,
			this.#params,
			headers,
			// A request carries no body either way, but the field is typed as
			// optional rather than nullable.
			body ?? undefined
		);

		this.#initial_cseq = request.cseq;

		const request_sender = new RequestSender(this.ua, request, {
			onRequestTimeout: () => {
				this.onRequestTimeout();
			},
			onTransportError: () => {
				this.onTransportError();
			},
			onAuthenticated: authenticated_request => {
				// The SUBSCRIBE is re-sent with an increased CSeq.
				this.#initial_cseq = authenticated_request.cseq;

				if (this.#dialog) {
					this.#dialog.local_seqnum = this.#initial_cseq;
				}
			},
			onReceiveResponse: response => {
				this.#receiveSubscribeResponse(response);
			},
		});

		request_sender.send();
	}

	#sendSubsequentSubscribe(body: string | null, headers: string[]): void {
		if (this.#state === State.TERMINATED) {
			return;
		}

		if (!this.#dialog) {
			logger.debug('enqueue subscribe');

			this.#queue.push({ body, headers: Utils.cloneArray(headers) });

			return;
		}

		if (body) {
			if (!this.#content_type) {
				throw new TypeError('content_type is undefined');
			}

			headers = Utils.cloneArray(headers);
			headers.push(`Content-Type: ${this.#content_type}`);
		}

		this.#dialog.sendRequest(JsSIP_C.SUBSCRIBE, {
			body,
			extraHeaders: headers,
			eventHandlers: {
				onRequestTimeout: () => {
					this.onRequestTimeout();
				},
				onTransportError: () => {
					this.onTransportError();
				},
				onSuccessResponse: response => {
					this.#receiveSubscribeResponse(response);
				},
				onErrorResponse: response => {
					this.#receiveSubscribeResponse(response);
				},
				onDialogError: response => {
					this.#receiveSubscribeResponse(response);
				},
			},
		});
	}

	#receiveSubscribeResponse(response: IncomingResponse): void {
		if (this.#state === State.TERMINATED) {
			return;
		}

		if (response.status_code >= 200 && response.status_code < 300) {
			// Create dialog, unless an early NOTIFY already created it.
			if (this.#dialog === null) {
				let dialog;

				try {
					dialog = Dialog.Create(this, response, 'UAC');
				} catch {
					// OK response without Contact.
					this.#terminateDialog(
						TerminationCode.SUBSCRIBE_WRONG_OK_RESPONSE,
						undefined,
						undefined,
						response
					);

					return;
				}

				this.#dialog = dialog;
			}

			// The initial SUBSCRIBE is accepted. Refreshes land here too.
			if (!this.#accepted) {
				this.#accepted = true;

				logger.debug('emit "accepted"');

				this.emit('accepted');

				// Subsequent subscribes saved in the queue until dialog created.
				const queue = this.#queue;

				this.#queue = [];

				for (const subscribe of queue) {
					logger.debug('dequeue subscribe');

					this.#sendSubsequentSubscribe(subscribe.body, subscribe.headers);
				}
			}

			// Un-SUBSCRIBE accepted: no refresh, only the final NOTIFY to wait for
			// (RFC 6665 4.1.2.3).
			if (this.#terminated) {
				// A stopped UA drops every incoming request, the final NOTIFY too.
				if (this.ua.status === this.ua.C.STATUS_USER_CLOSED) {
					this.#terminateDialog(
						TerminationCode.UA_STOPPED,
						undefined,
						undefined,
						response
					);
				} else {
					this.#scheduleFinalNotifyTimeout();
				}

				return;
			}

			// Check expires value.
			const expires_value = response.getHeader('expires');

			let expires = Number(expires_value);

			if (!Utils.isDecimal(expires_value) || expires <= 0) {
				logger.warn(
					`response with no usable Expires header field, setting a default value of ${C.DEFAULT_EXPIRES_SEC}`
				);

				// RFC 6665 3.1.1 subscribe OK response must contain Expires header.
				// Use workaround expires value.
				expires = C.DEFAULT_EXPIRES_SEC;
			}

			if (expires > 0) {
				this.#scheduleSubscribe(expires);
			}
		} else if (response.status_code === 401 || response.status_code === 407) {
			this.#terminateDialog(
				TerminationCode.SUBSCRIBE_AUTHENTICATION_FAILED,
				undefined,
				undefined,
				response
			);
		} else if (response.status_code >= 300) {
			this.#terminateDialog(
				TerminationCode.SUBSCRIBE_NON_OK_RESPONSE,
				undefined,
				undefined,
				response
			);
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

		this.#expires_timestamp = new Date().getTime() + expires * 1000;

		logger.debug(
			`next SUBSCRIBE will be sent in ${Math.floor(timeout / 1000)} sec`
		);

		clearTimeout(this.#expires_timer!);
		this.#expires_timer = setTimeout(() => {
			this.#expires_timer = null;
			this.#sendSubsequentSubscribe(null, this.#headers);
		}, timeout);
	}

	#scheduleFinalNotifyTimeout(): void {
		clearTimeout(this.#expires_timer!);
		this.#expires_timer = setTimeout(() => {
			this.#expires_timer = null;
			logger.debug('no final NOTIFY received after un-SUBSCRIBE');
			this.#terminateDialog(TerminationCode.UNSUBSCRIBE_TIMEOUT);
		}, C.FINAL_NOTIFY_TIMEOUT_SEC * 1000);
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
			case 'notify_wait': {
				return State.WAITING_NOTIFY;
			}
			default: {
				return undefined;
			}
		}
	}
}

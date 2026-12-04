/**
 * The notifier side of a subscription.
 *
 * @module Notifier
 */

import type { UA } from './UA';
import { EventEmitter } from 'events';

import * as JsSIP_C from './Constants';
import { Dialog } from './Dialog';
import type { DialogId } from './Dialog';
import { InvalidStateError } from './Exceptions';
import { Logger } from './Logger';
import type { IncomingRequest } from './SIPMessage';
import * as Utils from './Utils';

export type { DialogId } from './Dialog';

const logger = new Logger('Notifier');

/**
 * Why the notifier stopped, as reported by the `terminated` event.
 */
export enum TerminationCode {
	/**
	 * No response to a NOTIFY arrived before its transaction timed out.
	 */
	NOTIFY_RESPONSE_TIMEOUT = 0,
	/**
	 * A NOTIFY could not be sent because the transport failed.
	 */
	NOTIFY_TRANSPORT_ERROR = 1,
	/**
	 * A NOTIFY was answered with a failure response, or the dialog it was
	 * sent in no longer exists.
	 */
	NOTIFY_NON_OK_RESPONSE = 2,
	/**
	 * A NOTIFY was challenged and the configured credentials did not answer
	 * the challenge.
	 */
	NOTIFY_AUTHENTICATION_FAILED = 3,
	/**
	 * {@link Notifier.terminate} sent the final NOTIFY.
	 */
	FINAL_NOTIFY_SENT = 4,
	/**
	 * The subscriber ended the subscription, with a SUBSCRIBE carrying
	 * `Expires: 0`.
	 */
	UNSUBSCRIBE_RECEIVED = 5,
	/**
	 * The subscription ran out, so the final NOTIFY went out with a
	 * `reason=timeout` parameter.
	 */
	SUBSCRIPTION_EXPIRED = 6,
}

/**
 * State of the subscription, which the Subscription-State header field of
 * every NOTIFY reports.
 */
export enum State {
	/**
	 * The subscription was accepted but the event is not reported yet, so it
	 * is waiting for whatever authorizes it.
	 */
	PENDING = 0,
	/**
	 * The subscription is authorized and the event is reported.
	 */
	ACTIVE = 1,
	/**
	 * The subscription is over and the notifier is of no further use.
	 */
	TERMINATED = 2,
}

/**
 * The notifier termination codes and states.
 *
 * @remarks
 * - {@link TerminationCode} and {@link State} hold the same values under
 *   shorter names, and are what the notifier itself is typed with. For
 *   internal use.
 *
 * @internal
 */
export const C = {
	// Termination codes.
	NOTIFY_RESPONSE_TIMEOUT: TerminationCode.NOTIFY_RESPONSE_TIMEOUT,
	NOTIFY_TRANSPORT_ERROR: TerminationCode.NOTIFY_TRANSPORT_ERROR,
	NOTIFY_NON_OK_RESPONSE: TerminationCode.NOTIFY_NON_OK_RESPONSE,
	NOTIFY_AUTHENTICATION_FAILED: TerminationCode.NOTIFY_AUTHENTICATION_FAILED,
	FINAL_NOTIFY_SENT: TerminationCode.FINAL_NOTIFY_SENT,
	UNSUBSCRIBE_RECEIVED: TerminationCode.UNSUBSCRIBE_RECEIVED,
	SUBSCRIPTION_EXPIRED: TerminationCode.SUBSCRIPTION_EXPIRED,

	// Notifer states.
	STATE_PENDING: State.PENDING,
	STATE_ACTIVE: State.ACTIVE,
	STATE_TERMINATED: State.TERMINATED,

	// RFC 6665 3.1.1, default expires value.
	DEFAULT_EXPIRES_SEC: 900,
};

/**
 * The events a {@link Notifier} emits.
 */
export type NotifierEventMap = {
	/**
	 * A SUBSCRIBE arrived, the initial one included. `isUnsubscribe` tells a
	 * refresh from the `Expires: 0` that ends the subscription.
	 */
	subscribe: [
		isUnsubscribe: boolean,
		request: IncomingRequest,
		body: string,
		contentType: string | undefined,
	];
	/**
	 * The subscription ran out. A listener may send a last body by calling
	 * `terminate()`, which the notifier does itself otherwise.
	 */
	expired: [];
	/**
	 * The final NOTIFY went out, so the notifier is of no further use.
	 */
	terminated: [terminationCode: TerminationCode];
};

/**
 * Options accepted by the constructor.
 */
export type NotifierOptions = {
	/**
	 * Whole `Name: value` header field lines to add to every NOTIFY. A
	 * `Contact` among them replaces the one the UA would use.
	 */
	extraHeaders?: string[] | null;
	/**
	 * Value of the Allow-Events header field.
	 */
	allowEvents?: string;
	/**
	 * Whether the subscription starts out pending rather than active.
	 *
	 * @defaultValue `false`
	 */
	pending?: boolean;
	/**
	 * How long (in seconds) the subscription lasts when the SUBSCRIBE carries
	 * no Expires header field.
	 *
	 * @defaultValue `900`
	 */
	defaultExpires?: number;
};

/**
 * Accepts a subscription and reports the event the peer asked about, per
 * [RFC 6665](https://datatracker.ietf.org/doc/html/rfc6665).
 *
 * @remarks
 * - Applications get one from `UA.notify()`, in reaction to the UA's
 *   `newSubscribe` event.
 * - Register the listeners first and call {@link Notifier.start} last, since
 *   `start()` reports the SUBSCRIBE that created the notifier.
 *
 * @example
 * ```ts
 * ua.on('newSubscribe', ({ request }) => {
 *   const notifier = ua.notify(request, 'application/pidf+xml');
 *
 *   notifier.on('subscribe', isUnsubscribe => {
 *     if (!isUnsubscribe) {
 *       notifier.notify('<presence/>');
 *     }
 *   });
 *
 *   notifier.start();
 * });
 * ```
 */
export class Notifier extends EventEmitter<NotifierEventMap> {
	/**
	 * Answer a SUBSCRIBE the UA cannot dispatch to an existing dialog,
	 * invoking the callback when it is one a notifier could serve.
	 *
	 * @remarks
	 * - Called by the `UA`. The application must not call it.
	 * - A SUBSCRIBE that does not pass {@link Notifier.checkSubscribe} is
	 *   answered 405 and the callback is not invoked.
	 *
	 * @internal
	 */
	static init_incoming(request: IncomingRequest, callback: () => void): void {
		try {
			Notifier.checkSubscribe(request);
		} catch (error) {
			logger.warn(
				'Notifier.init_incoming: invalid request. Error: ',
				(error as Error).message
			);

			request.reply(405);

			return;
		}

		callback();
	}

	/**
	 * Check that the given request is a SUBSCRIBE a notifier can be built on.
	 *
	 * @throws
	 * - `TypeError` if the request is missing, is not a SUBSCRIBE, carries no
	 *   Contact or Event header field, or its Expires header field is not a
	 *   non negative number.
	 */
	static checkSubscribe(subscribe: IncomingRequest): void {
		if (!subscribe) {
			throw new TypeError('Not enough arguments. Missing subscribe request');
		}
		if (subscribe.method !== JsSIP_C.SUBSCRIBE) {
			throw new TypeError('Invalid method for Subscribe request');
		}
		if (!subscribe.hasHeader('contact')) {
			throw new TypeError('Missing Contact header in subscribe request');
		}
		if (!subscribe.hasHeader('event')) {
			throw new TypeError('Missing Event header in subscribe request');
		}
		const expires = subscribe.getHeader('expires');

		if (expires) {
			const parsed_expires = parseInt(expires);

			if (!Utils.isDecimal(parsed_expires) || parsed_expires < 0) {
				throw new TypeError(
					'Invalid Expires header field in subscribe request'
				);
			}
		}
	}

	/**
	 * {@link C}, reachable without the instance.
	 *
	 * @internal
	 */
	static get C(): typeof C {
		return C;
	}

	/**
	 * The UA the notifier belongs to.
	 *
	 * @internal
	 */
	readonly ua: UA;

	#initial_subscribe: IncomingRequest;
	#dialog: Dialog | null = null;
	#expires: number = 0;
	#expires_timestamp: number | null = null;
	#expires_timer: ReturnType<typeof setTimeout> | null = null;
	#defaultExpires: number;
	#state: State;
	#content_type: string;
	#headers: string[];
	#contact: string;
	#data: unknown = {};

	/**
	 * @param ua - The UA that received the SUBSCRIBE.
	 * @param subscribe - The SUBSCRIBE to accept.
	 * @param contentType - Value of the Content-Type header field of every
	 *   NOTIFY that carries a body.
	 * @param options - What the notifier answers the SUBSCRIBE with.
	 *
	 * @throws
	 * - `TypeError` if `contentType` is not given, or if the SUBSCRIBE does
	 *   not pass {@link Notifier.checkSubscribe}.
	 *
	 * @remarks
	 * - What `ua.notify()` calls. The application must not call it.
	 *
	 * @internal
	 */
	constructor(
		ua: UA,
		subscribe: IncomingRequest,
		contentType: string,
		options: NotifierOptions = {}
	) {
		logger.debug('new');

		super();

		const { extraHeaders, allowEvents, pending, defaultExpires } = options;

		if (!contentType) {
			throw new TypeError('Not enough arguments. Missing contentType');
		}

		Notifier.checkSubscribe(subscribe);

		const eventName = subscribe.getHeader('event');

		this.ua = ua;
		this.#initial_subscribe = subscribe;
		this.#defaultExpires = defaultExpires || C.DEFAULT_EXPIRES_SEC;

		// Notifier state: pending, active, terminated.
		this.#state = pending ? State.PENDING : State.ACTIVE;

		this.#content_type = contentType;
		this.#headers = Utils.cloneArray(extraHeaders);
		this.#headers.push(`Event: ${eventName}`);

		// Use contact from extraHeaders or create it.
		const contact = this.#headers.find(header => header.startsWith('Contact'));

		if (contact) {
			this.#contact = contact;
		} else {
			this.#contact = `Contact: ${this.ua.contact.toString()}`;

			this.#headers.push(this.#contact);
		}

		if (allowEvents) {
			this.#headers.push(`Allow-Events: ${allowEvents}`);
		}

		subscribe.to_tag = Utils.newTag();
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
	 * Id of the dialog the subscription runs in, or `null` until
	 * {@link Notifier.start} creates it.
	 */
	get id(): DialogId | null {
		return this.#dialog ? this.#dialog.id : null;
	}

	/**
	 * Anything the application wants to keep along with the notifier.
	 */
	get data(): unknown {
		return this.#data;
	}

	/**
	 * Replaces whatever was kept along with the notifier.
	 */
	set data(data: unknown) {
		this.#data = data;
	}

	/**
	 * Take over a request the dialog received.
	 *
	 * @remarks
	 * - Called by the `Dialog`, and by {@link Notifier.start} for the initial
	 *   SUBSCRIBE. The application must not call it.
	 * - Anything other than a SUBSCRIBE is answered 405.
	 * - Covers the fetch subscribe of
	 *   [RFC 6665 Section 4.4.3](https://datatracker.ietf.org/doc/html/rfc6665#section-4.4.3),
	 *   an initial SUBSCRIBE with `Expires: 0`.
	 *
	 * @internal
	 */
	receiveRequest(request: IncomingRequest): void {
		if (request.method !== JsSIP_C.SUBSCRIBE) {
			request.reply(405);

			return;
		}

		this.#setExpires(request);

		// Create dialog for normal and fetch-subscribe.
		if (!this.#dialog) {
			try {
				this.#dialog = Dialog.Create(this, request, 'UAS');
			} catch {
				// The SUBSCRIBE cannot establish a dialog.
				request.reply(400);

				return;
			}
		}

		request.reply(200, null, [`Expires: ${this.#expires}`, `${this.#contact}`]);

		const body = request.body;
		const content_type = request.getHeader('content-type');
		const is_unsubscribe = this.#expires === 0;

		if (!is_unsubscribe) {
			this.#setExpiresTimer();
		}

		logger.debug('emit "subscribe"');

		this.emit('subscribe', is_unsubscribe, request, body, content_type);

		if (is_unsubscribe) {
			this.#terminateDialog(TerminationCode.UNSUBSCRIBE_RECEIVED);
		}
	}

	/**
	 * Accept the subscription, which answers the SUBSCRIBE that created the
	 * notifier and reports it through the `subscribe` event.
	 *
	 * @throws
	 * - {@link InvalidStateError} if the notifier has already terminated.
	 *
	 * @remarks
	 * - Call it once the listeners are registered, or the initial
	 *   `subscribe` event is missed.
	 */
	start(): void {
		logger.debug('start()');

		if (this.#state === State.TERMINATED) {
			throw new InvalidStateError(this.#state);
		}

		this.receiveRequest(this.#initial_subscribe);
	}

	/**
	 * Move a pending subscription to active, which the next NOTIFY reports.
	 *
	 * @throws
	 * - {@link InvalidStateError} if the notifier has already terminated.
	 */
	setActiveState(): void {
		logger.debug('setActiveState()');

		if (this.#state === State.TERMINATED) {
			throw new InvalidStateError(this.#state);
		}

		if (this.#state === State.PENDING) {
			this.#state = State.ACTIVE;
		}
	}

	/**
	 * Report the event to the subscriber, by sending a NOTIFY.
	 *
	 * @param body - Body of the NOTIFY, sent with the content type the
	 *   notifier was built with.
	 *
	 * @throws
	 * - {@link InvalidStateError} if the notifier has already terminated.
	 *
	 * @remarks
	 * - When the subscription has run out, this sends the final NOTIFY with
	 *   the given body instead, as {@link Notifier.terminate} would.
	 */
	notify(body: string | null = null): void {
		logger.debug('notify()');

		if (this.#state === State.TERMINATED) {
			throw new InvalidStateError(this.#state);
		}

		const expires = Math.floor(
			(this.#expires_timestamp! - new Date().getTime()) / 1000
		);

		// expires_timer is about to trigger. Clean up the timer and terminate.
		if (expires <= 0) {
			if (!this.#expires_timer) {
				logger.error('expires timer is not set');
			}

			clearTimeout(this.#expires_timer!);

			this.terminate(body, 'timeout');
		} else {
			this.#sendNotify([`;expires=${expires}`], body);
		}
	}

	/**
	 * End the subscription, by sending the final NOTIFY.
	 *
	 * @param body - Body of the NOTIFY.
	 * @param reason - Value of the `reason` parameter of the
	 *   Subscription-State header field.
	 * @param retryAfter - Value of its `retry-after` parameter, in seconds.
	 *
	 * @remarks
	 * - Does nothing once the notifier has terminated, so a listener of
	 *   `expired` can call it without checking.
	 */
	terminate(
		body: string | null = null,
		reason: string | null = null,
		retryAfter: number | null = null
	): void {
		logger.debug('terminate()');

		if (this.#state === State.TERMINATED) {
			return;
		}

		const subsStateParameters = [];

		if (reason) {
			subsStateParameters.push(`;reason=${reason}`);
		}

		if (retryAfter !== null) {
			subsStateParameters.push(`;retry-after=${retryAfter}`);
		}

		this.#sendNotify(subsStateParameters, body, null, 'terminated');

		this.#terminateDialog(
			reason === 'timeout'
				? TerminationCode.SUBSCRIPTION_EXPIRED
				: TerminationCode.FINAL_NOTIFY_SENT
		);
	}

	#terminateDialog(termination_code: TerminationCode): void {
		if (this.#state === State.TERMINATED) {
			return;
		}
		this.#state = State.TERMINATED;

		clearTimeout(this.#expires_timer!);
		if (this.#dialog) {
			this.#dialog.terminate();
			this.#dialog = null;
		}
		logger.debug(`emit "terminated" code=${termination_code}`);

		this.emit('terminated', termination_code);
	}

	#setExpires(request: IncomingRequest): void {
		if (request.hasHeader('expires')) {
			this.#expires = parseInt(request.getHeader('expires')!);
		} else {
			this.#expires = this.#defaultExpires;
			logger.debug(
				`missing Expires header field, default value set: ${this.#expires}`
			);
		}
	}

	/**
	 * @param subsStateParameters - Parameters of the Subscription-State
	 *   header field, each written with its leading semicolon.
	 * @param body - Body of the NOTIFY.
	 * @param extraHeaders - Whole header field lines to add on top of the
	 *   ones every NOTIFY carries.
	 * @param state - Value of the Subscription-State header field. Taken
	 *   from the notifier state when not given.
	 */
	#sendNotify(
		subsStateParameters: string[],
		body: string | null = null,
		extraHeaders: string[] | null = null,
		state: string | null = null
	): void {
		// Prevent send notify after final notify.
		if (this.#state === State.TERMINATED) {
			logger.warn('final notify already sent');

			return;
		}

		// Build Subscription-State header with parameters.
		let subsState = `Subscription-State: ${state || this.#parseState()}`;

		for (const param of subsStateParameters) {
			subsState += param;
		}

		let headers = Utils.cloneArray(this.#headers);

		headers.push(subsState);

		if (extraHeaders) {
			headers = headers.concat(extraHeaders);
		}

		if (body) {
			headers.push(`Content-Type: ${this.#content_type}`);
		}

		this.#dialog!.sendRequest(JsSIP_C.NOTIFY, {
			body,
			extraHeaders: headers,
			eventHandlers: {
				onRequestTimeout: () => {
					this.#terminateDialog(TerminationCode.NOTIFY_RESPONSE_TIMEOUT);
				},
				onTransportError: () => {
					this.#terminateDialog(TerminationCode.NOTIFY_TRANSPORT_ERROR);
				},
				onErrorResponse: response => {
					if (response.status_code === 401 || response.status_code === 407) {
						this.#terminateDialog(TerminationCode.NOTIFY_AUTHENTICATION_FAILED);
					} else {
						this.#terminateDialog(TerminationCode.NOTIFY_NON_OK_RESPONSE);
					}
				},
				onDialogError: () => {
					this.#terminateDialog(TerminationCode.NOTIFY_NON_OK_RESPONSE);
				},
			},
		});
	}

	#setExpiresTimer(): void {
		this.#expires_timestamp = new Date().getTime() + this.#expires * 1000;

		clearTimeout(this.#expires_timer!);
		this.#expires_timer = setTimeout(() => {
			if (this.#state === State.TERMINATED) {
				return;
			}

			logger.debug('emit "expired"');

			// Client can hook into the 'expired' event and call terminate to send a custom notify.
			this.emit('expired');

			// This will be no-op if the client already called `terminate()`.
			this.terminate(null, 'timeout');
		}, this.#expires * 1000);
	}

	#parseState(): string {
		switch (this.#state) {
			case State.PENDING: {
				return 'pending';
			}
			case State.ACTIVE: {
				return 'active';
			}
			case State.TERMINATED: {
				return 'terminated';
			}
			default: {
				throw new TypeError('wrong state value');
			}
		}
	}
}

/**
 * The notifier side of a subscription.
 *
 * @module Notifier
 */

import { Method } from './constants.js';
import { Dialog, type DialogId } from './Dialog.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { InvalidStateError } from './errors.js';
import { Logger } from './Logger.js';
import type { IncomingRequest } from './SIPMessage.js';
import type { UACore } from './UACore.js';
import * as utils from './utils.js';

export type { DialogId } from './Dialog.js';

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
	/**
	 * The initial SUBSCRIBE could not establish a dialog, so it was answered
	 * 400 and nothing can be sent.
	 */
	NO_DIALOG = 7,
}

/**
 * State of the subscription. The Subscription-State header field of every
 * NOTIFY reports it.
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

// RFC 6665 3.1.1, default expires value.
const DEFAULT_EXPIRES_SEC = 900;

/**
 * Reported for each SUBSCRIBE the subscriber sends.
 */
export type NotifierSubscribeEvent = {
	/**
	 * Whether the SUBSCRIBE carries `Expires: 0`, so that it ends the
	 * subscription. A refresh does not.
	 */
	isUnsubscribe: boolean;
	/**
	 * The SUBSCRIBE request itself.
	 */
	request: IncomingRequest;
	/**
	 * Body of the SUBSCRIBE.
	 */
	body: string;
	/**
	 * Value of its Content-Type header field.
	 */
	contentType?: string;
};

/**
 * The events a {@link Notifier} emits.
 */
export type NotifierEvents = {
	/**
	 * A SUBSCRIBE arrived, the initial one included.
	 */
	subscribe: [event: NotifierSubscribeEvent];
	/**
	 * The subscription ran out. A listener may send a last body by calling
	 * `terminate()`. The notifier calls it itself if no listener does.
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
	 * The SUBSCRIBE to accept, as the `newSubscribe` event reported it.
	 */
	subscribe: IncomingRequest;
	/**
	 * Value of the Content-Type header field of every NOTIFY that carries a
	 * body.
	 */
	contentType: string;
	/**
	 * Whole `Name: value` header field lines to add to every NOTIFY. A
	 * `Contact` among them replaces the one the UA would use.
	 */
	extraHeaders?: string[];
	/**
	 * Value of the Allow-Events header field.
	 */
	allowEvents?: string;
	/**
	 * Whether the subscription starts out pending instead of active.
	 *
	 * @defaultValue `false`
	 */
	pending?: boolean;
	/**
	 * How long (in seconds) the subscription lasts if the SUBSCRIBE carries
	 * no Expires header field.
	 *
	 * @defaultValue `900`
	 */
	defaultExpires?: number;
};

/**
 * Options accepted by {@link Notifier.terminate}.
 */
export type NotifierTerminateOptions = {
	/**
	 * Body of the final NOTIFY.
	 */
	body?: string;
	/**
	 * Value of the `reason` parameter of its Subscription-State header
	 * field.
	 */
	reason?: string;
	/**
	 * Value of its `retry-after` parameter, in seconds.
	 */
	retryAfter?: number;
};

// What a NOTIFY is built from.
type SendNotifyOptions = {
	// Parameters of the Subscription-State header field, each written with
	// its leading semicolon.
	subsStateParameters: string[];
	body?: string;
	// Whole header field lines to add on top of the ones every NOTIFY
	// carries.
	extraHeaders?: string[];
	// Value of the Subscription-State header field. Taken from the notifier
	// state when not given.
	state?: string;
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
 *   const notifier = ua.notify({
 *     subscribe: request,
 *     contentType: 'application/pidf+xml',
 *   });
 *
 *   notifier.on('subscribe', ({ isUnsubscribe }) => {
 *     if (!isUnsubscribe) {
 *       notifier.notify('<presence/>');
 *     }
 *   });
 *
 *   notifier.start();
 * });
 * ```
 */
export class Notifier extends EnhancedEventEmitter<NotifierEvents> {
	/**
	 * Answer a SUBSCRIBE the UA cannot dispatch to an existing dialog. The
	 * callback is invoked if a notifier could serve it.
	 *
	 * @remarks
	 * - Called by the `UA`. The application must not call it.
	 * - A SUBSCRIBE that does not pass {@link Notifier.checkSubscribe} is
	 *   answered 400 and the callback is not invoked.
	 *
	 * @internal
	 */
	static initIncoming(request: IncomingRequest, callback: () => void): void {
		try {
			Notifier.checkSubscribe(request);
		} catch (error) {
			logger.warn(
				'Notifier.initIncoming: invalid request. Error: ',
				(error as Error).message
			);

			// RFC 6665 section 8.2.1: a SUBSCRIBE the notifier cannot read is
			// malformed.
			request.reply(400);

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

		if (subscribe.method !== Method.SUBSCRIBE) {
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
			const parsedExpires = parseInt(expires);

			if (!utils.isDecimal(parsedExpires) || parsedExpires < 0) {
				throw new TypeError(
					'Invalid Expires header field in subscribe request'
				);
			}
		}
	}

	readonly #ua: UACore;
	readonly #initialSubscribe: IncomingRequest;
	#dialog?: Dialog;
	#expires: number = 0;
	#expiresTimestamp?: number;
	#expiresTimer?: ReturnType<typeof setTimeout>;
	readonly #defaultExpires: number;
	#state: State;
	// Whether `start()` has run. Everything the notifier sends travels in the
	// dialog that creates.
	#started = false;
	readonly #contentType: string;
	readonly #headers: string[];
	readonly #contact: string;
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
	constructor(ua: UACore, options: NotifierOptions) {
		logger.debug('new');

		super();

		const {
			subscribe,
			contentType,
			extraHeaders,
			allowEvents,
			pending,
			defaultExpires,
		} = options;

		if (!contentType) {
			throw new TypeError('Not enough arguments. Missing contentType');
		}

		Notifier.checkSubscribe(subscribe);

		const eventName = subscribe.getHeader('event');

		this.#ua = ua;
		this.#initialSubscribe = subscribe;
		this.#defaultExpires = defaultExpires || DEFAULT_EXPIRES_SEC;

		// Notifier state: pending, active, terminated.
		this.#state = pending ? State.PENDING : State.ACTIVE;

		this.#contentType = contentType;
		this.#headers = utils.cloneArray(extraHeaders);
		this.#headers.push(`Event: ${eventName}`);

		// Use contact from extraHeaders or create it.
		const contact = this.#headers.find(header => header.startsWith('Contact'));

		if (contact) {
			this.#contact = contact;
		} else {
			this.#contact = `Contact: ${this.#ua.contact.toString()}`;

			this.#headers.push(this.#contact);
		}

		if (allowEvents) {
			this.#headers.push(`Allow-Events: ${allowEvents}`);
		}

		subscribe.toTag = utils.newTag();
	}

	/**
	 * State of the subscription.
	 */
	get state(): State {
		return this.#state;
	}

	/**
	 * Id of the dialog the subscription runs in, or `undefined` until
	 * {@link Notifier.start} creates it.
	 */
	get id(): DialogId | undefined {
		return this.#dialog ? this.#dialog.id : undefined;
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
		if (request.method !== Method.SUBSCRIBE) {
			request.reply(405);

			return;
		}

		this.#setExpires(request);

		// Create dialog for normal and fetch-subscribe.
		if (!this.#dialog) {
			try {
				this.#dialog = this.#ua.createDialog(request, 'UAS');
			} catch {
				// The SUBSCRIBE cannot establish a dialog. There is nothing left
				// to send a NOTIFY in, so the subscription is over.
				request.reply(400);
				this.#terminateDialog(TerminationCode.NO_DIALOG);

				return;
			}

			this.#dialog.on('@request', received => {
				this.receiveRequest(received);
			});
		}

		request.reply(200, undefined, [
			`Expires: ${this.#expires}`,
			`${this.#contact}`,
		]);

		const body = request.body;
		const contentType = request.getHeader('content-type');
		const isUnsubscribe = this.#expires === 0;

		if (!isUnsubscribe) {
			this.#setExpiresTimer();
		}

		this.emit('subscribe', { isUnsubscribe, request, body, contentType });

		if (isUnsubscribe) {
			this.#terminateDialog(TerminationCode.UNSUBSCRIBE_RECEIVED);
		}
	}

	/**
	 * Accept the subscription. It answers the SUBSCRIBE that created the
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

		this.#started = true;

		this.receiveRequest(this.#initialSubscribe);
	}

	/**
	 * Move a pending subscription to active. The next NOTIFY reports it.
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
	 * - {@link InvalidStateError} if the notifier has not started, or has
	 *   already terminated.
	 *
	 * @remarks
	 * - When the subscription has run out, this sends the final NOTIFY with
	 *   the given body instead, as {@link Notifier.terminate} would.
	 */
	notify(body?: string): void {
		logger.debug('notify()');

		if (!this.#started || this.#state === State.TERMINATED) {
			throw new InvalidStateError(this.#state);
		}

		const expires = Math.floor(
			(this.#expiresTimestamp! - new Date().getTime()) / 1000
		);

		// expiresTimer is about to trigger. Clean up the timer and terminate.
		if (expires <= 0) {
			if (!this.#expiresTimer) {
				logger.error('expires timer is not set');
			}

			clearTimeout(this.#expiresTimer);

			this.terminate({ body, reason: 'timeout' });
		} else {
			this.#sendNotify({
				subsStateParameters: [`;expires=${expires}`],
				body,
			});
		}
	}

	/**
	 * End the subscription, by sending the final NOTIFY.
	 *
	 * @throws
	 * - {@link InvalidStateError} if the notifier has not started.
	 *
	 * @remarks
	 * - Does nothing once the notifier has terminated, so a listener of
	 *   `expired` can call it without checking.
	 */
	terminate({ body, reason, retryAfter }: NotifierTerminateOptions = {}): void {
		logger.debug('terminate()');

		if (!this.#started) {
			throw new InvalidStateError(this.#state);
		}

		if (this.#state === State.TERMINATED) {
			return;
		}

		const subsStateParameters = [];

		if (reason) {
			subsStateParameters.push(`;reason=${reason}`);
		}

		if (retryAfter !== undefined) {
			subsStateParameters.push(`;retry-after=${retryAfter}`);
		}

		this.#sendNotify({
			subsStateParameters,
			body,
			state: 'terminated',
		});

		this.#terminateDialog(
			reason === 'timeout'
				? TerminationCode.SUBSCRIPTION_EXPIRED
				: TerminationCode.FINAL_NOTIFY_SENT
		);
	}

	#terminateDialog(terminationCode: TerminationCode): void {
		if (this.#state === State.TERMINATED) {
			return;
		}

		this.#state = State.TERMINATED;

		clearTimeout(this.#expiresTimer);

		if (this.#dialog) {
			this.#dialog.terminate();
			this.#dialog = undefined;
		}

		logger.debug(`emit "terminated" code=${terminationCode}`);

		this.emit('terminated', terminationCode);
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

	#sendNotify({
		subsStateParameters,
		body,
		extraHeaders,
		state,
	}: SendNotifyOptions): void {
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

		let headers = utils.cloneArray(this.#headers);

		headers.push(subsState);

		if (extraHeaders) {
			headers = headers.concat(extraHeaders);
		}

		if (body) {
			headers.push(`Content-Type: ${this.#contentType}`);
		}

		const requestSender = this.#dialog!.createRequestSender(Method.NOTIFY, {
			body,
			extraHeaders: headers,
		});

		requestSender.on('@requesttimeout', () => {
			this.#terminateDialog(TerminationCode.NOTIFY_RESPONSE_TIMEOUT);
		});

		requestSender.on('@transporterror', () => {
			this.#terminateDialog(TerminationCode.NOTIFY_TRANSPORT_ERROR);
		});

		requestSender.on('@errorresponse', response => {
			if (response.statusCode === 401 || response.statusCode === 407) {
				this.#terminateDialog(TerminationCode.NOTIFY_AUTHENTICATION_FAILED);
			} else {
				this.#terminateDialog(TerminationCode.NOTIFY_NON_OK_RESPONSE);
			}
		});

		requestSender.on('@dialogerror', () => {
			this.#terminateDialog(TerminationCode.NOTIFY_NON_OK_RESPONSE);
		});

		requestSender.send();
	}

	#setExpiresTimer(): void {
		this.#expiresTimestamp = new Date().getTime() + this.#expires * 1000;

		clearTimeout(this.#expiresTimer);
		this.#expiresTimer = setTimeout(() => {
			if (this.#state === State.TERMINATED) {
				return;
			}

			// Client can hook into the 'expired' event and call terminate to send a custom notify.
			this.emit('expired');

			// This will be no-op if the client already called `terminate()`.
			this.terminate({ reason: 'timeout' });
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

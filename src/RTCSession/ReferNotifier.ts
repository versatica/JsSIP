import { Method, REASON_PHRASE } from '../constants.js';
import type { CreateRequestSender } from '../Dialog/RequestSender.js';
import { Logger } from '../Logger.js';

const logger = new Logger('RTCSession:ReferNotifier');

const EVENT_TYPE = 'refer';
const BODY_TYPE = 'message/sipfrag;version=2.0';

/**
 * How long the subscription lasts when the REFER indicated no duration.
 */
const DEFAULT_EXPIRES_SEC = 300;

/**
 * What a refer notifier is built with.
 *
 * @internal
 */
export type ReferNotifierOptions = {
	/**
	 * Value of the `id` parameter of the Event header field, which ties the
	 * notifications to the REFER.
	 */
	id: number;
	/**
	 * Builds the sender that sends each NOTIFY.
	 */
	createRequestSender: CreateRequestSender;
	/**
	 * How long (in seconds) the subscription lasts.
	 */
	expires?: number;
};

/**
 * Reports the progress of a transfer to the peer that asked for it, by
 * sending a NOTIFY per
 * [RFC 3515](https://datatracker.ietf.org/doc/html/rfc3515).
 */
export class ReferNotifier {
	readonly #createRequestSender: CreateRequestSender;
	readonly #id: number;
	readonly #expires: number;
	#active = true;

	/**
	 * @remarks
	 * - The first NOTIFY is the `100` the session reports once it is
	 *   listening, not one the constructor sends.
	 */
	constructor({ id, createRequestSender, expires }: ReferNotifierOptions) {
		this.#createRequestSender = createRequestSender;
		this.#id = id;
		this.#expires = expires || DEFAULT_EXPIRES_SEC;
	}

	/**
	 * Report the given status code to the peer.
	 *
	 * @param code - Status code reached by the transfer. From 200 on, the
	 *   subscription is terminated.
	 * @param reason - Reason phrase. The one the IANA registry gives for the
	 *   status code when not given.
	 */
	notify(code: number, reason?: string): void {
		logger.debug('notify()');

		if (this.#active === false) {
			return;
		}

		reason = reason || REASON_PHRASE[code] || '';

		let state;

		if (code >= 200) {
			state = 'terminated;reason=noresource';
		} else {
			state = `active;expires=${this.#expires}`;
		}

		const requestSender = this.#createRequestSender(Method.NOTIFY, {
			extraHeaders: [
				`Event: ${EVENT_TYPE};id=${this.#id}`,
				`Subscription-State: ${state}`,
				`Content-Type: ${BODY_TYPE}`,
			],
			body: `SIP/2.0 ${code} ${reason}`,
		});

		if (!requestSender) {
			logger.warn('notify() | no dialog to report the transfer within');

			return;
		}

		// If a negative response is received, subscription is canceled.
		requestSender.on('@errorresponse', () => {
			this.#active = false;
		});

		requestSender.send();
	}
}

import * as JsSIP_C from '../Constants';
import { Method } from '../Constants';
import type { GetRequestSender } from '../Dialog/RequestSender';
import { EnhancedEventEmitter } from '../enhancedEvents';
import { Logger } from '../Logger';

const logger = new Logger('RTCSession:ReferNotifier');

const EVENT_TYPE = 'refer';
const BODY_TYPE = 'message/sipfrag;version=2.0';

/**
 * How long the subscription lasts when the REFER indicated no duration.
 */
const DEFAULT_EXPIRES_SEC = 300;

/**
 * What a refer notifier asks of the session the transfer was asked on.
 */
export type ReferNotifierEvents = {
	// Private events.
	'@getrequestsender': GetRequestSender;
};

/**
 * Reports the progress of a transfer to the peer that asked for it, by
 * sending a NOTIFY per
 * [RFC 3515](https://datatracker.ietf.org/doc/html/rfc3515).
 */
export class ReferNotifier extends EnhancedEventEmitter<ReferNotifierEvents> {
	#id: number;
	#expires: number;
	#active = true;

	/**
	 * @param id - Value of the `id` parameter of the Event header field, which
	 *   ties the notifications to the REFER.
	 * @param expires - How long (in seconds) the subscription lasts.
	 *
	 * @remarks
	 * - The first NOTIFY is the `100` the session reports once it is
	 *   listening, not one the constructor sends.
	 */
	constructor(id: number, expires?: number) {
		super();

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

		reason = reason || JsSIP_C.REASON_PHRASE[code] || '';

		let state;

		if (code >= 200) {
			state = 'terminated;reason=noresource';
		} else {
			state = `active;expires=${this.#expires}`;
		}

		this.emit(
			'@getrequestsender',
			Method.NOTIFY,
			{
				extraHeaders: [
					`Event: ${EVENT_TYPE};id=${this.#id}`,
					`Subscription-State: ${state}`,
					`Content-Type: ${BODY_TYPE}`,
				],
				body: `SIP/2.0 ${code} ${reason}`,
			},
			requestSender => {
				// If a negative response is received, subscription is canceled.
				requestSender.on('@errorresponse', () => {
					this.#active = false;
				});

				requestSender.send();
			}
		);
	}
}

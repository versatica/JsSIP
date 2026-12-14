import * as JsSIP_C from '../Constants';
import { Method } from '../Constants';
import type { DialogSendRequestOptions } from '../Dialog';
import { Logger } from '../Logger';

const logger = new Logger('RTCSession:ReferNotifier');

const C = {
	event_type: 'refer',
	body_type: 'message/sipfrag;version=2.0',
	expires: 300,
};

/**
 * The `RTCSession` surface a refer notifier depends on.
 *
 * TODO: Replace with `import type { RTCSession } from '../RTCSession'` once
 * `RTCSession` is ported to TypeScript.
 */
export interface ReferNotifierSession {
	sendRequest(method: string, options?: DialogSendRequestOptions): void;
}

/**
 * Reports the progress of a transfer to the peer that asked for it, by
 * sending a NOTIFY per
 * [RFC 3515](https://datatracker.ietf.org/doc/html/rfc3515).
 */
export class ReferNotifier {
	#session: ReferNotifierSession;
	#id: number;
	#expires: number;
	#active = true;

	/**
	 * @param session - The session the transfer was asked on.
	 * @param id - Value of the `id` parameter of the Event header field, which
	 *   ties the notifications to the REFER.
	 * @param expires - How long (in seconds) the subscription lasts.
	 */
	constructor(session: ReferNotifierSession, id: number, expires?: number) {
		this.#session = session;
		this.#id = id;
		this.#expires = expires || C.expires;

		// The creation of a Notifier results in an immediate NOTIFY.
		this.notify(100);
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

		// Put this in a try/catch block.
		this.#session.sendRequest(Method.NOTIFY, {
			extraHeaders: [
				`Event: ${C.event_type};id=${this.#id}`,
				`Subscription-State: ${state}`,
				`Content-Type: ${C.body_type}`,
			],
			body: `SIP/2.0 ${code} ${reason}`,
			eventHandlers: {
				// If a negative response is received, subscription is canceled.
				onErrorResponse: () => {
					this.#active = false;
				},
			},
		});
	}
}

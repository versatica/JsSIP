import { Method } from '../constants.js';
import type { DialogRequestOptions } from '../Dialog.js';
import { EnhancedEventEmitter } from '../enhancedEvents.js';
import { RequestSender } from '../RequestSender.js';
import type { IncomingResponse, OutgoingRequest } from '../SIPMessage.js';
import type { ClientTransaction } from '../Transactions.js';
import type { UACore } from '../UACore.js';

/**
 * Builds the sender a child uses to send an in-dialog request. The session
 * passes one to each child it builds.
 *
 * @returns `undefined` if the call has no dialog. The child decides what to
 *   do then.
 *
 * @internal
 */
export type CreateRequestSender = (
	method: Method,
	options: DialogRequestOptions
) => DialogRequestSender | undefined;

/**
 * What a dialog request sender reports to the applicant.
 */
export type DialogRequestSenderEvents = {
	// Private events.
	/**
	 * The request is on its way, over the transaction reported. The dialog
	 * listens, to keep its `uacPendingReply`.
	 */
	'@sent': [transaction: ClientTransaction];
	'@requestpending': [response: IncomingResponse];
	'@requesttimeout': [];
	'@transporterror': [];
	'@successresponse': [response: IncomingResponse];
	'@errorresponse': [response: IncomingResponse];
	'@authenticated': [request: OutgoingRequest];
	'@dialogerror': [response: IncomingResponse];
};

export class DialogRequestSender extends EnhancedEventEmitter<DialogRequestSenderEvents> {
	readonly #ua: UACore;
	readonly #request: OutgoingRequest;

	constructor(ua: UACore, request: OutgoingRequest) {
		super();

		this.#ua = ua;
		this.#request = request;
	}

	get request(): OutgoingRequest {
		return this.#request;
	}

	send(): void {
		const requestSender = new RequestSender(this.#ua, this.#request);

		requestSender.on('@requesttimeout', () => {
			this.emit('@requesttimeout');
		});

		requestSender.on('@transporterror', () => {
			this.emit('@transporterror');
		});

		requestSender.on('@authenticated', request => {
			this.emit('@authenticated', request);
		});

		requestSender.on('@receiveresponse', response => {
			this.#receiveResponse(response);
		});

		requestSender.send();

		// NOTE: `send()` always creates the client transaction.
		this.emit('@sent', requestSender.clientTransaction!);
	}

	#receiveResponse(response: IncomingResponse): void {
		// RFC 3261 section 12.2.1.2: a 408 or a 481 to a request within a
		// dialog ends it.
		if (response.statusCode === 408 || response.statusCode === 481) {
			this.emit('@dialogerror', response);
		}

		// RFC 3261 section 14.1: the peer is offering at the same time as we
		// are. Whoever sent the request waits and offers again, with an offer
		// built from what the media is by then.
		else if (
			response.statusCode === 491 &&
			(response.method === Method.INVITE || response.method === Method.UPDATE)
		) {
			this.emit('@requestpending', response);
		} else if (response.statusCode >= 200 && response.statusCode < 300) {
			this.emit('@successresponse', response);
		} else if (response.statusCode >= 300) {
			this.emit('@errorresponse', response);
		}
	}
}

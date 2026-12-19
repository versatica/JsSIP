import { Method } from '../constants.js';
import type { Dialog, DialogRequestOptions } from '../Dialog.js';
import { EnhancedEventEmitter } from '../enhancedEvents.js';
import { RequestSender } from '../RequestSender.js';
import type { IncomingResponse, OutgoingRequest } from '../SIPMessage.js';
import { Status as TransactionStatus } from '../Transactions.js';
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
	'@requesttimeout': [];
	'@transporterror': [];
	'@successresponse': [response: IncomingResponse];
	'@errorresponse': [response: IncomingResponse];
	'@authenticated': [request: OutgoingRequest];
	'@dialogerror': [response: IncomingResponse];
};

export class DialogRequestSender extends EnhancedEventEmitter<DialogRequestSenderEvents> {
	readonly #dialog: Dialog;
	readonly #ua: UACore;
	readonly #request: OutgoingRequest;
	/**
	 * RFC3261 14.1 Modifying an Existing Session. UAC Behavior.
	 */
	#reattempt = false;

	constructor(dialog: Dialog, request: OutgoingRequest) {
		super();

		this.#dialog = dialog;
		this.#ua = dialog.ua;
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

		const clientTransaction = requestSender.clientTransaction;

		// RFC3261 14.2 Modifying an Existing Session -UAC BEHAVIOR-.
		//
		// NOTE: `send()` always creates the client transaction, and the `'state'
		// in` check just narrows out `AckClientTransaction` (the only one with no
		// state), which the method check already makes impossible here.
		if (
			(this.#request.method === Method.INVITE ||
				(this.#request.method === Method.UPDATE && this.#request.body)) &&
			clientTransaction &&
			'state' in clientTransaction &&
			clientTransaction.state !== TransactionStatus.TERMINATED
		) {
			this.#dialog.uacPendingReply = true;

			const stateChanged = (): void => {
				if (
					clientTransaction.state === TransactionStatus.ACCEPTED ||
					clientTransaction.state === TransactionStatus.COMPLETED ||
					clientTransaction.state === TransactionStatus.TERMINATED
				) {
					clientTransaction.removeListener('@statechanged', stateChanged);
					this.#dialog.uacPendingReply = false;
				}
			};

			clientTransaction.on('@statechanged', stateChanged);
		}
	}

	#receiveResponse(response: IncomingResponse): void {
		// RFC3261 12.2.1.2 408 or 481 is received for a request within a dialog.
		if (response.statusCode === 408 || response.statusCode === 481) {
			this.emit('@dialogerror', response);
		} else if (
			response.method === Method.INVITE &&
			response.statusCode === 491
		) {
			if (this.#reattempt) {
				this.emit('@errorresponse', response);
			} else {
				// NOTE: The dialog always has a local sequence number here, since
				// `Dialog.sendRequest()` created the request being retried.
				const localSeqnum = (this.#dialog.localSeqnum ?? 0) + 1;

				this.#dialog.localSeqnum = localSeqnum;
				this.#request.cseq = localSeqnum;

				setTimeout(() => {
					if (!this.#dialog.isTerminated()) {
						this.#reattempt = true;
						this.send();
					}
				}, 1000);
			}
		} else if (response.statusCode >= 200 && response.statusCode < 300) {
			this.emit('@successresponse', response);
		} else if (response.statusCode >= 300) {
			this.emit('@errorresponse', response);
		}
	}
}

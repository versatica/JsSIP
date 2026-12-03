import type { UA } from '../UA';
import * as JsSIP_C from '../Constants';
import type { Dialog } from '../Dialog';
import { RequestSender } from '../RequestSender';
import type { IncomingResponse, OutgoingRequest } from '../SIPMessage';
import * as Transactions from '../Transactions';

/**
 * The callbacks a dialog request sender reports to the applicant. Every one of
 * them is optional; the ones left out fall back to `DEFAULT_EVENT_HANDLERS`.
 */
export interface DialogRequestSenderEventHandlers {
	onRequestTimeout(): void;
	onTransportError(): void;
	onSuccessResponse(response: IncomingResponse): void;
	onErrorResponse(response: IncomingResponse): void;
	onAuthenticated(request: OutgoingRequest): void;
	onDialogError(response: IncomingResponse): void;
}

// Default event handlers.
const DEFAULT_EVENT_HANDLERS: DialogRequestSenderEventHandlers = {
	onRequestTimeout: () => {},
	onTransportError: () => {},
	onSuccessResponse: () => {},
	onErrorResponse: () => {},
	onAuthenticated: () => {},
	onDialogError: () => {},
};

export class DialogRequestSender {
	#dialog: Dialog;
	#ua: UA;
	#request: OutgoingRequest;
	#eventHandlers: DialogRequestSenderEventHandlers;

	/**
	 * RFC3261 14.1 Modifying an Existing Session. UAC Behavior.
	 */
	#reattempt = false;

	constructor(
		dialog: Dialog,
		request: OutgoingRequest,
		eventHandlers: Partial<DialogRequestSenderEventHandlers>
	) {
		this.#dialog = dialog;
		this.#ua = dialog.ua;
		this.#request = request;

		this.#eventHandlers = Object.assign(eventHandlers, {
			onRequestTimeout:
				eventHandlers.onRequestTimeout ||
				DEFAULT_EVENT_HANDLERS.onRequestTimeout,
			onTransportError:
				eventHandlers.onTransportError ||
				DEFAULT_EVENT_HANDLERS.onTransportError,
			onSuccessResponse:
				eventHandlers.onSuccessResponse ||
				DEFAULT_EVENT_HANDLERS.onSuccessResponse,
			onErrorResponse:
				eventHandlers.onErrorResponse || DEFAULT_EVENT_HANDLERS.onErrorResponse,
			onAuthenticated:
				eventHandlers.onAuthenticated || DEFAULT_EVENT_HANDLERS.onAuthenticated,
			onDialogError:
				eventHandlers.onDialogError || DEFAULT_EVENT_HANDLERS.onDialogError,
		});
	}

	get request(): OutgoingRequest {
		return this.#request;
	}

	send(): void {
		const request_sender = new RequestSender(this.#ua, this.#request, {
			onRequestTimeout: () => {
				this.#eventHandlers.onRequestTimeout();
			},
			onTransportError: () => {
				this.#eventHandlers.onTransportError();
			},
			onAuthenticated: request => {
				this.#eventHandlers.onAuthenticated(request);
			},
			onReceiveResponse: response => {
				this.#receiveResponse(response);
			},
		});

		request_sender.send();

		const clientTransaction = request_sender.clientTransaction;

		// RFC3261 14.2 Modifying an Existing Session -UAC BEHAVIOR-.
		//
		// NOTE: `send()` always creates the client transaction, and the `'state'
		// in` check just narrows out `AckClientTransaction` (the only one with no
		// state), which the method check already makes impossible here.
		if (
			(this.#request.method === JsSIP_C.INVITE ||
				(this.#request.method === JsSIP_C.UPDATE && this.#request.body)) &&
			clientTransaction &&
			'state' in clientTransaction &&
			clientTransaction.state !== Transactions.Status.TERMINATED
		) {
			this.#dialog.uac_pending_reply = true;

			const stateChanged = (): void => {
				if (
					clientTransaction.state === Transactions.Status.ACCEPTED ||
					clientTransaction.state === Transactions.Status.COMPLETED ||
					clientTransaction.state === Transactions.Status.TERMINATED
				) {
					clientTransaction.removeListener('stateChanged', stateChanged);
					this.#dialog.uac_pending_reply = false;
				}
			};

			clientTransaction.on('stateChanged', stateChanged);
		}
	}

	#receiveResponse(response: IncomingResponse): void {
		// RFC3261 12.2.1.2 408 or 481 is received for a request within a dialog.
		if (response.status_code === 408 || response.status_code === 481) {
			this.#eventHandlers.onDialogError(response);
		} else if (
			response.method === JsSIP_C.INVITE &&
			response.status_code === 491
		) {
			if (this.#reattempt) {
				this.#eventHandlers.onErrorResponse(response);
			} else {
				// NOTE: The dialog always has a local sequence number here, since
				// `Dialog.sendRequest()` created the request being retried.
				const local_seqnum = (this.#dialog.local_seqnum ?? 0) + 1;

				this.#dialog.local_seqnum = local_seqnum;
				this.#request.cseq = local_seqnum;

				setTimeout(() => {
					if (!this.#dialog.isTerminated()) {
						this.#reattempt = true;
						this.send();
					}
				}, 1000);
			}
		} else if (response.status_code >= 200 && response.status_code < 300) {
			this.#eventHandlers.onSuccessResponse(response);
		} else if (response.status_code >= 300) {
			this.#eventHandlers.onErrorResponse(response);
		}
	}
}

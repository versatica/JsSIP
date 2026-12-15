import { Method } from './Constants';
import { DialogRequestSender } from './Dialog/RequestSender';
import { EnhancedEventEmitter } from './enhancedEvents';
import { Logger } from './Logger';
import { NameAddrHeader } from './NameAddrHeader';
import {
	type IncomingMessage,
	type IncomingRequest,
	IncomingResponse,
	OutgoingRequest,
} from './SIPMessage';
import * as Transactions from './Transactions';
import type { UA } from './UA';
import { URI } from './URI';
import * as Utils from './Utils';

const logger = new Logger('Dialog');

/**
 * Dialog states.
 */
export enum Status {
	EARLY = 1,
	CONFIRMED = 2,
	TERMINATED = 3,
}

/**
 * Why a dialog could not be created. Reported by the `DialogError` carrying
 * it, both as its `reason` and as its `message`.
 */
export enum DialogErrorReason {
	NO_CONTACT = 'missing Contact header field',
	NO_ID = 'missing Call-ID or tags',
}

/**
 * Thrown by `Dialog.Create()` when the message cannot establish a dialog.
 */
export class DialogError extends Error {
	override name = 'DIALOG_ERROR';
	readonly reason: DialogErrorReason;

	constructor(reason: DialogErrorReason) {
		super(reason);

		this.reason = reason;
	}
}

/**
 * Which side of the dialog the local peer is on.
 *
 * @see
 * - [RFC 3261 section 12.1.1](https://datatracker.ietf.org/doc/html/rfc3261#section-12.1.1)
 * - [RFC 3261 section 12.1.2](https://datatracker.ietf.org/doc/html/rfc3261#section-12.1.2)
 */
export type DialogType = 'UAS' | 'UAC';

/**
 * Dialog id, as
 * [RFC 3261 Section 12.1](https://datatracker.ietf.org/doc/html/rfc3261#section-12.1)
 * defines it.
 *
 * @remarks
 * - Its `toString()` is the key the UA indexes dialogs by.
 */
export class DialogId {
	/**
	 * @param call_id - Value of the Call-ID header field of the request that
	 *   created the dialog.
	 * @param local_tag - The local tag, so the one of the From header field
	 *   for a UAC and the one of the To header field for a UAS.
	 * @param remote_tag - The remote tag, so the one of the To header field
	 *   for a UAC and the one of the From header field for a UAS.
	 */
	constructor(
		readonly call_id: string,
		readonly local_tag: string,
		readonly remote_tag: string
	) {}

	/**
	 * The three of them concatenated, which is the key the UA indexes dialogs
	 * by.
	 */
	toString(): string {
		return `${this.call_id}${this.local_tag}${this.remote_tag}`;
	}
}

/**
 * Options accepted by `sendRequest()` and `createRequestSender()`.
 */
export type DialogRequestOptions = {
	extraHeaders?: string[] | null;
	body?: string | null;
};

/**
 * What a dialog reports to the UA that holds it.
 */
export type DialogEvents = {
	// Private events.
	'@closed': [];
	'@request': [request: IncomingRequest];
	'@replaces': [request: IncomingRequest];
};

// RFC 3261 12.1.
export class Dialog extends EnhancedEventEmitter<DialogEvents> {
	/**
	 * Create a dialog out of the given message.
	 *
	 * -throws {DialogError} if the message cannot establish a dialog.
	 */
	static Create(
		ua: UA,
		message: IncomingMessage,
		type: DialogType,
		state: Status = Status.CONFIRMED
	): Dialog {
		if (!message.hasHeader('contact')) {
			const error = new DialogError(DialogErrorReason.NO_CONTACT);

			logger.warn(
				'Create() | cannot create %s dialog [reason:%s]',
				type,
				error.reason
			);

			throw error;
		}

		// RFC 3261 12.1.1 and 12.1.2.
		const call_id = message.call_id;
		const local_tag = type === 'UAS' ? message.to_tag : message.from_tag;
		const remote_tag = type === 'UAS' ? message.from_tag : message.to_tag;

		if (!call_id || !local_tag || !remote_tag) {
			const error = new DialogError(DialogErrorReason.NO_ID);

			logger.warn(
				'Create() | cannot create %s dialog [reason:%s]',
				type,
				error.reason
			);

			throw error;
		}

		return new Dialog(
			ua,
			message,
			type,
			state,
			new DialogId(call_id, local_tag, remote_tag)
		);
	}

	#ua: UA;
	#uacPendingReply = false;
	#uasPendingReply = false;
	// CSeq carried by the ACK of the INVITE of each direction.
	#incomingAckSeqnum?: number;
	#outgoingAckSeqnum?: number;
	// `#localSeqnum` is lazily set by `#createRequest()` on dialogs created by
	// an incoming request.
	#localSeqnum?: number;
	#remoteSeqnum?: number;
	#id: DialogId;
	#state: Status;
	#localUri: URI;
	#remoteUri: URI;
	#remoteTarget: URI;
	#routeSet: string[];

	/**
	 * Private so that a dialog can only be built through `Create()`, which
	 * is the one that rejects a message that cannot establish one. That is what
	 * lets every field above be definitely assigned.
	 */
	private constructor(
		ua: UA,
		message: IncomingMessage,
		type: DialogType,
		state: Status,
		id: DialogId
	) {
		super();

		this.#ua = ua;
		this.#id = id;

		if (message instanceof IncomingResponse) {
			state = message.status_code < 200 ? Status.EARLY : Status.CONFIRMED;
		}

		// NOTE: The non-null assertions below throw if a mandatory header field
		// is missing or unparseable.
		const contact = message.parseHeader<NameAddrHeader>('contact')!;

		// RFC 3261 12.1.1.
		if (type === 'UAS') {
			this.#state = state;
			this.#remoteSeqnum = message.cseq;
			this.#localUri = message.parseHeader<NameAddrHeader>('to')!.uri;
			this.#remoteUri = message.parseHeader<NameAddrHeader>('from')!.uri;
			this.#remoteTarget = contact.uri;
			this.#routeSet = message.getHeaders('record-route');
			this.#incomingAckSeqnum = message.cseq;
			this.#outgoingAckSeqnum = undefined;
		}
		// RFC 3261 12.1.2.
		else {
			this.#state = state;
			this.#localSeqnum = message.cseq;
			this.#localUri = message.parseHeader<NameAddrHeader>('from')!.uri;
			this.#remoteUri = message.parseHeader<NameAddrHeader>('to')!.uri;
			this.#remoteTarget = contact.uri;
			this.#routeSet = message.getHeaders('record-route').reverse();
			this.#incomingAckSeqnum = undefined;
			this.#outgoingAckSeqnum = this.#localSeqnum;
		}

		this.#ua.newDialog(this);
		logger.debug(
			`new ${type} dialog created with status ${this.#state === Status.EARLY ? 'EARLY' : 'CONFIRMED'}`
		);
	}

	get id(): DialogId {
		return this.#id;
	}

	/**
	 * `Dialog/RequestSender` reads it.
	 */
	get ua(): UA {
		return this.#ua;
	}

	get local_seqnum(): number | undefined {
		return this.#localSeqnum;
	}

	set local_seqnum(num: number | undefined) {
		this.#localSeqnum = num;
	}

	get uac_pending_reply(): boolean {
		return this.#uacPendingReply;
	}

	set uac_pending_reply(pending: boolean) {
		this.#uacPendingReply = pending;
	}

	get uas_pending_reply(): boolean {
		return this.#uasPendingReply;
	}

	isTerminated(): boolean {
		return this.#state === Status.TERMINATED;
	}

	update(message: IncomingMessage, type: DialogType): void {
		this.#state = Status.CONFIRMED;

		logger.debug(`dialog ${this.#id.toString()}  changed to CONFIRMED state`);

		if (type === 'UAC') {
			// RFC 3261 13.2.2.4.
			this.#routeSet = message.getHeaders('record-route').reverse();
		}
	}

	terminate(): void {
		logger.debug(`dialog ${this.#id.toString()} deleted`);

		this.#state = Status.TERMINATED;
		this.emit('@closed');
	}

	/**
	 * Build the sender of a request within the dialog, so that its events can
	 * be listened for before anything is sent.
	 *
	 * @internal
	 */
	createRequestSender(
		method: string,
		options: DialogRequestOptions = {}
	): DialogRequestSender {
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const body = options.body || undefined;
		const request = this.#createRequest(method, extraHeaders, body);
		const requestSender = new DialogRequestSender(this, request);

		// Increase the local CSeq on authentication.
		//
		// NOTE: Listened for here, so that it is done before the applicant is
		// told.
		requestSender.on('@authenticated', () => {
			// NOTE: `#createRequest()` above made sure there is a local sequence
			// number.
			this.#localSeqnum = (this.#localSeqnum ?? 0) + 1;

			// In case of re-INVITE store outgoing ack_seqnum for its CANCEL or ACK.
			if (request.method === Method.INVITE) {
				this.#outgoingAckSeqnum = this.#localSeqnum;
			}
		});

		return requestSender;
	}

	sendRequest(
		method: string,
		options: DialogRequestOptions = {}
	): OutgoingRequest {
		const requestSender = this.createRequestSender(method, options);

		requestSender.send();

		// Return the instance of OutgoingRequest.
		return requestSender.request;
	}

	/**
	 * Take over an out of dialog INVITE that names this dialog in its
	 * Replaces header field.
	 *
	 * @remarks
	 * - The owner answers it. A dialog with no listener was not created by an
	 *   INVITE, so none can replace it, and it gets the 481 of
	 *   [RFC 3891 section 3](https://datatracker.ietf.org/doc/html/rfc3891#section-3).
	 */
	receiveReplaces(request: IncomingRequest): void {
		if (this.listenerCount('@replaces') === 0) {
			request.reply(481);

			return;
		}

		this.emit('@replaces', request);
	}

	receiveRequest(request: IncomingRequest): void {
		// Check in-dialog request.
		if (!this.#checkInDialogRequest(request)) {
			return;
		}

		// ACK received. Cleanup this.#incomingAckSeqnum.
		if (
			request.method === Method.ACK &&
			this.#incomingAckSeqnum !== undefined
		) {
			this.#incomingAckSeqnum = undefined;
		}
		// INVITE received. Set this.#incomingAckSeqnum.
		else if (request.method === Method.INVITE) {
			this.#incomingAckSeqnum = request.cseq;
		}

		this.emit('@request', request);
	}

	// RFC 3261 12.2.1.1.
	#createRequest(
		method: string,
		extraHeaders: string[],
		body?: string
	): OutgoingRequest {
		extraHeaders = Utils.cloneArray(extraHeaders);

		if (!this.#localSeqnum) {
			this.#localSeqnum = Math.floor(Math.random() * 10000);
		}

		// CANCEL and ACK must use the same sequence number as the INVITE.
		const cseq =
			method === Method.CANCEL || method === Method.ACK
				? this.#outgoingAckSeqnum
				: (this.#localSeqnum += 1);

		// In case of re-INVITE store ack_seqnum for future CANCEL or ACK.
		if (method === Method.INVITE) {
			this.#outgoingAckSeqnum = cseq;
		}

		const request = new OutgoingRequest(
			method,
			this.#remoteTarget,
			this.#ua,
			{
				cseq: cseq ?? undefined,
				call_id: this.#id.call_id,
				from_uri: this.#localUri,
				from_tag: this.#id.local_tag,
				to_uri: this.#remoteUri,
				to_tag: this.#id.remote_tag,
				route_set: this.#routeSet,
			},
			extraHeaders,
			body
		);

		return request;
	}

	// RFC 3261 12.2.2.
	#checkInDialogRequest(request: IncomingRequest): boolean {
		// NOTE: CSeq is a mandatory header field, so `sanityCheck` already
		// dropped the request if it had none.
		const cseq = request.cseq!;

		if (!this.#remoteSeqnum) {
			this.#remoteSeqnum = cseq;
		} else if (cseq < this.#remoteSeqnum) {
			if (request.method === Method.ACK) {
				// We are not expecting any ACK with lower seqnum than the current one.
				// Or this is not the ACK we are waiting for.
				if (
					this.#incomingAckSeqnum === undefined ||
					cseq !== this.#incomingAckSeqnum
				) {
					return false;
				}
			} else {
				request.reply(500);

				return false;
			}
		} else if (cseq > this.#remoteSeqnum) {
			this.#remoteSeqnum = cseq;
		}

		// NOTE: An in-dialog request always reaches the dialog through its server
		// transaction, which the `UA` creates before routing it.
		const server_transaction = request.server_transaction!;

		// RFC3261 14.2 Modifying an Existing Session -UAS BEHAVIOR-.
		if (
			request.method === Method.INVITE ||
			(request.method === Method.UPDATE && request.body)
		) {
			if (this.#uacPendingReply === true) {
				request.reply(491);
			} else if (this.#uasPendingReply === true) {
				const retryAfter = ((Math.random() * 10) | 0) + 1;

				request.reply(500, null, [`Retry-After:${retryAfter}`]);

				return false;
			} else {
				this.#uasPendingReply = true;

				const stateChanged = (): void => {
					if (
						server_transaction.state === Transactions.Status.ACCEPTED ||
						server_transaction.state === Transactions.Status.COMPLETED ||
						server_transaction.state === Transactions.Status.TERMINATED
					) {
						server_transaction.removeListener('@statechanged', stateChanged);
						this.#uasPendingReply = false;
					}
				};

				server_transaction.on('@statechanged', stateChanged);
			}

			// RFC3261 12.2.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				server_transaction.on('@statechanged', () => {
					if (server_transaction.state === Transactions.Status.ACCEPTED) {
						this.#remoteTarget =
							request.parseHeader<NameAddrHeader>('contact')!.uri;
					}
				});
			}
		} else if (request.method === Method.NOTIFY) {
			// RFC6665 3.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				server_transaction.on('@statechanged', () => {
					if (server_transaction.state === Transactions.Status.COMPLETED) {
						this.#remoteTarget =
							request.parseHeader<NameAddrHeader>('contact')!.uri;
					}
				});
			}
		}

		return true;
	}
}

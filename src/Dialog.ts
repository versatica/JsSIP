import { Method } from './constants.js';
import { DialogRequestSender } from './Dialog/RequestSender.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { Logger } from './Logger.js';
import { NameAddrHeader } from './NameAddrHeader.js';
import {
	type IncomingMessage,
	type IncomingRequest,
	IncomingResponse,
	OutgoingRequest,
} from './SIPMessage.js';
import { Status as TransactionStatus } from './Transactions.js';
import type { UACore } from './UACore.js';
import { URI } from './URI.js';
import { cloneArray } from './utils.js';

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
	 * @param callId - Value of the Call-ID header field of the request that
	 *   created the dialog.
	 * @param localTag - The local tag, so the one of the From header field
	 *   for a UAC and the one of the To header field for a UAS.
	 * @param remoteTag - The remote tag, so the one of the To header field
	 *   for a UAC and the one of the From header field for a UAS.
	 */
	constructor(
		readonly callId: string,
		readonly localTag: string,
		readonly remoteTag: string
	) {}

	/**
	 * The three of them concatenated, which is the key the UA indexes dialogs
	 * by.
	 */
	toString(): string {
		return `${this.callId}${this.localTag}${this.remoteTag}`;
	}
}

/**
 * Options accepted by `sendRequest()` and `createRequestSender()`.
 */
export type DialogRequestOptions = {
	extraHeaders?: string[];
	body?: string;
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
		ua: UACore,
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
		const callId = message.callId;
		const localTag = type === 'UAS' ? message.toTag : message.fromTag;
		const remoteTag = type === 'UAS' ? message.fromTag : message.toTag;

		if (!callId || !localTag || !remoteTag) {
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
			new DialogId(callId, localTag, remoteTag)
		);
	}

	readonly #ua: UACore;
	#uacPendingReply = false;
	#uasPendingReply = false;
	// CSeq carried by the ACK of the INVITE of each direction.
	#incomingAckSeqnum?: number;
	#outgoingAckSeqnum?: number;
	// `#localSeqnum` is lazily set by `#createRequest()` on dialogs created by
	// an incoming request.
	#localSeqnum?: number;
	#remoteSeqnum?: number;
	readonly #id: DialogId;
	#state: Status;
	readonly #localUri: URI;
	readonly #remoteUri: URI;
	#remoteTarget: URI;
	#routeSet: string[];

	/**
	 * Private so that a dialog can only be built through `Create()`, which
	 * is the one that rejects a message that cannot establish one. That is what
	 * lets every field above be definitely assigned.
	 */
	private constructor(
		ua: UACore,
		message: IncomingMessage,
		type: DialogType,
		state: Status,
		id: DialogId
	) {
		super();

		this.#ua = ua;
		this.#id = id;

		if (message instanceof IncomingResponse) {
			state = message.statusCode < 200 ? Status.EARLY : Status.CONFIRMED;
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
	get ua(): UACore {
		return this.#ua;
	}

	get localSeqnum(): number | undefined {
		return this.#localSeqnum;
	}

	set localSeqnum(num: number | undefined) {
		this.#localSeqnum = num;
	}

	get uacPendingReply(): boolean {
		return this.#uacPendingReply;
	}

	set uacPendingReply(pending: boolean) {
		this.#uacPendingReply = pending;
	}

	get uasPendingReply(): boolean {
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
		const extraHeaders = cloneArray(options.extraHeaders);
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

			// In case of re-INVITE store outgoing ackSeqnum for its CANCEL or ACK.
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
		extraHeaders = cloneArray(extraHeaders);

		if (!this.#localSeqnum) {
			this.#localSeqnum = Math.floor(Math.random() * 10000);
		}

		// CANCEL and ACK must use the same sequence number as the INVITE.
		const cseq =
			method === Method.CANCEL || method === Method.ACK
				? this.#outgoingAckSeqnum
				: (this.#localSeqnum += 1);

		// In case of re-INVITE store ackSeqnum for future CANCEL or ACK.
		if (method === Method.INVITE) {
			this.#outgoingAckSeqnum = cseq;
		}

		const request = new OutgoingRequest(
			method,
			this.#remoteTarget,
			this.#ua,
			{
				cseq,
				callId: this.#id.callId,
				fromUri: this.#localUri,
				fromTag: this.#id.localTag,
				toUri: this.#remoteUri,
				toTag: this.#id.remoteTag,
				routeSet: this.#routeSet,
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
		const serverTransaction = request.serverTransaction!;

		// RFC3261 14.2 Modifying an Existing Session -UAS BEHAVIOR-.
		if (
			request.method === Method.INVITE ||
			(request.method === Method.UPDATE && request.body)
		) {
			if (this.#uacPendingReply === true) {
				request.reply(491);
			} else if (this.#uasPendingReply === true) {
				const retryAfter = ((Math.random() * 10) | 0) + 1;

				request.reply(500, undefined, [`Retry-After:${retryAfter}`]);

				return false;
			} else {
				this.#uasPendingReply = true;

				const stateChanged = (): void => {
					if (
						serverTransaction.state === TransactionStatus.ACCEPTED ||
						serverTransaction.state === TransactionStatus.COMPLETED ||
						serverTransaction.state === TransactionStatus.TERMINATED
					) {
						serverTransaction.removeListener('@statechanged', stateChanged);
						this.#uasPendingReply = false;
					}
				};

				serverTransaction.on('@statechanged', stateChanged);
			}

			// RFC3261 12.2.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				serverTransaction.on('@statechanged', () => {
					if (serverTransaction.state === TransactionStatus.ACCEPTED) {
						this.#remoteTarget =
							request.parseHeader<NameAddrHeader>('contact')!.uri;
					}
				});
			}
		} else if (request.method === Method.NOTIFY) {
			// RFC6665 3.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				serverTransaction.on('@statechanged', () => {
					if (serverTransaction.state === TransactionStatus.COMPLETED) {
						this.#remoteTarget =
							request.parseHeader<NameAddrHeader>('contact')!.uri;
					}
				});
			}
		}

		return true;
	}
}

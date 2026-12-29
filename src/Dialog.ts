import { Method } from './constants.js';
import { DialogRequestSender } from './Dialog/RequestSender.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { Logger } from './Logger.js';
import {
	type IncomingMessage,
	type IncomingRequest,
	IncomingResponse,
	OutgoingRequest,
} from './SIPMessage.js';
import type { UACore } from './UACore.js';
import { URI } from './URI.js';
import { cloneArray } from './utils.js';

const logger = new Logger('Dialog');

/**
 * Dialog states.
 */
export type Status = 'early' | 'confirmed' | 'terminated';

/**
 * Why a dialog could not be created. Reported by the `DialogError` carrying
 * it, both as its `reason` and as its `message`.
 */
export enum DialogErrorReason {
	MISSING_CONTACT = 'missing Contact header field',
	MISSING_CALL_ID = 'missing Call-ID',
	MISSING_LOCAL_TAG = 'missing local tag',
	MISSING_REMOTE_TAG = 'missing remote tag',
}

/**
 * Thrown by `Dialog.Create()` when the message cannot establish a dialog.
 */
export class DialogError extends Error {
	override name = 'DialogError';
	readonly reason: DialogErrorReason;

	constructor(reason: DialogErrorReason) {
		super(reason);

		this.reason = reason;
	}
}

/**
 * The error a dialog that cannot be created is turned down with, logged as
 * it is built so that the log and the error say the same thing.
 */
function dialogError(reason: DialogErrorReason, type: DialogType): DialogError {
	logger.warn('Create() | cannot create %s dialog [reason:%s]', type, reason);

	return new DialogError(reason);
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
 * [RFC 3261 section 12.1](https://datatracker.ietf.org/doc/html/rfc3261#section-12.1)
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
	 * The three of them concatenated. The UA indexes dialogs by it.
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
		state: Status = 'confirmed'
	): Dialog {
		if (!message.hasHeader('contact')) {
			throw dialogError(DialogErrorReason.MISSING_CONTACT, type);
		}

		// RFC 3261 12.1.1 and 12.1.2.
		const callId = message.callId;
		const localTag = type === 'UAS' ? message.toTag : message.fromTag;
		const remoteTag = type === 'UAS' ? message.fromTag : message.toTag;

		if (!callId) {
			throw dialogError(DialogErrorReason.MISSING_CALL_ID, type);
		}

		if (!localTag) {
			throw dialogError(DialogErrorReason.MISSING_LOCAL_TAG, type);
		}

		if (!remoteTag) {
			throw dialogError(DialogErrorReason.MISSING_REMOTE_TAG, type);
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
	 * Private so that a dialog can only be built through `Create()`. That one
	 * rejects a message that cannot establish a dialog, and so every field
	 * above is definitely assigned.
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
			state = message.statusCode < 200 ? 'early' : 'confirmed';
		}

		// NOTE: The non-null assertions below throw if a mandatory header field
		// is missing or unparseable.
		const contact = message.parseHeader('contact')!;

		// RFC 3261 12.1.1.
		if (type === 'UAS') {
			this.#state = state;
			this.#remoteSeqnum = message.cseq;
			this.#localUri = message.parseHeader('to')!.uri;
			this.#remoteUri = message.parseHeader('from')!.uri;
			this.#remoteTarget = contact.uri;
			this.#routeSet = message.getHeaders('record-route');
			this.#incomingAckSeqnum = message.cseq;
			this.#outgoingAckSeqnum = undefined;
		}
		// RFC 3261 12.1.2.
		else {
			this.#state = state;
			this.#localSeqnum = message.cseq;
			this.#localUri = message.parseHeader('from')!.uri;
			this.#remoteUri = message.parseHeader('to')!.uri;
			this.#remoteTarget = contact.uri;
			this.#routeSet = message.getHeaders('record-route').reverse();
			this.#incomingAckSeqnum = undefined;
			this.#outgoingAckSeqnum = this.#localSeqnum;
		}

		logger.debug(
			`new ${type} dialog created with status ${this.#state === 'early' ? 'EARLY' : 'CONFIRMED'}`
		);
	}

	get id(): DialogId {
		return this.#id;
	}

	set localSeqnum(num: number | undefined) {
		this.#localSeqnum = num;
	}

	get uacPendingReply(): boolean {
		return this.#uacPendingReply;
	}

	get uasPendingReply(): boolean {
		return this.#uasPendingReply;
	}

	isTerminated(): boolean {
		return this.#state === 'terminated';
	}

	update(message: IncomingMessage, type: DialogType): void {
		this.#state = 'confirmed';

		logger.debug(`dialog ${this.#id.toString()}  changed to CONFIRMED state`);

		if (type === 'UAC') {
			// RFC 3261 13.2.2.4.
			this.#routeSet = message.getHeaders('record-route').reverse();
			// RFC 3261 12.2.1.2.
			this.#refreshRemoteTarget(message);
		}
	}

	terminate(): void {
		logger.debug(`dialog ${this.#id.toString()} deleted`);

		this.#state = 'terminated';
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
		const requestSender = new DialogRequestSender(this.#ua, request);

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

		// RFC 3261 section 12.2.1.2: a 2xx to a request that refreshes the
		// target replaces it.
		//
		// NOTE: Listened for here, so that the ACK of a re-INVITE goes to the
		// new target already.
		if (method === Method.INVITE || method === Method.UPDATE) {
			requestSender.on('@successresponse', response => {
				this.#refreshRemoteTarget(response);
			});
		}

		// RFC 3261 section 14.2: we may not offer again until this one is
		// answered. The other half of the rule, for what the peer offers, is
		// in `receiveRequest()`.
		//
		// NOTE: The `'state' in` check only rules out `AckClientTransaction`,
		// the one transaction with no state, and the method check rules it
		// out already.
		requestSender.on('@sent', transaction => {
			if (
				(method !== Method.INVITE &&
					!(method === Method.UPDATE && body !== undefined)) ||
				!('state' in transaction) ||
				transaction.state === 'terminated'
			) {
				return;
			}

			this.#uacPendingReply = true;

			const stateChanged = (): void => {
				if (
					transaction.state === 'accepted' ||
					transaction.state === 'completed' ||
					transaction.state === 'terminated'
				) {
					transaction.removeListener('@statechanged', stateChanged);
					this.#uacPendingReply = false;
				}
			};

			transaction.on('@statechanged', stateChanged);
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
	 * Take over an out of dialog INVITE that points at this dialog in its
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

		// NOTE: An in-dialog request always reaches the dialog through its
		// server transaction. The `UA` creates it before routing the request.
		const serverTransaction = request.serverTransaction!;

		// RFC 3261 section 14.2: an offer that arrives while one of ours or
		// one of theirs is pending is turned down.
		if (
			request.method === Method.INVITE ||
			(request.method === Method.UPDATE && request.body)
		) {
			if (this.#uacPendingReply === true) {
				request.reply(491);

				return false;
			} else if (this.#uasPendingReply === true) {
				const retryAfter = ((Math.random() * 10) | 0) + 1;

				request.reply(500, undefined, [`Retry-After:${retryAfter}`]);

				return false;
			} else {
				this.#uasPendingReply = true;

				const stateChanged = (): void => {
					if (
						serverTransaction.state === 'accepted' ||
						serverTransaction.state === 'completed' ||
						serverTransaction.state === 'terminated'
					) {
						serverTransaction.removeListener('@statechanged', stateChanged);
						this.#uasPendingReply = false;
					}
				};

				serverTransaction.on('@statechanged', stateChanged);
			}
		}

		// RFC 3261 section 12.2.2, RFC 3311 section 5.2 and RFC 6665 section
		// 3.2: the remote target of the dialog is replaced if the request is
		// accepted.
		if (
			request.method === Method.INVITE ||
			request.method === Method.UPDATE ||
			request.method === Method.NOTIFY
		) {
			serverTransaction.on('@statechanged', () => {
				const { state, finalStatusCode = 0 } = serverTransaction;

				// Only the transaction of an INVITE has a state of its own for
				// a 2xx.
				if (
					state === 'accepted' ||
					(state === 'completed' &&
						finalStatusCode >= 200 &&
						finalStatusCode < 300)
				) {
					this.#refreshRemoteTarget(request);
				}
			});
		}

		return true;
	}

	/**
	 * Take the Contact of the given message as the remote target. The target
	 * stays as it is if the message carries none.
	 */
	#refreshRemoteTarget(message: IncomingMessage): void {
		const contact = message.parseHeader('contact');

		if (contact) {
			this.#remoteTarget = contact.uri;
		}
	}
}

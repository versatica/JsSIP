import { Method } from './Constants';
import {
	DialogRequestSender,
	type DialogRequestSenderEventHandlers,
} from './Dialog/RequestSender';
import { Logger } from './Logger';
import { NameAddrHeader } from './NameAddrHeader';
import type { Notifier } from './Notifier';
import type { RTCSession } from './RTCSession';
import {
	type IncomingMessage,
	type IncomingRequest,
	IncomingResponse,
	OutgoingRequest,
} from './SIPMessage';
import type { Subscriber } from './Subscriber';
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
 * The dialog usage that owns the dialog and gets its in-dialog requests.
 *
 * @remarks
 * - The three of them expose `ua` publicly only so that the dialog can read
 *   it back out of its owner, which the event based rework removes the need
 *   for. See TODO.md.
 */
export type DialogOwner = RTCSession | Subscriber | Notifier;

/**
 * Options accepted by `sendRequest()`.
 */
export type DialogSendRequestOptions = {
	extraHeaders?: string[] | null;
	eventHandlers?: Partial<DialogRequestSenderEventHandlers> | null;
	body?: string | null;
};

// RFC 3261 12.1.
export class Dialog {
	/**
	 * Create a dialog out of the given message.
	 *
	 * -throws {DialogError} if the message cannot establish a dialog.
	 */
	static Create(
		owner: DialogOwner,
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
			owner,
			message,
			type,
			state,
			new DialogId(call_id, local_tag, remote_tag)
		);
	}

	#owner: DialogOwner;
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
		owner: DialogOwner,
		message: IncomingMessage,
		type: DialogType,
		state: Status,
		id: DialogId
	) {
		this.#owner = owner;
		this.#ua = owner.ua;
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

	get owner(): DialogOwner {
		return this.#owner;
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

		this.#ua.destroyDialog(this);
		this.#state = Status.TERMINATED;
	}

	sendRequest(
		method: string,
		options: DialogSendRequestOptions = {}
	): OutgoingRequest {
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const eventHandlers = Utils.cloneObject(options.eventHandlers);
		const body = options.body || undefined;
		const request = this.#createRequest(method, extraHeaders, body);

		// Some usages may need to know about authentication.
		const onAuthenticated = eventHandlers.onAuthenticated || (() => {});

		// Increase the local CSeq on authentication.
		eventHandlers.onAuthenticated = authenticated_request => {
			// NOTE: `#createRequest()` above made sure there is a local sequence
			// number.
			this.#localSeqnum = (this.#localSeqnum ?? 0) + 1;

			// In case of re-INVITE store outgoing ack_seqnum for its CANCEL or ACK.
			if (request.method === Method.INVITE) {
				this.#outgoingAckSeqnum = this.#localSeqnum;
			}

			onAuthenticated(authenticated_request);
		};

		const requestSender = new DialogRequestSender(this, request, eventHandlers);

		requestSender.send();

		// Return the instance of OutgoingRequest.
		return request;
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

		this.#owner.receiveRequest(request);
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
						server_transaction.removeListener('stateChanged', stateChanged);
						this.#uasPendingReply = false;
					}
				};

				server_transaction.on('stateChanged', stateChanged);
			}

			// RFC3261 12.2.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				server_transaction.on('stateChanged', () => {
					if (server_transaction.state === Transactions.Status.ACCEPTED) {
						this.#remoteTarget =
							request.parseHeader<NameAddrHeader>('contact')!.uri;
					}
				});
			}
		} else if (request.method === Method.NOTIFY) {
			// RFC6665 3.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				server_transaction.on('stateChanged', () => {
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

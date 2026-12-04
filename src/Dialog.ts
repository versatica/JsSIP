import type { Notifier } from './Notifier';
import type { RTCSession } from './RTCSession';
import type { Subscriber } from './Subscriber';
import type { UA } from './UA';
import * as JsSIP_C from './Constants';
import { DialogRequestSender } from './Dialog/RequestSender';
import type { DialogRequestSenderEventHandlers } from './Dialog/RequestSender';
import { Logger } from './Logger';
import * as SIPMessage from './SIPMessage';
import type { IncomingMessage, IncomingRequest } from './SIPMessage';
import * as Transactions from './Transactions';
import * as Utils from './Utils';
import { NameAddrHeader } from './NameAddrHeader';
import { URI } from './URI';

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
 * Which side of the dialog the local peer is on. RFC 3261 12.1.1 and 12.1.2.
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
export type DialogId = {
	/**
	 * Value of the Call-ID header field of the request that created the
	 * dialog.
	 */
	call_id: string;
	/**
	 * The local tag, so the one of the From header field for a UAC and the
	 * one of the To header field for a UAS.
	 */
	local_tag: string;
	/**
	 * The remote tag, so the one of the To header field for a UAC and the one
	 * of the From header field for a UAS.
	 */
	remote_tag: string;
	/**
	 * The three of them concatenated.
	 */
	toString(): string;
};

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

		const id: DialogId = {
			call_id,
			local_tag,
			remote_tag,
			toString() {
				return this.call_id + this.local_tag + this.remote_tag;
			},
		};

		return new Dialog(owner, message, type, state, id);
	}

	#owner: DialogOwner;
	#ua: UA;

	#uac_pending_reply = false;
	#uas_pending_reply = false;

	#incoming_ack_seqnum: number | null = null;
	#outgoing_ack_seqnum: number | null = null;

	/**
	 * Only set while there is a sequence number to remember.
	 * `#local_seqnum` is lazily initialized by `#createRequest()` on dialogs
	 * created by an incoming request.
	 */
	#local_seqnum?: number;
	#remote_seqnum?: number;

	#id: DialogId;
	#state: Status;
	#local_uri: URI;
	#remote_uri: URI;
	#remote_target: URI;
	#route_set: string[];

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

		if (message instanceof SIPMessage.IncomingResponse) {
			state = message.status_code < 200 ? Status.EARLY : Status.CONFIRMED;
		}

		// NOTE: The non-null assertions below throw if a mandatory header field
		// is missing or unparseable.
		const contact = message.parseHeader<NameAddrHeader>('contact')!;

		// RFC 3261 12.1.1.
		if (type === 'UAS') {
			this.#state = state;
			this.#remote_seqnum = message.cseq;
			this.#local_uri = message.parseHeader<NameAddrHeader>('to')!.uri;
			this.#remote_uri = message.parseHeader<NameAddrHeader>('from')!.uri;
			this.#remote_target = contact.uri;
			this.#route_set = message.getHeaders('record-route');
			this.#incoming_ack_seqnum = message.cseq ?? null;
			this.#outgoing_ack_seqnum = null;
		}
		// RFC 3261 12.1.2.
		else {
			this.#state = state;
			this.#local_seqnum = message.cseq;
			this.#local_uri = message.parseHeader<NameAddrHeader>('from')!.uri;
			this.#remote_uri = message.parseHeader<NameAddrHeader>('to')!.uri;
			this.#remote_target = contact.uri;
			this.#route_set = message.getHeaders('record-route').reverse();
			this.#incoming_ack_seqnum = null;
			this.#outgoing_ack_seqnum = this.#local_seqnum ?? null;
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
		return this.#local_seqnum;
	}

	set local_seqnum(num: number | undefined) {
		this.#local_seqnum = num;
	}

	get owner(): DialogOwner {
		return this.#owner;
	}

	get uac_pending_reply(): boolean {
		return this.#uac_pending_reply;
	}

	set uac_pending_reply(pending: boolean) {
		this.#uac_pending_reply = pending;
	}

	get uas_pending_reply(): boolean {
		return this.#uas_pending_reply;
	}

	isTerminated(): boolean {
		return this.#state === Status.TERMINATED;
	}

	update(message: IncomingMessage, type: DialogType): void {
		this.#state = Status.CONFIRMED;

		logger.debug(`dialog ${this.#id.toString()}  changed to CONFIRMED state`);

		if (type === 'UAC') {
			// RFC 3261 13.2.2.4.
			this.#route_set = message.getHeaders('record-route').reverse();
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
	): SIPMessage.OutgoingRequest {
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
			this.#local_seqnum = (this.#local_seqnum ?? 0) + 1;

			// In case of re-INVITE store outgoing ack_seqnum for its CANCEL or ACK.
			if (request.method === JsSIP_C.INVITE) {
				this.#outgoing_ack_seqnum = this.#local_seqnum;
			}

			onAuthenticated(authenticated_request);
		};

		const request_sender = new DialogRequestSender(
			this,
			request,
			eventHandlers
		);

		request_sender.send();

		// Return the instance of OutgoingRequest.
		return request;
	}

	receiveRequest(request: IncomingRequest): void {
		// Check in-dialog request.
		if (!this.#checkInDialogRequest(request)) {
			return;
		}

		// ACK received. Cleanup this.#incoming_ack_seqnum.
		if (request.method === JsSIP_C.ACK && this.#incoming_ack_seqnum !== null) {
			this.#incoming_ack_seqnum = null;
		}
		// INVITE received. Set this.#incoming_ack_seqnum.
		else if (request.method === JsSIP_C.INVITE) {
			this.#incoming_ack_seqnum = request.cseq ?? null;
		}

		this.#owner.receiveRequest(request);
	}

	// RFC 3261 12.2.1.1.
	#createRequest(
		method: string,
		extraHeaders: string[],
		body?: string
	): SIPMessage.OutgoingRequest {
		extraHeaders = Utils.cloneArray(extraHeaders);

		if (!this.#local_seqnum) {
			this.#local_seqnum = Math.floor(Math.random() * 10000);
		}

		// CANCEL and ACK must use the same sequence number as the INVITE.
		const cseq =
			method === JsSIP_C.CANCEL || method === JsSIP_C.ACK
				? this.#outgoing_ack_seqnum
				: (this.#local_seqnum += 1);

		// In case of re-INVITE store ack_seqnum for future CANCEL or ACK.
		if (method === JsSIP_C.INVITE) {
			this.#outgoing_ack_seqnum = cseq;
		}

		const request = new SIPMessage.OutgoingRequest(
			method,
			this.#remote_target,
			this.#ua,
			{
				cseq: cseq ?? undefined,
				call_id: this.#id.call_id,
				from_uri: this.#local_uri,
				from_tag: this.#id.local_tag,
				to_uri: this.#remote_uri,
				to_tag: this.#id.remote_tag,
				route_set: this.#route_set,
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

		if (!this.#remote_seqnum) {
			this.#remote_seqnum = cseq;
		} else if (cseq < this.#remote_seqnum) {
			if (request.method === JsSIP_C.ACK) {
				// We are not expecting any ACK with lower seqnum than the current one.
				// Or this is not the ACK we are waiting for.
				if (
					this.#incoming_ack_seqnum === null ||
					cseq !== this.#incoming_ack_seqnum
				) {
					return false;
				}
			} else {
				request.reply(500);

				return false;
			}
		} else if (cseq > this.#remote_seqnum) {
			this.#remote_seqnum = cseq;
		}

		// NOTE: An in-dialog request always reaches the dialog through its server
		// transaction, which the `UA` creates before routing it.
		const server_transaction = request.server_transaction!;

		// RFC3261 14.2 Modifying an Existing Session -UAS BEHAVIOR-.
		if (
			request.method === JsSIP_C.INVITE ||
			(request.method === JsSIP_C.UPDATE && request.body)
		) {
			if (this.#uac_pending_reply === true) {
				request.reply(491);
			} else if (this.#uas_pending_reply === true) {
				const retryAfter = ((Math.random() * 10) | 0) + 1;

				request.reply(500, null, [`Retry-After:${retryAfter}`]);

				return false;
			} else {
				this.#uas_pending_reply = true;

				const stateChanged = (): void => {
					if (
						server_transaction.state === Transactions.Status.ACCEPTED ||
						server_transaction.state === Transactions.Status.COMPLETED ||
						server_transaction.state === Transactions.Status.TERMINATED
					) {
						server_transaction.removeListener('stateChanged', stateChanged);
						this.#uas_pending_reply = false;
					}
				};

				server_transaction.on('stateChanged', stateChanged);
			}

			// RFC3261 12.2.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				server_transaction.on('stateChanged', () => {
					if (server_transaction.state === Transactions.Status.ACCEPTED) {
						this.#remote_target =
							request.parseHeader<NameAddrHeader>('contact')!.uri;
					}
				});
			}
		} else if (request.method === JsSIP_C.NOTIFY) {
			// RFC6665 3.2 Replace the dialog`s remote target URI if the request is accepted.
			if (request.hasHeader('contact')) {
				server_transaction.on('stateChanged', () => {
					if (server_transaction.state === Transactions.Status.COMPLETED) {
						this.#remote_target =
							request.parseHeader<NameAddrHeader>('contact')!.uri;
					}
				});
			}
		}

		return true;
	}
}

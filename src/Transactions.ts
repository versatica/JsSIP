import { Method } from './Constants';
import { EnhancedEventEmitter } from './enhancedEvents';
import { Logger } from './Logger';
import {
	type IncomingRequest,
	type IncomingResponse,
	OutgoingRequest,
} from './SIPMessage';
import * as Timers from './Timers';
import type { Transport } from './Transport';
import type { UAContext } from './UACore';

const loggernict = new Logger('NonInviteClientTransaction');
const loggerict = new Logger('InviteClientTransaction');
const loggeract = new Logger('AckClientTransaction');
const loggernist = new Logger('NonInviteServerTransaction');
const loggerist = new Logger('InviteServerTransaction');

/**
 * Transaction states.
 */
export enum Status {
	TRYING = 1,
	PROCEEDING = 2,
	CALLING = 3,
	ACCEPTED = 4,
	COMPLETED = 5,
	TERMINATED = 6,
	CONFIRMED = 7,
}

/**
 * Transaction types, each also being the key of the corresponding registry in
 * the UA.
 */
export enum Type {
	NON_INVITE_CLIENT = 'nict',
	NON_INVITE_SERVER = 'nist',
	INVITE_CLIENT = 'ict',
	INVITE_SERVER = 'ist',
}

/**
 * What a client transaction reports to whoever sent the request.
 */
export type ClientTransactionEvents = {
	// Private events.
	'@statechanged': [];
	'@closed': [];
	'@requesttimeout': [];
	'@transporterror': [];
	'@receiveresponse': [response: IncomingResponse];
};

/**
 * What a server transaction reports to whoever is answering the request.
 */
export type ServerTransactionEvents = {
	// Private events.
	'@statechanged': [];
	'@closed': [];
};

/**
 * What the UA transaction tables need of a transaction, which is the one
 * thing every transaction class has in common.
 */
export interface RegistrableTransaction {
	readonly type: Type;
	readonly id: string;

	on(eventName: '@closed', listener: () => void): unknown;
}

/**
 * Any transaction held in the UA transaction tables.
 */
export type Transaction =
	| NonInviteClientTransaction
	| InviteClientTransaction
	| NonInviteServerTransaction
	| InviteServerTransaction;

/**
 * The transaction an outgoing request is sent over. Note that
 * `AckClientTransaction` is not a real transaction and so, unlike the other
 * two, has no `state`.
 */
export type ClientTransaction =
	NonInviteClientTransaction | InviteClientTransaction | AckClientTransaction;

/**
 * The UA transaction tables, indexed by transaction id (the Via branch).
 */
export interface TransactionRegistry {
	nict: Map<string, NonInviteClientTransaction>;
	nist: Map<string, NonInviteServerTransaction>;
	ict: Map<string, InviteClientTransaction>;
	ist: Map<string, InviteServerTransaction>;
}

export class NonInviteClientTransaction extends EnhancedEventEmitter<ClientTransactionEvents> {
	type: Type;
	id: string;
	transport: Transport;
	request: OutgoingRequest;
	/**
	 * Not set by the constructor. `state` is set by `stateChanged()` and
	 * the timer handles when their timers are armed.
	 */
	state?: Status;
	F?: ReturnType<typeof setTimeout>;
	K?: ReturnType<typeof setTimeout>;

	constructor(
		context: UAContext,
		transport: Transport,
		request: OutgoingRequest
	) {
		super();

		this.type = Type.NON_INVITE_CLIENT;
		this.id = `z9hG4bK${Math.floor(Math.random() * 10000000)}`;
		this.transport = transport;
		this.request = request;

		let via = `SIP/2.0/${transport.via_transport}`;

		via += ` ${context.viaHost};branch=${this.id}`;

		this.request.setHeader('via', via);
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === Status.TERMINATED) {
			this.emit('@closed');
		}
	}

	send(): void {
		this.stateChanged(Status.TRYING);
		this.F = setTimeout(() => {
			this.timer_F();
		}, Timers.TIMER_F);

		if (!this.transport.send(this.request)) {
			this.onTransportError();
		}
	}

	onTransportError(): void {
		loggernict.debug(
			`transport error occurred, deleting transaction ${this.id}`
		);
		clearTimeout(this.F);
		clearTimeout(this.K);
		this.stateChanged(Status.TERMINATED);
		this.emit('@transporterror');
	}

	timer_F(): void {
		loggernict.debug(`Timer F expired for transaction ${this.id}`);
		this.stateChanged(Status.TERMINATED);
		this.emit('@requesttimeout');
	}

	timer_K(): void {
		this.stateChanged(Status.TERMINATED);
	}

	receiveResponse(response: IncomingResponse): void {
		const status_code = response.status_code;

		if (status_code < 200) {
			switch (this.state) {
				case Status.TRYING:
				case Status.PROCEEDING: {
					this.stateChanged(Status.PROCEEDING);
					this.emit('@receiveresponse', response);

					break;
				}
			}
		} else {
			switch (this.state) {
				case Status.TRYING:
				case Status.PROCEEDING: {
					this.stateChanged(Status.COMPLETED);
					clearTimeout(this.F);

					if (status_code === 408) {
						this.emit('@requesttimeout');
					} else {
						this.emit('@receiveresponse', response);
					}

					this.K = setTimeout(() => {
						this.timer_K();
					}, Timers.TIMER_K);

					break;
				}

				case Status.COMPLETED: {
					break;
				}
			}
		}
	}
}

export class InviteClientTransaction extends EnhancedEventEmitter<ClientTransactionEvents> {
	type: Type;
	id: string;
	context: UAContext;
	transport: Transport;
	request: OutgoingRequest;
	/**
	 * Not set by the constructor. `state` is set by `stateChanged()` and
	 * the timer handles when their timers are armed.
	 */
	state?: Status;
	B?: ReturnType<typeof setTimeout>;
	D?: ReturnType<typeof setTimeout>;
	M?: ReturnType<typeof setTimeout>;

	constructor(
		context: UAContext,
		transport: Transport,
		request: OutgoingRequest
	) {
		super();

		this.type = Type.INVITE_CLIENT;
		this.id = `z9hG4bK${Math.floor(Math.random() * 10000000)}`;
		this.context = context;
		this.transport = transport;
		this.request = request;
		request.transaction = this;

		let via = `SIP/2.0/${transport.via_transport}`;

		via += ` ${context.viaHost};branch=${this.id}`;

		this.request.setHeader('via', via);
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === Status.TERMINATED) {
			this.emit('@closed');
		}
	}

	send(): void {
		this.stateChanged(Status.CALLING);
		this.B = setTimeout(() => {
			this.timer_B();
		}, Timers.TIMER_B);

		if (!this.transport.send(this.request)) {
			this.onTransportError();
		}
	}

	onTransportError(): void {
		clearTimeout(this.B);
		clearTimeout(this.D);
		clearTimeout(this.M);

		if (this.state !== Status.ACCEPTED) {
			loggerict.debug(
				`transport error occurred, deleting transaction ${this.id}`
			);
			this.emit('@transporterror');
		}

		this.stateChanged(Status.TERMINATED);
	}

	// RFC 6026 7.2.
	timer_M(): void {
		loggerict.debug(`Timer M expired for transaction ${this.id}`);

		if (this.state === Status.ACCEPTED) {
			clearTimeout(this.B);
			this.stateChanged(Status.TERMINATED);
		}
	}

	// RFC 3261 17.1.1.
	timer_B(): void {
		loggerict.debug(`Timer B expired for transaction ${this.id}`);

		if (this.state === Status.CALLING) {
			this.stateChanged(Status.TERMINATED);
			this.emit('@requesttimeout');
		}
	}

	timer_D(): void {
		loggerict.debug(`Timer D expired for transaction ${this.id}`);
		clearTimeout(this.B);
		this.stateChanged(Status.TERMINATED);
	}

	sendACK(response: IncomingResponse): void {
		// NOTE: The header getters are typed as possibly `undefined`, but their
		// value is forwarded unconditionally.
		const ack = new OutgoingRequest(
			Method.ACK,
			this.request.ruri,
			this.context,
			{
				route_set: this.request.getHeaders('route'),
				call_id: this.request.getHeader('call-id') as string,
				cseq: this.request.cseq,
			}
		);

		ack.setHeader('from', this.request.getHeader('from')!);
		ack.setHeader('via', this.request.getHeader('via')!);
		ack.setHeader('to', response.getHeader('to')!);

		this.D = setTimeout(() => {
			this.timer_D();
		}, Timers.TIMER_D);

		this.transport.send(ack);
	}

	cancel(reason?: string): void {
		// Send only if a provisional response (>100) has been received.
		if (this.state !== Status.PROCEEDING) {
			return;
		}

		const cancel = new OutgoingRequest(
			Method.CANCEL,
			this.request.ruri,
			this.context,
			{
				route_set: this.request.getHeaders('route'),
				call_id: this.request.getHeader('call-id') as string,
				cseq: this.request.cseq,
			}
		);

		cancel.setHeader('from', this.request.getHeader('from')!);
		cancel.setHeader('via', this.request.getHeader('via')!);
		cancel.setHeader('to', this.request.getHeader('to')!);

		if (reason) {
			cancel.setHeader('reason', reason);
		}

		this.transport.send(cancel);
	}

	receiveResponse(response: IncomingResponse): void {
		const status_code = response.status_code;

		if (status_code >= 100 && status_code <= 199) {
			switch (this.state) {
				case Status.CALLING: {
					this.stateChanged(Status.PROCEEDING);
					this.emit('@receiveresponse', response);

					break;
				}

				case Status.PROCEEDING: {
					this.emit('@receiveresponse', response);

					break;
				}
			}
		} else if (status_code >= 200 && status_code <= 299) {
			switch (this.state) {
				case Status.CALLING:
				case Status.PROCEEDING: {
					this.stateChanged(Status.ACCEPTED);
					this.M = setTimeout(() => {
						this.timer_M();
					}, Timers.TIMER_M);
					this.emit('@receiveresponse', response);

					break;
				}

				case Status.ACCEPTED: {
					this.emit('@receiveresponse', response);

					break;
				}
			}
		} else if (status_code >= 300 && status_code <= 699) {
			switch (this.state) {
				case Status.CALLING:
				case Status.PROCEEDING: {
					this.stateChanged(Status.COMPLETED);
					this.sendACK(response);
					this.emit('@receiveresponse', response);

					break;
				}

				case Status.COMPLETED: {
					this.sendACK(response);

					break;
				}
			}
		}
	}
}

export class AckClientTransaction extends EnhancedEventEmitter<ClientTransactionEvents> {
	id: string;
	transport: Transport;
	request: OutgoingRequest;

	constructor(
		context: UAContext,
		transport: Transport,
		request: OutgoingRequest
	) {
		super();

		this.id = `z9hG4bK${Math.floor(Math.random() * 10000000)}`;
		this.transport = transport;
		this.request = request;

		let via = `SIP/2.0/${transport.via_transport}`;

		via += ` ${context.viaHost};branch=${this.id}`;

		this.request.setHeader('via', via);
	}

	send(): void {
		if (!this.transport.send(this.request)) {
			this.onTransportError();
		}
	}

	onTransportError(): void {
		loggeract.debug(`transport error occurred for transaction ${this.id}`);
		this.emit('@transporterror');
	}
}

export class NonInviteServerTransaction extends EnhancedEventEmitter<ServerTransactionEvents> {
	type: Type;
	id: string;
	transport: Transport;
	request: IncomingRequest;
	last_response: string;
	state: Status;
	/**
	 * Not set by the constructor. `transportError` is set by
	 * `onTransportError()` and `J` when its timer is armed.
	 */
	transportError?: boolean;
	J?: ReturnType<typeof setTimeout>;

	constructor(transport: Transport, request: IncomingRequest) {
		super();

		this.type = Type.NON_INVITE_SERVER;
		this.id = request.via_branch!;
		this.transport = transport;
		this.request = request;
		this.last_response = '';
		request.server_transaction = this;

		this.state = Status.TRYING;
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === Status.TERMINATED) {
			this.emit('@closed');
		}
	}

	timer_J(): void {
		loggernist.debug(`Timer J expired for transaction ${this.id}`);
		this.stateChanged(Status.TERMINATED);
	}

	onTransportError(): void {
		if (!this.transportError) {
			this.transportError = true;

			loggernist.debug(
				`transport error occurred, deleting transaction ${this.id}`
			);

			clearTimeout(this.J);
			this.stateChanged(Status.TERMINATED);
		}
	}

	receiveResponse(
		status_code: number,
		response: string,
		onSuccess?: () => void,
		onFailure?: () => void
	): void {
		if (status_code === 100) {
			// RFC 4320 4.1 'A SIP element MUST NOT send any provisional response
			// with a Status-Code other than 100 to a non-INVITE request.'
			switch (this.state) {
				case Status.TRYING: {
					this.stateChanged(Status.PROCEEDING);

					if (!this.transport.send(response)) {
						this.onTransportError();
					}

					break;
				}

				case Status.PROCEEDING: {
					this.last_response = response;

					if (!this.transport.send(response)) {
						this.onTransportError();

						if (onFailure) {
							onFailure();
						}
					} else if (onSuccess) {
						onSuccess();
					}

					break;
				}
			}
		} else if (status_code >= 200 && status_code <= 699) {
			switch (this.state) {
				case Status.TRYING:
				case Status.PROCEEDING: {
					this.stateChanged(Status.COMPLETED);
					this.last_response = response;
					this.J = setTimeout(() => {
						this.timer_J();
					}, Timers.TIMER_J);

					if (!this.transport.send(response)) {
						this.onTransportError();

						if (onFailure) {
							onFailure();
						}
					} else if (onSuccess) {
						onSuccess();
					}

					break;
				}

				case Status.COMPLETED: {
					break;
				}
			}
		}
	}
}

export class InviteServerTransaction extends EnhancedEventEmitter<ServerTransactionEvents> {
	type: Type;
	id: string;
	transport: Transport;
	request: IncomingRequest;
	last_response: string;
	state: Status;
	resendProvisionalTimer: ReturnType<typeof setInterval> | undefined;
	/**
	 * Not set by the constructor. `transportError` is set by
	 * `onTransportError()` and the timer handles when their timers are armed.
	 */
	transportError?: boolean;
	H?: ReturnType<typeof setTimeout>;
	I?: ReturnType<typeof setTimeout>;
	L?: ReturnType<typeof setTimeout>;

	constructor(transport: Transport, request: IncomingRequest) {
		super();

		this.type = Type.INVITE_SERVER;
		this.id = request.via_branch!;
		this.transport = transport;
		this.request = request;
		this.last_response = '';
		request.server_transaction = this;

		this.state = Status.PROCEEDING;

		this.resendProvisionalTimer = undefined;

		request.reply(100);
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === Status.TERMINATED) {
			this.emit('@closed');
		}
	}

	timer_H(): void {
		loggerist.debug(`Timer H expired for transaction ${this.id}`);

		if (this.state === Status.COMPLETED) {
			loggerist.debug('ACK not received, dialog will be terminated');
		}

		this.stateChanged(Status.TERMINATED);
	}

	timer_I(): void {
		this.stateChanged(Status.TERMINATED);
	}

	// RFC 6026 7.1.
	timer_L(): void {
		loggerist.debug(`Timer L expired for transaction ${this.id}`);

		if (this.state === Status.ACCEPTED) {
			this.stateChanged(Status.TERMINATED);
		}
	}

	onTransportError(): void {
		if (!this.transportError) {
			this.transportError = true;

			loggerist.debug(
				`transport error occurred, deleting transaction ${this.id}`
			);

			if (this.resendProvisionalTimer) {
				clearInterval(this.resendProvisionalTimer);
				this.resendProvisionalTimer = undefined;
			}

			clearTimeout(this.L);
			clearTimeout(this.H);
			clearTimeout(this.I);

			this.stateChanged(Status.TERMINATED);
		}
	}

	resend_provisional(): void {
		if (!this.transport.send(this.last_response)) {
			this.onTransportError();
		}
	}

	// INVITE Server Transaction RFC 3261 17.2.1.
	receiveResponse(
		status_code: number,
		response: string,
		onSuccess?: () => void,
		onFailure?: () => void
	): void {
		if (status_code >= 100 && status_code <= 199) {
			switch (this.state) {
				case Status.PROCEEDING: {
					if (!this.transport.send(response)) {
						this.onTransportError();
					}

					this.last_response = response;

					break;
				}
			}
		}

		if (
			status_code > 100 &&
			status_code <= 199 &&
			this.state === Status.PROCEEDING
		) {
			// Trigger the resendProvisionalTimer only for the first non 100 provisional response.
			if (!this.resendProvisionalTimer) {
				this.resendProvisionalTimer = setInterval(() => {
					this.resend_provisional();
				}, Timers.PROVISIONAL_RESPONSE_INTERVAL_MS);
			}
		} else if (status_code >= 200 && status_code <= 299) {
			// NOTE: `noFallthroughCasesInSwitch` forbids falling from the
			// `Status.PROCEEDING` case into the `Status.ACCEPTED` one, so the
			// proceeding part is guarded by the state read before entering the
			// switch.
			const wasProceeding = this.state === Status.PROCEEDING;

			switch (this.state) {
				case Status.PROCEEDING:
				case Status.ACCEPTED: {
					if (wasProceeding) {
						this.stateChanged(Status.ACCEPTED);
						this.last_response = response;
						this.L = setTimeout(() => {
							this.timer_L();
						}, Timers.TIMER_L);

						if (this.resendProvisionalTimer) {
							clearInterval(this.resendProvisionalTimer);
							this.resendProvisionalTimer = undefined;
						}
					}

					// Note that this point will be reached for proceeding this.state also.
					if (!this.transport.send(response)) {
						this.onTransportError();

						if (onFailure) {
							onFailure();
						}
					} else if (onSuccess) {
						onSuccess();
					}

					break;
				}
			}
		} else if (status_code >= 300 && status_code <= 699) {
			switch (this.state) {
				case Status.PROCEEDING: {
					if (this.resendProvisionalTimer) {
						clearInterval(this.resendProvisionalTimer);
						this.resendProvisionalTimer = undefined;
					}

					if (!this.transport.send(response)) {
						this.onTransportError();

						if (onFailure) {
							onFailure();
						}
					} else {
						this.stateChanged(Status.COMPLETED);
						this.H = setTimeout(() => {
							this.timer_H();
						}, Timers.TIMER_H);

						if (onSuccess) {
							onSuccess();
						}
					}

					break;
				}
			}
		}
	}
}

/**
 * INVITE:
 *  _true_ if retransmission
 *  _false_ new request
 *
 * ACK:
 *  _true_  ACK to non2xx response
 *  _false_ ACK must be passed to TU (accepted state)
 *          ACK to 2xx response
 *
 * CANCEL:
 *  _true_  no matching invite transaction
 *  _false_ matching invite transaction and no final response sent
 *
 * OTHER:
 *  _true_  retransmission
 *  _false_ new request
 */
/**
 * Whether the transaction is still waiting for its answer.
 *
 * @remarks
 * - A transaction that already has its final response stays alive only to
 *   absorb retransmissions of it. An INVITE client transaction holds
 *   'accepted' for Timer M, 32 seconds
 *   ([RFC 6026, Section 7.2](https://datatracker.ietf.org/doc/html/rfc6026#section-7.2)),
 *   long after the exchange it carried is over.
 * - An INVITE server transaction reaches 'accepted' with its ACK still to
 *   come, and holds it for Timer L whether or not the ACK then arrives, so
 *   that state says nothing about whether anything is outstanding either.
 * - `UA.stop()` reads this to tell whether the requests it has just sent
 *   still stand a chance of being answered, instead of waiting out its
 *   whole close timeout.
 */
export function isPending(transaction: Transaction): boolean {
	switch (transaction.state) {
		// A client transaction has no state until it is sent.
		case undefined:
		case Status.TRYING:
		case Status.PROCEEDING:
		case Status.CALLING: {
			return true;
		}

		default: {
			return false;
		}
	}
}

export function checkTransaction(
	transactions: TransactionRegistry,
	request: IncomingRequest
): boolean | undefined {
	// NOTE: `tr` is declared per case so that each one gets the matching
	// transaction type.
	switch (request.method) {
		case Method.INVITE: {
			const tr = transactions.ist.get(request.via_branch!);

			if (tr) {
				switch (tr.state) {
					case Status.PROCEEDING: {
						tr.transport.send(tr.last_response);

						break;
					}

					// RFC 6026 7.1 Invite retransmission.
					// Received while in Status.ACCEPTED state. Absorb it.
					case Status.ACCEPTED: {
						break;
					}
				}

				return true;
			}

			break;
		}

		case Method.ACK: {
			const tr = transactions.ist.get(request.via_branch!);

			// RFC 6026 7.1.
			if (tr) {
				if (tr.state === Status.ACCEPTED) {
					return false;
				} else if (tr.state === Status.COMPLETED) {
					tr.state = Status.CONFIRMED;
					tr.I = setTimeout(() => {
						tr.timer_I();
					}, Timers.TIMER_I);

					return true;
				}
			}
			// ACK to 2XX Response.
			else {
				return false;
			}

			break;
		}

		case Method.CANCEL: {
			const tr = transactions.ist.get(request.via_branch!);

			if (tr) {
				request.reply_sl(200);

				if (tr.state === Status.PROCEEDING) {
					return false;
				} else {
					return true;
				}
			} else {
				request.reply_sl(481);

				return true;
			}
		}

		default: {
			// Non-INVITE Server Transaction RFC 3261 17.2.2.
			const tr = transactions.nist.get(request.via_branch!);

			if (tr) {
				switch (tr.state) {
					case Status.TRYING: {
						break;
					}

					case Status.PROCEEDING:
					case Status.COMPLETED: {
						tr.transport.send(tr.last_response);

						break;
					}
				}

				return true;
			}

			break;
		}
	}

	return undefined;
}

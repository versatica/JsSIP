import { Method } from './constants.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { Logger } from './Logger.js';
import {
	type IncomingRequest,
	type IncomingResponse,
	OutgoingRequest,
} from './SIPMessage.js';
import * as timers from './timers.js';
import type { Transport } from './Transport.js';
import type { UAContext } from './UACore.js';

const loggernict = new Logger('NonInviteClientTransaction');
const loggerict = new Logger('InviteClientTransaction');
const loggeract = new Logger('AckClientTransaction');
const loggernist = new Logger('NonInviteServerTransaction');
const loggerist = new Logger('InviteServerTransaction');

/**
 * Transaction states.
 */
export type Status =
	| 'trying'
	| 'proceeding'
	| 'calling'
	| 'accepted'
	| 'completed'
	| 'terminated'
	| 'confirmed';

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
 * What the UA transaction tables need of a transaction. It is the one thing
 * every transaction class has in common.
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

	constructor(context: UAContext, request: OutgoingRequest) {
		super();

		this.type = Type.NON_INVITE_CLIENT;
		this.id = `z9hG4bK${Math.floor(Math.random() * 10000000)}`;
		this.transport = context.transport;
		this.request = request;

		let via = `SIP/2.0/${this.transport.viaTransport}`;

		via += ` ${context.viaHost};branch=${this.id}`;

		this.request.setHeader('via', via);
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === 'terminated') {
			this.emit('@closed');
		}
	}

	send(): void {
		this.stateChanged('trying');
		this.F = setTimeout(() => {
			this.timer_F();
		}, timers.TIMER_F);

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
		this.stateChanged('terminated');
		this.emit('@transporterror');
	}

	timer_F(): void {
		loggernict.debug(`Timer F expired for transaction ${this.id}`);
		this.stateChanged('terminated');
		this.emit('@requesttimeout');
	}

	timer_K(): void {
		this.stateChanged('terminated');
	}

	receiveResponse(response: IncomingResponse): void {
		const statusCode = response.statusCode;

		// NOTE: A status code outside 100 to 699 is no SIP response at all,
		// so it is ignored here, as in the other transactions.
		if (statusCode >= 100 && statusCode <= 199) {
			switch (this.state) {
				case 'trying':
				case 'proceeding': {
					this.stateChanged('proceeding');
					this.emit('@receiveresponse', response);

					break;
				}
			}
		} else if (statusCode >= 200 && statusCode <= 699) {
			switch (this.state) {
				case 'trying':
				case 'proceeding': {
					this.stateChanged('completed');
					clearTimeout(this.F);

					if (statusCode === 408) {
						this.emit('@requesttimeout');
					} else {
						this.emit('@receiveresponse', response);
					}

					this.K = setTimeout(() => {
						this.timer_K();
					}, timers.TIMER_K);

					break;
				}

				case 'completed': {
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

	constructor(context: UAContext, request: OutgoingRequest) {
		super();

		this.type = Type.INVITE_CLIENT;
		this.id = `z9hG4bK${Math.floor(Math.random() * 10000000)}`;
		this.context = context;
		this.transport = context.transport;
		this.request = request;

		let via = `SIP/2.0/${this.transport.viaTransport}`;

		via += ` ${context.viaHost};branch=${this.id}`;

		this.request.setHeader('via', via);
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === 'terminated') {
			this.emit('@closed');
		}
	}

	send(): void {
		this.stateChanged('calling');
		this.B = setTimeout(() => {
			this.timer_B();
		}, timers.TIMER_B);

		if (!this.transport.send(this.request)) {
			this.onTransportError();
		}
	}

	onTransportError(): void {
		clearTimeout(this.B);
		clearTimeout(this.D);
		clearTimeout(this.M);

		if (this.state !== 'accepted') {
			loggerict.debug(
				`transport error occurred, deleting transaction ${this.id}`
			);
			this.emit('@transporterror');
		}

		this.stateChanged('terminated');
	}

	// RFC 6026 7.2.
	timer_M(): void {
		loggerict.debug(`Timer M expired for transaction ${this.id}`);

		if (this.state === 'accepted') {
			clearTimeout(this.B);
			this.stateChanged('terminated');
		}
	}

	// RFC 3261 17.1.1.
	timer_B(): void {
		loggerict.debug(`Timer B expired for transaction ${this.id}`);

		if (this.state === 'calling') {
			this.stateChanged('terminated');
			this.emit('@requesttimeout');
		}
	}

	timer_D(): void {
		loggerict.debug(`Timer D expired for transaction ${this.id}`);
		clearTimeout(this.B);
		this.stateChanged('terminated');
	}

	sendACK(response: IncomingResponse): void {
		// NOTE: The header getters are typed as possibly `undefined`, but their
		// value is forwarded unconditionally.
		const ack = new OutgoingRequest(
			Method.ACK,
			this.request.ruri,
			this.context,
			{
				routeSet: this.request.getHeaders('route'),
				callId: this.request.getHeader('call-id') as string,
				cseq: this.request.cseq,
			}
		);

		ack.setHeader('from', this.request.getHeader('from')!);
		ack.setHeader('via', this.request.getHeader('via')!);
		ack.setHeader('to', response.getHeader('to')!);

		this.D = setTimeout(() => {
			this.timer_D();
		}, timers.TIMER_D);

		this.transport.send(ack);
	}

	cancel(reason?: string): void {
		// Send only if a provisional response (>100) has been received.
		if (this.state !== 'proceeding') {
			return;
		}

		const cancel = new OutgoingRequest(
			Method.CANCEL,
			this.request.ruri,
			this.context,
			{
				routeSet: this.request.getHeaders('route'),
				callId: this.request.getHeader('call-id') as string,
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
		const statusCode = response.statusCode;

		if (statusCode >= 100 && statusCode <= 199) {
			switch (this.state) {
				case 'calling': {
					this.stateChanged('proceeding');
					this.emit('@receiveresponse', response);

					break;
				}

				case 'proceeding': {
					this.emit('@receiveresponse', response);

					break;
				}
			}
		} else if (statusCode >= 200 && statusCode <= 299) {
			switch (this.state) {
				case 'calling':
				case 'proceeding': {
					this.stateChanged('accepted');
					this.M = setTimeout(() => {
						this.timer_M();
					}, timers.TIMER_M);
					this.emit('@receiveresponse', response);

					break;
				}

				case 'accepted': {
					this.emit('@receiveresponse', response);

					break;
				}
			}
		} else if (statusCode >= 300 && statusCode <= 699) {
			switch (this.state) {
				case 'calling':
				case 'proceeding': {
					this.stateChanged('completed');
					this.sendACK(response);
					this.emit('@receiveresponse', response);

					break;
				}

				case 'completed': {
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

	constructor(context: UAContext, request: OutgoingRequest) {
		super();

		this.id = `z9hG4bK${Math.floor(Math.random() * 10000000)}`;
		this.transport = context.transport;
		this.request = request;

		let via = `SIP/2.0/${this.transport.viaTransport}`;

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
	lastResponse: string;
	state: Status;
	/**
	 * Not set by the constructor. `transportError` is set by
	 * `onTransportError()` and `J` when its timer is armed.
	 */
	transportError?: boolean;
	J?: ReturnType<typeof setTimeout>;
	/**
	 * Status code the request was finally answered with. The state is
	 * `completed` for all of them.
	 */
	finalStatusCode?: number;

	constructor(context: UAContext, request: IncomingRequest) {
		super();

		this.type = Type.NON_INVITE_SERVER;
		this.id = request.viaBranch!;
		this.transport = context.transport;
		this.request = request;
		this.lastResponse = '';

		this.state = 'trying';
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === 'terminated') {
			this.emit('@closed');
		}
	}

	timer_J(): void {
		loggernist.debug(`Timer J expired for transaction ${this.id}`);
		this.stateChanged('terminated');
	}

	onTransportError(): void {
		if (!this.transportError) {
			this.transportError = true;

			loggernist.debug(
				`transport error occurred, deleting transaction ${this.id}`
			);

			clearTimeout(this.J);
			this.stateChanged('terminated');
		}
	}

	receiveResponse(
		statusCode: number,
		response: string,
		onSuccess?: () => void,
		onFailure?: () => void
	): void {
		if (statusCode === 100) {
			// RFC 4320 4.1 'A SIP element MUST NOT send any provisional response
			// with a Status-Code other than 100 to a non-INVITE request.'
			switch (this.state) {
				case 'trying': {
					this.stateChanged('proceeding');

					if (!this.transport.send(response)) {
						this.onTransportError();
					}

					break;
				}

				case 'proceeding': {
					this.lastResponse = response;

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
		} else if (statusCode >= 200 && statusCode <= 699) {
			switch (this.state) {
				case 'trying':
				case 'proceeding': {
					this.finalStatusCode = statusCode;
					this.stateChanged('completed');
					this.lastResponse = response;
					this.J = setTimeout(() => {
						this.timer_J();
					}, timers.TIMER_J);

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

				case 'completed': {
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
	lastResponse: string;
	state: Status;
	resendProvisionalTimer?: ReturnType<typeof setInterval>;
	/**
	 * Not set by the constructor. `transportError` is set by
	 * `onTransportError()` and the timer handles when their timers are armed.
	 */
	transportError?: boolean;
	H?: ReturnType<typeof setTimeout>;
	I?: ReturnType<typeof setTimeout>;
	L?: ReturnType<typeof setTimeout>;

	constructor(context: UAContext, request: IncomingRequest) {
		super();

		this.type = Type.INVITE_SERVER;
		this.id = request.viaBranch!;
		this.transport = context.transport;
		this.request = request;
		this.lastResponse = '';

		this.state = 'proceeding';

		this.resendProvisionalTimer = undefined;
	}

	stateChanged(state: Status): void {
		this.state = state;
		this.emit('@statechanged');

		if (state === 'terminated') {
			this.emit('@closed');
		}
	}

	timer_H(): void {
		loggerist.debug(`Timer H expired for transaction ${this.id}`);

		if (this.state === 'completed') {
			loggerist.debug('ACK not received, dialog will be terminated');
		}

		this.stateChanged('terminated');
	}

	timer_I(): void {
		this.stateChanged('terminated');
	}

	// RFC 6026 7.1.
	timer_L(): void {
		loggerist.debug(`Timer L expired for transaction ${this.id}`);

		if (this.state === 'accepted') {
			this.stateChanged('terminated');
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

			this.stateChanged('terminated');
		}
	}

	resendProvisional(): void {
		if (!this.transport.send(this.lastResponse)) {
			this.onTransportError();
		}
	}

	// INVITE Server Transaction RFC 3261 17.2.1.
	receiveResponse(
		statusCode: number,
		response: string,
		onSuccess?: () => void,
		onFailure?: () => void
	): void {
		if (statusCode >= 100 && statusCode <= 199) {
			switch (this.state) {
				case 'proceeding': {
					if (!this.transport.send(response)) {
						this.onTransportError();
					}

					this.lastResponse = response;

					break;
				}
			}
		}

		if (statusCode > 100 && statusCode <= 199 && this.state === 'proceeding') {
			// Trigger the resendProvisionalTimer only for the first non 100 provisional response.
			if (!this.resendProvisionalTimer) {
				this.resendProvisionalTimer = setInterval(() => {
					this.resendProvisional();
				}, timers.PROVISIONAL_RESPONSE_INTERVAL_MS);
			}
		} else if (statusCode >= 200 && statusCode <= 299) {
			// NOTE: `noFallthroughCasesInSwitch` forbids falling from the
			// `'proceeding'` case into the `'accepted'` one, so the
			// proceeding part is guarded by the state read before entering the
			// switch.
			const wasProceeding = this.state === 'proceeding';

			switch (this.state) {
				case 'proceeding':
				case 'accepted': {
					if (wasProceeding) {
						this.stateChanged('accepted');
						this.lastResponse = response;
						this.L = setTimeout(() => {
							this.timer_L();
						}, timers.TIMER_L);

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
		} else if (statusCode >= 300 && statusCode <= 699) {
			switch (this.state) {
				case 'proceeding': {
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
						this.stateChanged('completed');
						this.H = setTimeout(() => {
							this.timer_H();
						}, timers.TIMER_H);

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
 *   ([RFC 6026 section 7.2](https://datatracker.ietf.org/doc/html/rfc6026#section-7.2)),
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
		case 'trying':
		case 'proceeding':
		case 'calling': {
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
			const tr = transactions.ist.get(request.viaBranch!);

			if (tr) {
				switch (tr.state) {
					case 'proceeding': {
						tr.transport.send(tr.lastResponse);

						break;
					}

					// RFC 6026 7.1 Invite retransmission.
					// Received while in 'accepted' state. Absorb it.
					case 'accepted': {
						break;
					}
				}

				return true;
			}

			break;
		}

		case Method.ACK: {
			const tr = transactions.ist.get(request.viaBranch!);

			// RFC 6026 7.1.
			if (tr) {
				if (tr.state === 'accepted') {
					return false;
				} else if (tr.state === 'completed') {
					tr.state = 'confirmed';
					tr.I = setTimeout(() => {
						tr.timer_I();
					}, timers.TIMER_I);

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
			const tr = transactions.ist.get(request.viaBranch!);

			if (tr) {
				request.replyStateless(200);

				if (tr.state === 'proceeding') {
					return false;
				} else {
					return true;
				}
			} else {
				request.replyStateless(481);

				return true;
			}
		}

		default: {
			// Non-INVITE Server Transaction RFC 3261 17.2.2.
			const tr = transactions.nist.get(request.viaBranch!);

			if (tr) {
				switch (tr.state) {
					case 'trying': {
						break;
					}

					case 'proceeding':
					case 'completed': {
						tr.transport.send(tr.lastResponse);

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

/**
 * What a UA is to everything it owns.
 *
 * @module UACore
 */

import type { Configuration } from './Configuration.js';
import type { Credentials } from './Credentials.js';
import type { Dialog, DialogType, Status as DialogStatus } from './Dialog.js';
import type { IncomingMessage, OutgoingRequest } from './SIPMessage.js';
import type * as Transactions from './Transactions.js';
import type { Transport } from './Transport.js';
import type { Status, UAContact } from './UA.js';

/**
 * What a SIP message is built in: the configuration of the UA, and what it
 * worked out from it. All of it is settled by the time the UA is running, so
 * a class that only writes messages needs nothing else.
 *
 * @internal
 */
export interface UAContext {
	readonly configuration: Configuration;
	readonly contact: UAContact;
	readonly transport: Transport;
	readonly viaHost: string;
	readonly callIdPrefix: string;
	/**
	 * Domain filled in for a target given without one.
	 */
	readonly hostPortParams: string;
}

/**
 * The UA as its own classes see it: the context above, plus what it is doing
 * and the tables it keeps of what it owns.
 *
 * @remarks
 * - `UA` implements it, and is what is really passed around. The type is
 *   what a class of ours declares instead, so that the API an application
 *   calls is out of its reach.
 *
 * @internal
 */
export interface UACore extends UAContext {
	readonly status: Status;

	/**
	 * What the UA authenticates with. A request sender reads it to answer a
	 * challenge, and writes back what the challenge taught.
	 */
	readonly credentials: Credentials;

	createClientTransaction(
		request: OutgoingRequest
	): Transactions.ClientTransaction;
	createDialog(
		message: IncomingMessage,
		type: DialogType,
		state?: DialogStatus
	): Dialog;
}

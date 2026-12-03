import { EventEmitter } from 'events';

import * as config from './Configuration';
import type { Configuration } from './Configuration';
import * as JsSIP_C from './Constants';
import type { Originator } from './Constants';
import type { Dialog } from './Dialog';
import { ConfigurationError } from './Exceptions';
import { Logger } from './Logger';
import { Message } from './Message';
import type { SendMessageOptions } from './Message';
import { Notifier } from './Notifier';
import type { NotifierOptions } from './Notifier';
import { Options } from './Options';
import type { SendOptionsOptions } from './Options';
import * as Parser from './Parser';
import { Registrator } from './Registrator';
import type {
	RegisteredEvent,
	UnregisteredEvent,
	UnregisterOptions,
} from './Registrator';
import { RTCSession } from './RTCSession';
import type {
	AnswerOptions,
	RTCSessionEventMap,
	TerminateOptions,
} from './RTCSession';
import { sanityCheck } from './sanityCheck';
import * as SIPMessage from './SIPMessage';
import type { IncomingRequest, OutgoingRequest } from './SIPMessage';
import type { Socket, WeightedSocket } from './Socket';
import { Subscriber } from './Subscriber';
import type { SubscriberOptions } from './Subscriber';
import * as Transactions from './Transactions';
import { Transport } from './Transport';
import type {
	TransportConnectedEvent,
	TransportConnectingEvent,
	TransportDataEvent,
	TransportDisconnectedEvent,
} from './Transport';
import * as Utils from './Utils';
import URI = require('./URI');

const logger = new Logger('UA');

/**
 * How long stop() waits for the transactions pending at that moment, so that
 * the requests it sends (un-REGISTER, BYE, un-SUBSCRIBE) get a chance to be
 * answered before the transport goes away.
 */
const CLOSE_TIMEOUT = 2000;

/**
 * What the UA is doing, which {@link UA.status} reports.
 */
export enum Status {
	INIT = 0,
	READY = 1,
	USER_CLOSED = 2,
	NOT_READY = 3,
}

/**
 * Why a UA that is not ready got there.
 */
export enum ErrorCode {
	CONFIGURATION_ERROR = 1,
	NETWORK_ERROR = 2,
}

/**
 * The constants the UA exposes, both as a static and as an instance member.
 *
 * @remarks
 * - {@link Status} and {@link ErrorCode} hold the same values under shorter
 *   names, and are what the UA itself is typed with.
 */
export const C = {
	// UA status codes.
	STATUS_INIT: Status.INIT,
	STATUS_READY: Status.READY,
	STATUS_USER_CLOSED: Status.USER_CLOSED,
	STATUS_NOT_READY: Status.NOT_READY,

	// UA error codes.
	CONFIGURATION_ERROR: ErrorCode.CONFIGURATION_ERROR,
	NETWORK_ERROR: ErrorCode.NETWORK_ERROR,
};

/**
 * What an application configures a UA with.
 *
 * @remarks
 * - Every parameter is described on {@link Configuration}, which is the
 *   validated form of this one. `uri`, `contact_uri` and `registrar_server`
 *   are written as strings here and parsed into a `URI`.
 */
export type UAConfiguration = {
	// Mandatory parameters.
	sockets: Socket | Socket[] | WeightedSocket[];
	uri: string;
	// Optional parameters.
	authorization_jwt?: string;
	authorization_user?: string;
	connection_recovery_max_interval?: number;
	connection_recovery_min_interval?: number;
	contact_uri?: string;
	display_name?: string;
	instance_id?: string;
	no_answer_timeout?: number;
	session_timers?: boolean;
	session_timers_refresh_method?: string;
	session_timers_force_refresher?: boolean;
	password?: string;
	realm?: string;
	ha1?: string;
	register?: boolean;
	register_expires?: number;
	register_from_tag_trail?: string | (() => string);
	registrar_server?: string;
	use_preloaded_route?: boolean;
	user_agent?: string;
	extra_headers?: string[];
};

/**
 * The configuration of a running UA, which {@link UA.configuration} hands
 * out.
 *
 * @remarks
 * - The parameters a UA computes for itself are set, and `sockets` is gone:
 *   it is consumed by the {@link Transport} and removed.
 */
export type LoadedConfiguration = Omit<
	Configuration,
	'sockets' | 'display_name'
> & {
	/**
	 * A `0` given as a number is turned into the string `'0'`, so a loaded
	 * display name is always text.
	 */
	display_name: string | null;
	uri: URI;
	contact_uri: URI;
	registrar_server: URI;
	instance_id: string;
	/**
	 * Random token identifying this UA instance, used to tell its own Via
	 * header fields apart from anyone else's.
	 */
	jssip_id: string;
	/**
	 * {@link Configuration.uri} without its scheme and user part, so the
	 * host, port and URI parameters.
	 */
	hostport_params: string;
};

// The configuration while `#loadConfig()` is filling it in: the validated
// parameters, plus the computed ones it is about to add.
//
// TODO: `#loadConfig()` mutates the object it starts from rather than
// deriving a value of its own, which is what forces the two types and the
// cast between them. See the TODO at the top of `Configuration.ts`.
type WorkingConfiguration = Configuration & {
	jssip_id?: string;
	hostport_params?: string;
};

/**
 * Options accepted by `contact.toString()`.
 */
export type UAContactOptions = {
	/**
	 * Whether to hide the identity, which uses the temporary GRUU, or
	 * `sip:anonymous@anonymous.invalid` when there is none.
	 */
	anonymous?: boolean;
	/**
	 * Whether to add the `ob` parameter of
	 * [RFC 5626](https://datatracker.ietf.org/doc/html/rfc5626), which asks
	 * the edge proxy to keep the flow open. It is left out when a GRUU is
	 * used, as that already identifies the instance.
	 */
	outbound?: boolean;
};

/**
 * The address the UA puts in the Contact header field of its requests.
 */
export type UAContact = {
	/**
	 * Public GRUU the registrar granted, if any.
	 */
	pub_gruu: string | null;
	/**
	 * Temporary GRUU the registrar granted, if any.
	 */
	temp_gruu: string | null;
	/**
	 * The address itself.
	 */
	uri: URI;
	/**
	 * The whole header field value, angle brackets included.
	 */
	toString(options?: UAContactOptions): string;
};

/**
 * Options accepted by `call()`.
 */
export type CallOptions = AnswerOptions & {
	/**
	 * Listeners registered before the INVITE is sent, so that no event is
	 * missed.
	 */
	eventHandlers?: Partial<RTCSessionEventMap>;
	/**
	 * Whether to hide the identity, which sends the call from
	 * `sip:anonymous@anonymous.invalid` with a Privacy header field.
	 */
	anonymous?: boolean;
	/**
	 * User part of the From header field.
	 */
	fromUserName?: string;
	/**
	 * Display name of the From header field.
	 */
	fromDisplayName?: string;
};

/**
 * Reported when a call comes in.
 */
export type IncomingRTCSessionEvent = {
	originator: 'remote';
	session: RTCSession;
	request: IncomingRequest;
};

/**
 * Reported when a call goes out.
 */
export type OutgoingRTCSessionEvent = {
	originator: 'local';
	session: RTCSession;
	request: OutgoingRequest;
};

export type RTCSessionEvent = IncomingRTCSessionEvent | OutgoingRTCSessionEvent;

/**
 * Reported while the UA is trying to connect a socket.
 */
export type ConnectingEvent = TransportConnectingEvent;

/**
 * Reported once the transport is connected.
 */
export type ConnectedEvent = TransportConnectedEvent;

/**
 * Reported when the transport is gone, whoever closed it.
 */
export type DisconnectEvent = TransportDisconnectedEvent;

export type { RegisteredEvent };

/**
 * Reported when a binding is gone, or could not be made.
 */
export type UnRegisteredEvent = UnregisteredEvent;

/**
 * Reported when a MESSAGE comes in.
 */
export type IncomingMessageEvent = {
	originator: 'remote';
	message: Message;
	request: IncomingRequest;
};

/**
 * Reported when a MESSAGE goes out.
 */
export type OutgoingMessageEvent = {
	originator: 'local';
	message: Message;
	request: OutgoingRequest;
};

/**
 * Reported when an OPTIONS comes in.
 */
export type IncomingOptionsEvent = {
	originator: 'remote';
	message: Options;
	request: IncomingRequest;
};

/**
 * Reported when an OPTIONS goes out.
 */
export type OutgoingOptionsEvent = {
	originator: 'local';
	message: Options;
	request: OutgoingRequest;
};

/**
 * Reported for a request carrying an event package, so an out of dialog
 * NOTIFY or an incoming SUBSCRIBE.
 */
export type SipEventEvent = {
	/**
	 * Parsed Event header field of the request.
	 */
	event: unknown;
	request: IncomingRequest;
};

/**
 * The events a {@link UA} emits.
 */
export type UAEventMap = {
	connecting: [event: ConnectingEvent];
	connected: [event: ConnectedEvent];
	disconnected: [event: DisconnectEvent];
	registered: [event: RegisteredEvent];
	registrationRefreshed: [event: RegisteredEvent];
	unregistered: [event: UnRegisteredEvent];
	registrationFailed: [event: UnRegisteredEvent];
	registrationExpiring: [];
	newRTCSession: [event: RTCSessionEvent];
	newMessage: [event: IncomingMessageEvent | OutgoingMessageEvent];
	newOptions: [event: IncomingOptionsEvent | OutgoingOptionsEvent];
	sipEvent: [event: SipEventEvent];
	newSubscribe: [event: SipEventEvent];
	newTransaction: [event: { transaction: Transactions.Transaction }];
	transactionDestroyed: [event: { transaction: Transactions.Transaction }];
};

/**
 * The user agent: the entry point of the library, which holds the transport,
 * the registration and everything running on top of them.
 *
 * @throws
 * - `TypeError` if no configuration is given.
 * - {@link ConfigurationError} if a configuration parameter is missing or
 *   invalid.
 *
 * @example
 * ```ts
 * const ua = new JsSIP.UA({
 *   uri: 'sip:alice@example.com',
 *   sockets: new JsSIP.WebSocketInterface('wss://sip.example.com'),
 *   password: 'secret',
 * });
 *
 * ua.on('registered', () => console.log('registered'));
 * ua.start();
 * ```
 */
export class UA extends EventEmitter<UAEventMap> {
	/**
	 * The constants above, reachable without the instance.
	 */
	static get C(): typeof C {
		return C;
	}

	/**
	 * The transaction tables, indexed by transaction id.
	 *
	 * @internal
	 */
	readonly transactions: Transactions.TransactionRegistry = {
		nist: {},
		nict: {},
		ist: {},
		ict: {},
	};

	/**
	 * User actions outside any session or dialog, so the MESSAGE and OPTIONS
	 * requests that have not finished yet.
	 *
	 * @internal
	 */
	readonly applicants: Set<Message | Options> = new Set();

	#configuration: WorkingConfiguration;
	#dynConfiguration: { register?: boolean } = {};
	#dialogs: Record<string, Dialog> = {};

	#sessions: Record<string, RTCSession> = {};

	// Subscriber instances with a subscription sent or established.
	#subscribers: Set<Subscriber> = new Set();

	// Notifier instances with an established subscription.
	#notifiers: Set<Notifier> = new Set();

	#transport!: Transport;
	#contact!: UAContact;
	#status: Status = Status.INIT;
	#registrator: Registrator;
	#closeTimer: ReturnType<typeof setTimeout> | null = null;
	#data: unknown = {};

	constructor(configuration: UAConfiguration) {
		// Check configuration argument.
		if (!configuration) {
			throw new TypeError('Not enough arguments');
		}

		// Hide sensitive information.
		const sensitiveKeys = ['password', 'ha1', 'authorization_jwt'];

		logger.debug(
			'new() [configuration:%o]',
			Object.entries(configuration).filter(
				([key]) => !sensitiveKeys.includes(key)
			)
		);

		super();

		this.#configuration = Object.assign({}, config.DEFAULT_CONFIGURATION);

		// Load configuration.
		try {
			this.#loadConfig(configuration);
		} catch (error) {
			this.#status = Status.NOT_READY;
			throw error;
		}

		// Initialize registrator.
		this.#registrator = new Registrator(this);
	}

	/**
	 * The constants above.
	 */
	get C(): typeof C {
		return C;
	}

	/**
	 * What the UA is doing.
	 */
	get status(): Status {
		return this.#status;
	}

	/**
	 * The address the UA puts in the Contact header field of its requests.
	 */
	get contact(): UAContact {
		return this.#contact;
	}

	/**
	 * The configuration, as the UA validated and completed it.
	 */
	get configuration(): LoadedConfiguration {
		return this.#configuration as LoadedConfiguration;
	}

	/**
	 * The transport the UA sends and receives through.
	 */
	get transport(): Transport {
		return this.#transport;
	}

	/**
	 * Anything the application wants to keep along with the UA.
	 */
	get data(): unknown {
		return this.#data;
	}

	/**
	 * Replaces whatever was kept along with the UA.
	 */
	set data(data: unknown) {
		this.#data = data;
	}

	// =================
	//  High Level API
	// =================

	/**
	 * Connect to the server, or resume a UA that was stopped.
	 */
	start(): void {
		logger.debug('start()');

		if (this.#status === Status.INIT) {
			this.#transport.connect();
		} else if (this.#status === Status.USER_CLOSED) {
			logger.debug('restarting UA');

			// Disconnect.
			if (this.#closeTimer !== null) {
				clearTimeout(this.#closeTimer);
				this.#closeTimer = null;
				this.#transport.disconnect();
			}

			// Reconnect.
			this.#status = Status.INIT;
			this.#transport.connect();
		} else if (this.#status === Status.READY) {
			logger.debug('UA is in READY status, not restarted');
		} else {
			logger.debug(
				'ERROR: connection is down, Auto-Recovery system is trying to reconnect'
			);
		}

		// Set dynamic configuration.
		this.#dynConfiguration.register = this.#configuration.register;
	}

	/**
	 * Register the UA, and keep the binding alive from then on.
	 */
	register(): void {
		logger.debug('register()');

		this.#dynConfiguration.register = true;
		this.#registrator.register();
	}

	/**
	 * Remove the binding the UA registered.
	 */
	unregister(options?: UnregisterOptions): void {
		logger.debug('unregister()');

		this.#dynConfiguration.register = false;
		this.#registrator.unregister(options);
	}

	/**
	 * The registrator, which holds the state of the registration.
	 */
	registrator(): Registrator {
		return this.#registrator;
	}

	/**
	 * Whether the UA currently holds a binding at the registrar.
	 */
	isRegistered(): boolean {
		return this.#registrator.registered;
	}

	/**
	 * Whether the transport is connected.
	 */
	isConnected(): boolean {
		return this.#transport.isConnected();
	}

	/**
	 * Make an outgoing call.
	 *
	 * @throws
	 * - `TypeError` if the target is not a valid one.
	 */
	call(target: string | URI, options?: CallOptions): RTCSession {
		logger.debug('call()');

		const session = new RTCSession(this);

		session.connect(target, options);

		return session;
	}

	/**
	 * Send a SIP MESSAGE.
	 *
	 * @throws
	 * - `TypeError` if the target is not a valid one.
	 */
	sendMessage(
		target: string | URI,
		body: string,
		options?: SendMessageOptions
	): Message {
		logger.debug('sendMessage()');

		const message = new Message(this);

		message.send(target, body, options);

		return message;
	}

	/**
	 * Subscribe to an event the peer reports. Nothing is sent until
	 * `subscribe()` is called on the result.
	 *
	 * @throws
	 * - `TypeError` if an argument is missing or the target is not a valid
	 *   one.
	 */
	subscribe(
		target: string | URI,
		eventName: string,
		accept: string,
		options?: SubscriberOptions
	): Subscriber {
		logger.debug('subscribe()');

		return new Subscriber(this, target, eventName, accept, options);
	}

	/**
	 * Accept a subscription the peer asked for. Nothing is sent until
	 * `start()` is called on the result.
	 *
	 * @throws
	 * - `TypeError` if the content type is missing or the SUBSCRIBE is not
	 *   one a notifier can be built on.
	 */
	notify(
		subscribe: IncomingRequest,
		contentType: string,
		options?: NotifierOptions
	): Notifier {
		logger.debug('notify()');

		return new Notifier(this, subscribe, contentType, options);
	}

	/**
	 * Send a SIP OPTIONS.
	 *
	 * @throws
	 * - `TypeError` if the target is not a valid one.
	 */
	sendOptions(
		target: string | URI,
		body?: string,
		options?: SendOptionsOptions
	): Options {
		logger.debug('sendOptions()');

		const message = new Options(this);

		message.send(target, body, options);

		return message;
	}

	/**
	 * Terminate every session that has not ended yet.
	 */
	terminateSessions(options?: TerminateOptions): void {
		logger.debug('terminateSessions()');

		for (const session of Object.values(this.#sessions)) {
			if (!session.isEnded()) {
				session.terminate(options);
			}
		}
	}

	/**
	 * Close everything down gracefully: un-register, hang up, un-subscribe,
	 * and disconnect once those are answered.
	 */
	stop(): void {
		logger.debug('stop()');

		// Remove dynamic settings.
		this.#dynConfiguration = {};

		if (this.#status === Status.USER_CLOSED) {
			logger.debug('UA already closed');

			return;
		}

		// Close registrator.
		this.#registrator.close();

		// Terminate every session.
		for (const [id, session] of Object.entries(this.#sessions)) {
			logger.debug(`closing session ${id}`);
			try {
				session.terminate();
			} catch (error) {}
		}

		// Unsubscribe every subscription. The un-SUBSCRIBE must leave before
		// the UA is closed, so that the server does not keep sending NOTIFY
		// requests to a gone UA until the subscription expires.
		for (const subscriber of this.#subscribers) {
			logger.debug('closing subscriber');
			try {
				subscriber.terminate();
			} catch (error) {}
		}

		// End every subscription we serve with a final NOTIFY, sent before the
		// UA is closed: the subscribers would otherwise wait for the
		// subscription to expire.
		for (const notifier of this.#notifiers) {
			logger.debug('closing notifier');
			try {
				notifier.terminate();
			} catch (error) {}
		}

		// Close every applicant.
		//
		// NOTE: Neither `Message` nor `Options` exposes a `close()`, so every
		// one of these throws into the empty catch and nothing is closed. Kept
		// as it is until it is decided what stopping should do to a pending
		// MESSAGE or OPTIONS; see TODO.md.
		for (const applicant of this.applicants) {
			try {
				(applicant as unknown as { close: () => void }).close();
			} catch (error) {}
		}

		this.#status = Status.USER_CLOSED;

		// Give some time for the requests sent above to be answered.
		// #mayClose() closes as soon as they are.
		this.#closeTimer = setTimeout(() => this.#close(), CLOSE_TIMEOUT);

		this.#mayClose();
	}

	/**
	 * Turn a string into the SIP URI a request can be sent to, filling in the
	 * host of the UA when the string carries none.
	 */
	normalizeTarget(target: string | URI): URI | undefined {
		return Utils.normalizeTarget(target, this.configuration.hostport_params);
	}

	/**
	 * Read back a configuration parameter.
	 *
	 * @remarks
	 * - Only the credentials can be read: `authorization_user`, `realm`,
	 *   `ha1` and `authorization_jwt`. Anything else logs a warning and
	 *   gives `undefined`.
	 */
	get(parameter: string): string | null | undefined {
		switch (parameter) {
			case 'authorization_user': {
				return this.configuration.authorization_user;
			}

			case 'realm': {
				return this.configuration.realm;
			}

			case 'ha1': {
				return this.configuration.ha1;
			}

			case 'authorization_jwt': {
				return this.configuration.authorization_jwt;
			}

			default: {
				logger.warn('get() | cannot get "%s" parameter in runtime', parameter);

				return undefined;
			}
		}
	}

	/**
	 * Change a configuration parameter while the UA is running.
	 *
	 * @returns Whether the parameter is one that can be set.
	 *
	 * @remarks
	 * - Only `authorization_user`, `password`, `realm`, `ha1`,
	 *   `authorization_jwt`, `display_name` and `extra_headers` can be set.
	 *   Anything else logs a warning and gives `false`.
	 * - Setting `ha1` deletes the plain password.
	 */
	set(parameter: string, value: unknown): boolean {
		switch (parameter) {
			case 'authorization_user': {
				this.#configuration.authorization_user = String(value);
				break;
			}

			case 'password': {
				this.#configuration.password = String(value);
				break;
			}

			case 'realm': {
				this.#configuration.realm = String(value);
				break;
			}

			case 'ha1': {
				this.#configuration.ha1 = String(value);
				// Delete the plain SIP password.
				this.#configuration.password = null;
				break;
			}

			case 'authorization_jwt': {
				this.#configuration.authorization_jwt = String(value);
				break;
			}

			case 'display_name': {
				this.#configuration.display_name = value as string;
				break;
			}

			case 'extra_headers': {
				this.#configuration.extra_headers = value as string[];
				break;
			}

			default: {
				logger.warn('set() | cannot set "%s" parameter in runtime', parameter);

				return false;
			}
		}

		return true;
	}

	// ==========================
	// Event Handlers.
	// ==========================

	/**
	 * @internal
	 */
	newTransaction(transaction: Transactions.Transaction): void {
		// Each transaction goes in the table its own `type` names, a pairing
		// the union cannot express.
		const table = this.transactions[transaction.type] as Record<
			string,
			Transactions.Transaction
		>;

		table[transaction.id] = transaction;

		this.emit('newTransaction', {
			transaction,
		});
	}

	/**
	 * @internal
	 */
	destroyTransaction(transaction: Transactions.Transaction): void {
		const table = this.transactions[transaction.type] as Record<
			string,
			Transactions.Transaction
		>;

		delete table[transaction.id];

		this.emit('transactionDestroyed', {
			transaction,
		});

		this.#mayClose();
	}

	/**
	 * @internal
	 */
	newDialog(dialog: Dialog): void {
		this.#dialogs[dialog.id.toString()] = dialog;
	}

	/**
	 * @internal
	 */
	destroyDialog(dialog: Dialog): void {
		delete this.#dialogs[dialog.id.toString()];
	}

	/**
	 * @internal
	 */
	newMessage(
		message: Message,
		data: {
			originator: Originator;
			message: Message;
			request: OutgoingRequest | IncomingRequest;
		}
	): void {
		this.applicants.add(message);
		this.emit('newMessage', data as IncomingMessageEvent);
	}

	/**
	 * @internal
	 */
	newOptions(
		message: Options,
		data: {
			originator: Originator;
			message: Options;
			request: OutgoingRequest | IncomingRequest;
		}
	): void {
		this.applicants.add(message);
		this.emit('newOptions', data as IncomingOptionsEvent);
	}

	/**
	 * @internal
	 */
	destroyMessage(message: Message): void {
		this.applicants.delete(message);
	}

	/**
	 * @internal
	 */
	destroyOptions(options: Options): void {
		this.applicants.delete(options);
	}

	/**
	 * @internal
	 */
	newSubscriber(subscriber: Subscriber): void {
		this.#subscribers.add(subscriber);
	}

	/**
	 * @internal
	 */
	destroySubscriber(subscriber: Subscriber): void {
		this.#subscribers.delete(subscriber);
	}

	/**
	 * @internal
	 */
	newNotifier(notifier: Notifier): void {
		this.#notifiers.add(notifier);
	}

	/**
	 * @internal
	 */
	destroyNotifier(notifier: Notifier): void {
		this.#notifiers.delete(notifier);
	}

	/**
	 * @internal
	 */
	newRTCSession(session: RTCSession, data: RTCSessionEvent): void {
		this.#sessions[session.id] = session;
		this.emit('newRTCSession', data);
	}

	/**
	 * @internal
	 */
	destroyRTCSession(session: RTCSession): void {
		delete this.#sessions[session.id];

		this.#mayClose();
	}

	/**
	 * @internal
	 */
	registered(data: RegisteredEvent): void {
		this.emit('registered', data);
	}

	/**
	 * @internal
	 */
	registrationRefreshed(data: RegisteredEvent): void {
		this.emit('registrationRefreshed', data);
	}

	/**
	 * @internal
	 */
	unregistered(data: UnregisteredEvent): void {
		this.emit('unregistered', data);
	}

	/**
	 * @internal
	 */
	registrationFailed(data: UnregisteredEvent): void {
		this.emit('registrationFailed', data);
	}

	// =========================
	// ReceiveRequest.
	// =========================

	/**
	 * Take over a request the transport received.
	 *
	 * @internal
	 */
	receiveRequest(request: IncomingRequest): void {
		const method = request.method;

		// Check that request URI points to us.
		if (!this.#doesRuriPointToUs(request.ruri)) {
			logger.debug('Request-URI does not point to us');
			if (request.method !== JsSIP_C.ACK) {
				request.reply_sl(404);
			}

			return;
		}

		// Check request URI scheme.
		if (request.ruri.scheme === JsSIP_C.SIPS) {
			request.reply_sl(416);

			return;
		}

		// Check transaction.
		if (Transactions.checkTransaction(this, request)) {
			return;
		}

		// Create the server transaction.
		// The constructor puts the new transaction on the request and in the
		// transaction table of the UA, so there is nothing left to do with the
		// value it returns.
		/* eslint-disable no-new */
		if (method === JsSIP_C.INVITE) {
			new Transactions.InviteServerTransaction(this, this.#transport, request);
		} else if (method !== JsSIP_C.ACK && method !== JsSIP_C.CANCEL) {
			new Transactions.NonInviteServerTransaction(
				this,
				this.#transport,
				request
			);
		}
		/* eslint-enable no-new */

		// RFC3261 12.2.2
		// Requests that do not change in any way the state of a dialog may be
		// received within a dialog (for example, an OPTIONS request).
		// They are processed as if they had been received outside the dialog.
		if (method === JsSIP_C.OPTIONS) {
			if (this.listeners('newOptions').length === 0) {
				request.reply(200);

				return;
			}

			const message = new Options(this);

			message.init_incoming(request);
		} else if (method === JsSIP_C.MESSAGE) {
			if (this.listeners('newMessage').length === 0) {
				request.reply(405);

				return;
			}
			const message = new Message(this);

			message.init_incoming(request);
		} else if (method === JsSIP_C.SUBSCRIBE) {
			// SUBSCRIBE is an allowed method: without a listener it is the event
			// package that is not supported (RFC 6665 4.2.1.1).
			if (this.listeners('newSubscribe').length === 0) {
				request.reply(489);

				return;
			}
		} else if (method === JsSIP_C.INVITE) {
			// Initial INVITE.
			if (!request.to_tag && this.listeners('newRTCSession').length === 0) {
				request.reply(405);

				return;
			}
		}

		let dialog;
		let session;

		// Initial Request.
		if (!request.to_tag) {
			switch (method) {
				case JsSIP_C.INVITE: {
					if (window.RTCPeerConnection) {
						// TODO
						if (request.hasHeader('replaces')) {
							const replaces = request.replaces!;

							dialog = this.#findDialog(
								replaces.call_id,
								replaces.from_tag,
								replaces.to_tag
							);
							if (dialog) {
								session = dialog.owner as RTCSession;
								if (!session.isEnded()) {
									session.receiveRequest(request);
								} else {
									request.reply(603);
								}
							} else {
								request.reply(481);
							}
						} else {
							session = new RTCSession(this);
							session.init_incoming(request);
						}
					} else {
						logger.warn('INVITE received but WebRTC is not supported');
						request.reply(488);
					}
					break;
				}
				case JsSIP_C.BYE: {
					// Out of dialog BYE received.
					request.reply(481);
					break;
				}
				case JsSIP_C.CANCEL: {
					session = this.#findSession(request);
					if (session) {
						session.receiveRequest(request);
					} else {
						logger.debug('received CANCEL request for a non existent session');
					}
					break;
				}
				case JsSIP_C.ACK: {
					// Absorb it.
					// ACK request without a corresponding Invite Transaction
					// and without To tag.
					break;
				}
				case JsSIP_C.NOTIFY: {
					// Receive new sip event.
					this.emit('sipEvent', {
						event: request.event,
						request,
					});
					request.reply(200);
					break;
				}
				case JsSIP_C.SUBSCRIBE: {
					Notifier.init_incoming(request, () => {
						this.emit('newSubscribe', {
							event: request.event,
							request,
						});
					});
					break;
				}
				default: {
					request.reply(405);
					break;
				}
			}
		}
		// In-dialog request.
		else {
			dialog = this.#findDialog(
				request.call_id,
				request.from_tag,
				request.to_tag
			);

			if (dialog) {
				dialog.receiveRequest(request);
			} else if (method === JsSIP_C.NOTIFY) {
				session = this.#findSession(request);

				if (session) {
					session.receiveRequest(request);
				} else {
					const subscriber = this.#findEarlyNotifySubscriber(request);

					if (subscriber) {
						subscriber.receiveEarlyNotify(request);
					} else {
						logger.debug(
							'received NOTIFY request for a non existent subscription'
						);
						request.reply(481, 'Subscription does not exist');
					}
				}
			} else if (method !== JsSIP_C.ACK) {
				// RFC3261 12.2.2
				// Request with to tag, but no matching dialog found.
				// Exception: ACK for an Invite request for which a dialog has not
				// been created.
				request.reply(481);
			}
		}
	}

	// =================
	// Utils.
	// =================

	/**
	 * Whether the UA has anything left to wait for.
	 *
	 * Sessions are looked at besides the transactions because a session sits
	 * here with none of its own once its dialog is confirmed. Subscribers and
	 * applicants are not: each is destroyed while handling the response to its
	 * last request, a tick before the transaction that carried it.
	 */
	#isIdle(): boolean {
		return (
			Object.keys(this.#sessions).length === 0 &&
			Object.keys(this.transactions.nict).length === 0 &&
			Object.keys(this.transactions.nist).length === 0 &&
			Object.keys(this.transactions.ict).length === 0 &&
			Object.keys(this.transactions.ist).length === 0
		);
	}

	/**
	 * Ends the shutdown begun by stop().
	 */
	#close(): void {
		this.#closeTimer = null;
		this.#transport.disconnect();
	}

	/**
	 * Closes a stopping UA as soon as what was pending when it was stopped is
	 * done with, instead of waiting for the whole CLOSE_TIMEOUT.
	 */
	#mayClose(): void {
		// A close timer is only pending while the UA is stopping.
		if (this.#closeTimer === null || !this.#isIdle()) {
			return;
		}

		clearTimeout(this.#closeTimer);
		this.#close();
	}

	/**
	 * Whether the Request-URI of an incoming request addresses this UA.
	 */
	#doesRuriPointToUs(ruri: URI): boolean {
		if (
			ruri.user === this.configuration.uri.user ||
			ruri.user === this.#contact.uri.user
		) {
			return true;
		}

		// The registrar is free to choose how the GRUUs it grants look (RFC
		// 5627, Appendix A), and this UA advertises them in the Contact header
		// of its outgoing requests, so requests targeted at them point to us.
		for (const gruu of [this.#contact.pub_gruu, this.#contact.temp_gruu]) {
			const uri = gruu ? URI.parse(gruu) : undefined;

			if (!uri) {
				continue;
			}

			// Compare AORs plus the 'gr' parameter, which is what identifies the
			// instance (RFC 5627, Section 3.1). Any other parameter a proxy may
			// have added on the way takes no part in the match.
			if (
				uri.toAor() === ruri.toAor() &&
				uri.getParam('gr') === ruri.getParam('gr')
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Get the session to which the request belongs to, if any.
	 */
	#findSession({
		call_id,
		from_tag,
		to_tag,
	}: {
		call_id?: string;
		from_tag?: string | null;
		to_tag?: string | null;
	}): RTCSession | null {
		// A missing tag takes part in the key as the text of its own absence,
		// which is how the ids were built in the first place.
		const sessionIDa = `${call_id}${from_tag}`;
		const sessionA = this.#sessions[sessionIDa];
		const sessionIDb = `${call_id}${to_tag}`;
		const sessionB = this.#sessions[sessionIDb];

		if (sessionA) {
			return sessionA;
		} else if (sessionB) {
			return sessionB;
		} else {
			return null;
		}
	}

	/**
	 * Get the subscriber whose dialog is created by the given NOTIFY, if any.
	 *
	 * RFC 6665 4.1.2.4: the first NOTIFY of a subscription may arrive before
	 * the 2xx response to the initial SUBSCRIBE, so there is no dialog yet.
	 * Only a subscriber still waiting for that first NOTIFY matches; any later
	 * NOTIFY is routed by `#findDialog()`.
	 */
	#findEarlyNotifySubscriber({
		call_id,
		to_tag,
	}: {
		call_id?: string;
		to_tag?: string | null;
	}): Subscriber | null {
		for (const subscriber of this.#subscribers) {
			if (subscriber.matchEarlyNotify(call_id, to_tag)) {
				return subscriber;
			}
		}

		return null;
	}

	/**
	 * Get the dialog to which the request belongs to, if any.
	 */
	// The tags are nullable because an incoming message distinguishes a
	// valueless `;tag` parameter from an absent one, while a Replaces header
	// field only ever has the latter.
	#findDialog(
		call_id: string | undefined,
		from_tag: string | null | undefined,
		to_tag: string | null | undefined
	): Dialog | null {
		let id = `${call_id}${from_tag}${to_tag}`;
		let dialog = this.#dialogs[id];

		if (dialog) {
			return dialog;
		} else {
			id = `${call_id}${to_tag}${from_tag}`;
			dialog = this.#dialogs[id];
			if (dialog) {
				return dialog;
			} else {
				return null;
			}
		}
	}

	#loadConfig(configuration: UAConfiguration): void {
		// Check and load the given configuration.
		// This can throw.
		config.load(
			this.#configuration,
			configuration as unknown as Record<string, unknown>
		);

		// Post Configuration Process.

		// Allow passing 0 number as display_name.
		if (this.#configuration.display_name === 0) {
			this.#configuration.display_name = '0';
		}

		// Instance-id for GRUU.
		if (!this.#configuration.instance_id) {
			this.#configuration.instance_id = Utils.newUUID();
		}

		// Jssip_id instance parameter. Static random tag of length 5.
		this.#configuration.jssip_id = Utils.createRandomToken(5);

		// String containing this.#configuration.uri without scheme and user.
		const hostport_params = this.#configuration.uri!.clone();

		hostport_params.user = undefined;
		this.#configuration.hostport_params = hostport_params
			.toString()
			.replace(/^sip:/i, '');

		// Transport.
		try {
			this.#transport = new Transport(this.#configuration.sockets!, {
				// Recovery options.
				max_interval: this.#configuration.connection_recovery_max_interval,
				min_interval: this.#configuration.connection_recovery_min_interval,
			});

			// Transport event callbacks.
			this.#transport.onconnecting = event =>
				this.#onTransportConnecting(event);
			this.#transport.onconnect = event => this.#onTransportConnect(event);
			this.#transport.ondisconnect = event =>
				this.#onTransportDisconnect(event);
			this.#transport.ondata = event => this.#onTransportData(event);
		} catch (error) {
			logger.warn(error);
			throw new ConfigurationError('sockets', this.#configuration.sockets);
		}

		// Remove sockets instance from configuration object.
		delete (this.#configuration as Partial<Configuration>).sockets;

		// Check whether authorization_user is explicitly defined.
		// Take 'this.#configuration.uri.user' value if not.
		if (!this.#configuration.authorization_user) {
			this.#configuration.authorization_user =
				this.#configuration.uri!.user ?? null;
		}

		// If no 'registrar_server' is set use the 'uri' value without user
		// portion and without URI params/headers.
		if (!this.#configuration.registrar_server) {
			const registrar_server = this.#configuration.uri!.clone();

			registrar_server.user = undefined;
			registrar_server.clearParams();
			registrar_server.clearHeaders();
			this.#configuration.registrar_server = registrar_server;
		}

		// User no_answer_timeout.
		this.#configuration.no_answer_timeout *= 1000;

		// Via Host.
		if (this.#configuration.contact_uri) {
			this.#configuration.via_host = this.#configuration.contact_uri.host;
		}

		// Contact URI.
		else {
			this.#configuration.contact_uri = new URI(
				'sip',
				Utils.createRandomToken(8),
				this.#configuration.via_host,
				undefined,
				{ transport: 'ws' }
			);
		}

		this.#contact = {
			pub_gruu: null,
			temp_gruu: null,
			uri: this.#configuration.contact_uri,
			toString(options: UAContactOptions = {}) {
				const anonymous = options.anonymous || null;
				const outbound = options.outbound || null;
				let contact = '<';

				if (anonymous) {
					contact +=
						this.temp_gruu || 'sip:anonymous@anonymous.invalid;transport=ws';
				} else {
					contact += this.pub_gruu || this.uri.toString();
				}

				if (outbound && (anonymous ? !this.temp_gruu : !this.pub_gruu)) {
					contact += ';ob';
				}

				contact += '>';

				return contact;
			},
		};

		// Seal the configuration.
		const writable_parameters = [
			'authorization_user',
			'password',
			'realm',
			'ha1',
			'authorization_jwt',
			'display_name',
			'register',
			'extra_headers',
		];

		for (const parameter of Object.keys(this.#configuration)) {
			if (writable_parameters.includes(parameter)) {
				Object.defineProperty(this.#configuration, parameter, {
					writable: true,
					configurable: false,
				});
			} else {
				Object.defineProperty(this.#configuration, parameter, {
					writable: false,
					configurable: false,
				});
			}
		}

		logger.debug('configuration parameters after validation:');

		const shown = this.#configuration as unknown as Record<string, unknown>;

		for (const parameter of Object.keys(this.#configuration)) {
			// Only show the user user configurable parameters.
			if (
				Object.prototype.hasOwnProperty.call(
					config.DEFAULT_CONFIGURATION,
					parameter
				)
			) {
				switch (parameter) {
					case 'uri':
					case 'registrar_server': {
						logger.debug(`- ${parameter}: ${shown[parameter]}`);
						break;
					}
					case 'password':
					case 'ha1':
					case 'authorization_jwt': {
						logger.debug(`- ${parameter}: NOT SHOWN`);
						break;
					}
					default: {
						logger.debug(`- ${parameter}: ${JSON.stringify(shown[parameter])}`);
					}
				}
			}
		}
	}

	// ==========================
	// Transport event handlers.
	// ==========================

	#onTransportConnecting(data: TransportConnectingEvent): void {
		this.emit('connecting', data);
	}

	#onTransportConnect(data: TransportConnectedEvent): void {
		if (this.#status === Status.USER_CLOSED) {
			return;
		}

		this.#status = Status.READY;

		this.emit('connected', data);

		if (this.#dynConfiguration.register) {
			this.#registrator.register();
		}
	}

	#onTransportDisconnect(data: TransportDisconnectedEvent): void {
		// Run onTransportError() on every transaction using the transport.
		for (const type of ['nict', 'ict', 'nist', 'ist'] as const) {
			const table: Record<string, Transactions.Transaction> =
				this.transactions[type];

			for (const transaction of Object.values(table)) {
				transaction.onTransportError();
			}
		}

		this.emit('disconnected', data);

		// Call registrator onTransportClosed().
		this.#registrator.onTransportClosed();

		if (this.#status !== Status.USER_CLOSED) {
			this.#status = Status.NOT_READY;
		}
	}

	#onTransportData(data: TransportDataEvent): void {
		const transport = data.transport;

		const message = Parser.parseMessage(data.message, this);

		if (!message) {
			return;
		}

		if (
			this.#status === Status.USER_CLOSED &&
			message instanceof SIPMessage.IncomingRequest
		) {
			return;
		}

		// Do some sanity check.
		if (!sanityCheck(message, this, transport)) {
			return;
		}

		if (message instanceof SIPMessage.IncomingRequest) {
			message.transport = transport;
			this.receiveRequest(message);
		} else if (message instanceof SIPMessage.IncomingResponse) {
			// Unike stated in 18.1.2, if a response does not match
			// any transaction, it is discarded here and no passed to the core
			// in order to be discarded there.

			switch (message.method) {
				case JsSIP_C.INVITE: {
					const transaction = this.transactions.ict[message.via_branch!];

					if (transaction) {
						transaction.receiveResponse(message);
					}
					break;
				}
				case JsSIP_C.ACK: {
					// Just in case ;-).
					break;
				}
				default: {
					const transaction = this.transactions.nict[message.via_branch!];

					if (transaction) {
						transaction.receiveResponse(message);
					}
					break;
				}
			}
		}
	}
}

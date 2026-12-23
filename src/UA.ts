import type { Configuration } from './Configuration.js';
import * as config from './Configuration.js';
import { Method, SIP } from './constants.js';
import type { Credentials } from './Credentials.js';
import {
	Dialog,
	DialogId,
	type DialogType,
	Status as DialogStatus,
} from './Dialog.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { ConfigurationError } from './errors.js';
import { Logger } from './Logger.js';
import { Message, type SendMessageOptions } from './Message.js';
import { Notifier, type NotifierOptions } from './Notifier.js';
import { Options, type SendOptionsOptions } from './Options.js';
import { parseMessage } from './parser.js';
import {
	type RegisteredEvent,
	Registrator,
	type UnregisteredEvent,
	type UnregisterOptions,
} from './Registrator.js';
import {
	type AnswerOptions,
	RTCSession,
	type RTCSessionEventHandlers,
	type TerminateOptions,
} from './RTCSession.js';
import { sanityCheck } from './sanityCheck.js';
import {
	type IncomingMessage,
	IncomingRequest,
	IncomingResponse,
	type OutgoingRequest,
} from './SIPMessage.js';
import type { SocketHandler, WeightedSocket } from './SocketHandler.js';
import { Subscriber, type SubscriberOptions } from './Subscriber.js';
import * as Transactions from './Transactions.js';
import {
	Transport,
	type TransportConnectedEvent,
	type TransportConnectingEvent,
	type TransportDataEvent,
	type TransportDisconnectedEvent,
} from './Transport.js';
import type { UACore } from './UACore.js';
import { URI } from './URI.js';
import { createRandomToken } from './utils.js';

const logger = new Logger('UA');

/**
 * How long stop() waits for the transactions pending at that moment, so that
 * the requests it sends (un-REGISTER, BYE, un-SUBSCRIBE) get a chance to be
 * answered before the transport goes away.
 */
const CLOSE_TIMEOUT_MS = 2000;

/**
 * State of the UA. {@link UA.status} reports it.
 */
export enum Status {
	/**
	 * Configured and not started, or stopped and started again.
	 */
	INIT = 0,
	/**
	 * The transport is connected.
	 */
	READY = 1,
	/**
	 * `stop()` was called. Incoming requests are dropped from here on.
	 */
	USER_CLOSED = 2,
	/**
	 * The configuration was refused, or the transport is down.
	 */
	NOT_READY = 3,
}

/**
 * Why a UA that is not ready got there.
 */
export enum ErrorCode {
	/**
	 * A configuration parameter was missing or invalid, so the UA was never
	 * built.
	 */
	CONFIGURATION_ERROR = 1,
	/**
	 * The transport is down.
	 */
	NETWORK_ERROR = 2,
}

/**
 * What an application configures a UA with.
 *
 * Only {@link UAConfiguration.uri} and {@link UAConfiguration.sockets} are
 * mandatory. Every other parameter falls back to the default documented on
 * it.
 *
 * @example
 * ```ts
 * const ua = new JsSIP.UA({
 *   uri: 'sip:alice@example.com',
 *   sockets: new JsSIP.WebSocketHandler('wss://sip.example.com'),
 *   password: 'secret',
 * });
 * ```
 */
export type UAConfiguration = {
	// Mandatory.
	/**
	 * Transports the UA connects through. The only mandatory parameter
	 * together with {@link UAConfiguration.uri}.
	 *
	 * @remarks
	 * - A single {@link SocketHandler}, an array of them, or an array of
	 *   {@link WeightedSocket} to give each one a preference.
	 */
	sockets: SocketHandler | SocketHandler[] | WeightedSocket[];
	/**
	 * Address of record of the UA, so its SIP address. The only mandatory
	 * parameter together with {@link UAConfiguration.sockets}.
	 */
	uri: string;
	// Who the UA is.
	/**
	 * Descriptive name shown to the called party when calling or sending
	 * messages.
	 *
	 * @defaultValue `undefined`
	 *
	 * @remarks
	 * - It must NOT be enclosed between double quotes, even if it contains
	 *   multi-byte symbols. We always enclose it.
	 */
	displayName?: string;
	/**
	 * URI to be used in the Contact header field.
	 *
	 * @defaultValue `undefined`
	 *
	 * @remarks
	 * - Its host is the one the UA announces in the `sent-by` of the Via
	 *   header field. If it is not given, both are built out of a random
	 *   `.invalid` host name.
	 */
	contactUri?: string;
	/**
	 * UUID identifying this UA instance if GRUU is used, announced in the
	 * `+sip.instance` Contact parameter.
	 *
	 * @defaultValue `undefined`
	 *
	 * @remarks
	 * - Accepted with or without the `uuid:` prefix.
	 * - A random UUID is used if it is not given.
	 */
	instanceId?: string;
	// Credentials.
	/**
	 * Username used to authenticate, if it differs from the user part of
	 * {@link UAConfiguration.uri}.
	 *
	 * @defaultValue `undefined`
	 */
	authorizationUser?: string;
	/**
	 * The plain SIP authentication password.
	 *
	 * @defaultValue `undefined`
	 *
	 * @remarks
	 * - It is deleted from memory after the first successful authentication,
	 *   the resulting {@link UAConfiguration.ha1} and
	 *   {@link UAConfiguration.realm} being stored instead.
	 */
	password?: string;
	/**
	 * SIP authentication realm.
	 *
	 * @defaultValue `undefined`
	 *
	 * @remarks
	 * - Only useful if the plain {@link UAConfiguration.password} is not
	 *   given. {@link UAConfiguration.ha1} is then required too.
	 */
	realm?: string;
	/**
	 * `HA1` hash of the credentials, for Digest authentication.
	 *
	 * @defaultValue `undefined`
	 *
	 * @remarks
	 * - When given, and the plain {@link UAConfiguration.password} is not,
	 *   {@link UAConfiguration.realm} is required too. Authentication is not
	 *   feasible otherwise.
	 */
	ha1?: string;
	/**
	 * Token used as authentication credential. Every outgoing request carries
	 * an Authorization header field with the Bearer scheme and this value.
	 *
	 * @defaultValue `undefined`
	 */
	authorizationJwt?: string;
	// Registration.
	/**
	 * Whether to register as soon as the UA starts.
	 *
	 * @defaultValue `true`
	 */
	register?: boolean;
	/**
	 * How long (in seconds) a registration lasts before the UA refreshes it.
	 *
	 * @defaultValue `600`
	 */
	registerExpires?: number;
	/**
	 * URI of the registrar. It must be a SIP URI without a user part.
	 *
	 * @defaultValue `undefined`
	 *
	 * @remarks
	 * - When not given it is taken from {@link UAConfiguration.uri} by
	 *   removing its username.
	 */
	registrarServer?: string;
	/**
	 * Trail added to the tag of the From header field of each REGISTER
	 * request, either a static string or a function returning one.
	 *
	 * @defaultValue `''`
	 */
	registerFromTagTrail?: string | (() => string);
	// Session timers, RFC 4028.
	/**
	 * Whether to run the session timers of
	 * [RFC 4028](https://datatracker.ietf.org/doc/html/rfc4028). They keep a
	 * session alive by refreshing it.
	 *
	 * @defaultValue `true`
	 */
	sessionTimers?: boolean;
	/**
	 * Request method used to refresh a session, either `UPDATE` or `INVITE`.
	 *
	 * @defaultValue `'UPDATE'`
	 */
	sessionTimersRefreshMethod?: string;
	/**
	 * Whether to force being the refresher of the session timers of outgoing
	 * calls. It adds the `refresher=uac` parameter to the Session-Expires
	 * header field of the initial INVITE.
	 *
	 * @defaultValue `false`
	 */
	sessionTimersForceRefresher?: boolean;
	// Transport.
	/**
	 * Minimum interval (in seconds) between transport reconnection attempts.
	 *
	 * @defaultValue `2`
	 */
	connectionRecoveryMinInterval?: number;
	/**
	 * Maximum interval (in seconds) between transport reconnection attempts.
	 *
	 * @defaultValue `30`
	 */
	connectionRecoveryMaxInterval?: number;
	// What the UA puts in its requests.
	/**
	 * Custom SIP header fields added to every request and response.
	 *
	 * @defaultValue `undefined`
	 */
	extraHeaders?: string[];
	/**
	 * Value of the User-Agent header field present in SIP messages. By
	 * default `JsSIP` followed by our version.
	 */
	userAgent?: string;
	/**
	 * Whether every initial request carries a Route header field with the SIP
	 * URI of the server. Some SIP outbound proxies require it.
	 *
	 * @defaultValue `false`
	 */
	usePreloadedRoute?: boolean;
	/**
	 * Time (in seconds) after which an incoming call is rejected if not
	 * answered.
	 *
	 * @defaultValue `60`
	 */
	noAnswerTimeout?: number;
};

/**
 * Options accepted by `contact.toString()`.
 */
export type UAContactOptions = {
	/**
	 * Whether to hide the identity. It uses the temporary GRUU, or
	 * `sip:anonymous@anonymous.invalid` if there is none.
	 */
	anonymous?: boolean;
	/**
	 * Whether to add the `ob` parameter of
	 * [RFC 5626](https://datatracker.ietf.org/doc/html/rfc5626). It asks the
	 * edge proxy to keep the flow open. It is left out if a GRUU is used, as
	 * that already identifies the instance.
	 */
	outbound?: boolean;
};

/**
 * The address the UA puts in the Contact header field of its requests.
 */
export type UAContact = {
	/**
	 * The address itself.
	 */
	uri: URI;
	/**
	 * Public GRUU the registrar granted, if any.
	 */
	pubGruu?: string;
	/**
	 * Temporary GRUU the registrar granted, if any.
	 */
	tempGruu?: string;
	/**
	 * The whole header field value, angle brackets included.
	 */
	toString(options?: UAContactOptions): string;
};

/**
 * Options accepted when placing a call whose target is already known, such
 * as the one a REFER asks for. {@link CallOptions} is this plus the target.
 */
export type OutgoingCallOptions = AnswerOptions & {
	/**
	 * Listeners registered before the INVITE is sent, so that no event is
	 * missed.
	 */
	eventHandlers?: Partial<RTCSessionEventHandlers>;
	/**
	 * Whether to hide the identity. The call is then sent from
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
 * Options accepted by `call()`.
 */
export type CallOptions = {
	/**
	 * Who to call.
	 */
	target: string | URI;
} & OutgoingCallOptions;

/**
 * Reported when a call comes in.
 */
export type IncomingRTCSessionEvent = {
	/**
	 * Always `'remote'`, since the remote peer placed the call.
	 */
	originator: 'remote';
	/**
	 * The session. It has been neither answered nor rejected yet.
	 */
	session: RTCSession;
	/**
	 * The INVITE that created it.
	 */
	request: IncomingRequest;
};

/**
 * Reported when a call goes out.
 */
export type OutgoingRTCSessionEvent = {
	/**
	 * Always `'local'`, since the local user placed the call.
	 */
	originator: 'local';
	/**
	 * The session, reported before its INVITE goes out.
	 */
	session: RTCSession;
	/**
	 * The INVITE about to be sent.
	 */
	request: OutgoingRequest;
};

/**
 * Reported for a call in either direction. `originator` tells the two apart.
 */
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

export type { RegisteredEvent, UnregisteredEvent };

/**
 * Reported when a MESSAGE comes in.
 */
export type IncomingMessageEvent = {
	/**
	 * Always `'remote'`, since the remote peer sent the MESSAGE.
	 */
	originator: 'remote';
	/**
	 * The message. A listener may `accept()` or `reject()` it. It is answered
	 * 200 once every listener has run without replying.
	 */
	message: Message;
	/**
	 * The MESSAGE received.
	 */
	request: IncomingRequest;
};

/**
 * Reported when a MESSAGE goes out.
 */
export type OutgoingMessageEvent = {
	/**
	 * Always `'local'`, since the local user sent the MESSAGE.
	 */
	originator: 'local';
	/**
	 * The message, reported before its MESSAGE goes out.
	 */
	message: Message;
	/**
	 * The MESSAGE about to be sent.
	 */
	request: OutgoingRequest;
};

/**
 * Reported when an OPTIONS comes in.
 */
export type IncomingOptionsEvent = {
	/**
	 * Always `'remote'`, since the remote peer sent the OPTIONS.
	 */
	originator: 'remote';
	/**
	 * The query. A listener may `accept()` or `reject()` it. It is answered
	 * 200 once every listener has run without replying.
	 */
	message: Options;
	/**
	 * The OPTIONS received.
	 */
	request: IncomingRequest;
};

/**
 * Reported when an OPTIONS goes out.
 */
export type OutgoingOptionsEvent = {
	/**
	 * Always `'local'`, since the local user sent the OPTIONS.
	 */
	originator: 'local';
	/**
	 * The query, reported before its OPTIONS goes out.
	 */
	message: Options;
	/**
	 * The OPTIONS about to be sent.
	 */
	request: OutgoingRequest;
};

/**
 * Reported for a request carrying an event package, so an out of dialog
 * NOTIFY or an incoming SUBSCRIBE.
 */
export type SipEventEvent = {
	/**
	 * Parsed Event header field of the request, so its `event` name and the
	 * `params` that follow it.
	 */
	event: unknown;
	/**
	 * The request received.
	 */
	request: IncomingRequest;
};

/**
 * The events a {@link UA} emits.
 */
export type UAEvents = {
	/**
	 * A socket is being connected, once per attempt.
	 */
	connecting: [event: ConnectingEvent];
	/**
	 * The transport is connected.
	 */
	connected: [event: ConnectedEvent];
	/**
	 * The transport is gone, whether an attempt failed or an established
	 * connection dropped. The UA keeps trying to recover it on its own.
	 */
	disconnected: [event: DisconnectEvent];
	/**
	 * The UA is registered.
	 */
	registered: [event: RegisteredEvent];
	/**
	 * An existing registration was refreshed before it ran out.
	 */
	registrationRefreshed: [event: RegisteredEvent];
	/**
	 * The binding is gone, either because `unregister()` removed it or
	 * because refreshing it failed.
	 */
	unregistered: [event: UnregisteredEvent];
	/**
	 * The UA could not register.
	 */
	registrationFailed: [event: UnregisteredEvent];
	/**
	 * The registration is about to run out.
	 *
	 * @remarks
	 * - A listener takes the refresh over: it has to call `register()`
	 *   itself, or the registration expires. Useful to fetch a token before
	 *   registering again. The UA refreshes on its own when nothing is
	 *   listening.
	 */
	registrationExpiring: [];
	/**
	 * A call was placed or received. `originator` tells the two apart.
	 */
	newRTCSession: [event: RTCSessionEvent];
	/**
	 * A MESSAGE was sent or received. `originator` tells the two apart.
	 */
	newMessage: [event: IncomingMessageEvent | OutgoingMessageEvent];
	/**
	 * An OPTIONS was sent or received. `originator` tells the two apart.
	 */
	newOptions: [event: IncomingOptionsEvent | OutgoingOptionsEvent];
	/**
	 * An out of dialog NOTIFY arrived that no subscriber is waiting for.
	 */
	sipEvent: [event: SipEventEvent];
	/**
	 * A SUBSCRIBE arrived that belongs to no notifier.
	 *
	 * @remarks
	 * - A listener accepts it by calling `notify()` with the request. Doing
	 *   nothing declines it and answers 405.
	 */
	newSubscribe: [event: SipEventEvent];
	/**
	 * @internal
	 */
	newTransaction: [event: { transaction: Transactions.Transaction }];
	/**
	 * @internal
	 */
	transactionDestroyed: [event: { transaction: Transactions.Transaction }];
};

/**
 * The user agent: the entry point of the library. It holds the transport,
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
 *   sockets: new JsSIP.WebSocketHandler('wss://sip.example.com'),
 *   password: 'secret',
 * });
 *
 * ua.on('registered', () => console.log('registered'));
 * ua.start();
 * ```
 */
export class UA extends EnhancedEventEmitter<UAEvents> implements UACore {
	// The transaction tables, indexed by transaction id.
	readonly #transactions: Transactions.TransactionRegistry = {
		nist: new Map(),
		nict: new Map(),
		ist: new Map(),
		ict: new Map(),
	};
	/**
	 * User actions outside any session or dialog, so the MESSAGE and OPTIONS
	 * requests that have not finished yet. Each one takes itself out once it
	 * is done with.
	 *
	 * @internal
	 */
	readonly applicants: Set<Message | Options> = new Set();
	readonly #configuration: Configuration;
	readonly #credentials: Credentials;
	// Values the UA derives from its configuration and keeps for itself.
	readonly #callIdPrefix = createRandomToken(5);
	readonly #hostPortParams: string;
	readonly #dialogs: Map<string, Dialog> = new Map();
	readonly #sessions: Map<string, RTCSession> = new Map();
	// Subscriber instances with a subscription sent or established.
	readonly #subscribers: Set<Subscriber> = new Set();
	readonly #notifiers: Set<Notifier> = new Set();
	readonly #transport: Transport;
	readonly #contact: UAContact;
	readonly #registrator: Registrator;
	// Whether to register as soon as the transport is up. It starts as the
	// configured `register`, and `register()` and `unregister()` are what
	// really change it. Unset until `start()` decides.
	#autoRegister?: boolean;
	#status: Status = Status.INIT;
	#closeTimer?: ReturnType<typeof setTimeout>;
	#data: unknown = {};

	constructor(configuration: UAConfiguration) {
		// Check configuration argument.
		if (!configuration) {
			throw new TypeError('Not enough arguments');
		}

		// Hide sensitive information.
		const sensitiveKeys = ['password', 'ha1', 'authorizationJwt'];

		logger.debug(
			'new() [configuration:%o]',
			Object.entries(configuration).filter(
				([key]) => !sensitiveKeys.includes(key)
			)
		);

		super();

		// Load configuration.
		try {
			const loaded = this.#loadConfig(configuration);

			this.#configuration = loaded.configuration;
			this.#credentials = loaded.credentials;
			this.#transport = this.#createTransport(loaded.sockets);
		} catch (error) {
			this.#status = Status.NOT_READY;

			throw error;
		}

		this.#handleTransport();

		this.#hostPortParams =
			this.#configuration.uri.toHostPort() + this.#configuration.uri.toParams();
		this.#contact = createContact(this.#configuration.contactUri);

		// Initialize registrator.
		this.#registrator = new Registrator(this);

		this.#handleRegistrator();
	}

	/**
	 * State of the UA.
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
	 *
	 * @internal
	 */
	get configuration(): Configuration {
		return this.#configuration;
	}

	/**
	 * What the UA authenticates with. A request sender reads it to answer a
	 * challenge, and updates it with what the challenge taught.
	 *
	 * @internal
	 */
	get credentials(): Credentials {
		return this.#credentials;
	}

	/**
	 * Random token every Call-ID the UA generates begins with, so that a
	 * request it sent can be told apart from anyone else's once it comes
	 * back.
	 *
	 * @internal
	 */
	get callIdPrefix(): string {
		return this.#callIdPrefix;
	}

	/**
	 * Host the UA announces in the `sent-by` of the Via header field. It is
	 * the host of its Contact.
	 *
	 * @internal
	 */
	get viaHost(): string {
		return this.#configuration.contactUri.host;
	}

	/**
	 * Domain filled in for a target given without one, so the address of
	 * record of the UA without its scheme and user part.
	 *
	 * @internal
	 */
	get hostPortParams(): string {
		return this.#hostPortParams;
	}

	/**
	 * The transport the UA sends and receives through.
	 *
	 * @internal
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

	/**
	 * Username used to authenticate.
	 */
	get authorizationUser(): string | undefined {
		return this.#credentials.authorizationUser;
	}

	/**
	 * Change the username used to authenticate.
	 */
	set authorizationUser(authorizationUser: string | undefined) {
		this.#credentials.authorizationUser = authorizationUser;
	}

	/**
	 * The plain SIP authentication password.
	 */
	get password(): string | undefined {
		return this.#credentials.password;
	}

	/**
	 * Replace the plain SIP authentication password.
	 */
	set password(password: string | undefined) {
		this.#credentials.password = password;
	}

	/**
	 * SIP authentication realm.
	 */
	get realm(): string | undefined {
		return this.#credentials.realm;
	}

	/**
	 * Change the SIP authentication realm.
	 */
	set realm(realm: string | undefined) {
		this.#credentials.realm = realm;
	}

	/**
	 * `HA1` hash of the credentials, for Digest authentication.
	 */
	get ha1(): string | undefined {
		return this.#credentials.ha1;
	}

	/**
	 * Set the `HA1` hash. It drops the plain {@link UA.password}.
	 */
	set ha1(ha1: string | undefined) {
		this.#credentials.ha1 = ha1;
	}

	/**
	 * Token used as authentication credential, carried in the Authorization
	 * header field of every outgoing request with the Bearer scheme.
	 */
	get authorizationJwt(): string | undefined {
		return this.#credentials.authorizationJwt;
	}

	/**
	 * Replace the token used as authentication credential.
	 */
	set authorizationJwt(authorizationJwt: string | undefined) {
		this.#credentials.authorizationJwt = authorizationJwt;
	}

	/**
	 * Descriptive name shown to the called party.
	 */
	get displayName(): string | undefined {
		return this.#configuration.displayName;
	}

	/**
	 * Change the name shown to the called party.
	 */
	set displayName(displayName: string | undefined) {
		this.#configuration.displayName = displayName;
	}

	/**
	 * Custom SIP header fields added to every request and response.
	 */
	get extraHeaders(): string[] | undefined {
		return this.#configuration.extraHeaders;
	}

	/**
	 * Replace the header fields added to every request and response.
	 */
	set extraHeaders(extraHeaders: string[] | undefined) {
		this.#configuration.extraHeaders = extraHeaders;
	}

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
			if (this.#closeTimer) {
				clearTimeout(this.#closeTimer);
				this.#closeTimer = undefined;
				this.#transport.disconnect();
			}

			// Reconnect.
			this.#status = Status.INIT;
			this.#transport.connect();
		} else if (this.#status === Status.READY) {
			logger.debug('UA is in READY status, not restarted');
		} else {
			logger.warn(
				'connection is down, Auto-Recovery system is trying to reconnect'
			);
		}

		this.#autoRegister = this.#configuration.register;
	}

	/**
	 * Register the UA, and keep the binding alive from then on.
	 */
	register(): void {
		logger.debug('register()');

		this.#autoRegister = true;
		this.#registrator.register();
	}

	/**
	 * Remove the binding the UA registered.
	 */
	unregister(options?: UnregisterOptions): void {
		logger.debug('unregister()');

		this.#autoRegister = false;
		this.#registrator.unregister(options);
	}

	/**
	 * The registrator. It holds the state of the registration.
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
	call(options: CallOptions): RTCSession {
		logger.debug('call()');

		const session = new RTCSession(this);

		this.#handleRTCSession(session);
		session.connect(options);

		return session;
	}

	/**
	 * Send a SIP MESSAGE.
	 *
	 * @throws
	 * - `TypeError` if the target is not a valid one.
	 */
	sendMessage(options: SendMessageOptions): Message {
		logger.debug('sendMessage()');

		const message = new Message(this);

		this.#handleMessage(message);
		message.send(options);

		return message;
	}

	/**
	 * Send a SIP OPTIONS.
	 *
	 * @throws
	 * - `TypeError` if the target is not a valid one.
	 */
	sendOptions(options: SendOptionsOptions): Options {
		logger.debug('sendOptions()');

		const message = new Options(this);

		this.#handleOptions(message);
		message.send(options);

		return message;
	}

	/**
	 * Subscribe to an event the peer reports. Nothing is sent until
	 * `subscribe()` is called on the result.
	 *
	 * @returns The subscriber, with no listener registered yet.
	 *
	 * @throws
	 * - `TypeError` if an option is missing or the target is not a valid
	 *   one.
	 */
	subscribe(options: SubscriberOptions): Subscriber {
		logger.debug('subscribe()');

		const subscriber = new Subscriber(this, options);

		this.#handleSubscriber(subscriber);

		return subscriber;
	}

	/**
	 * Accept a subscription the peer asked for. Nothing is sent until
	 * `start()` is called on the result.
	 *
	 * @returns The notifier, with no listener registered yet.
	 *
	 * @throws
	 * - `TypeError` if the content type is missing, or if the SUBSCRIBE does
	 *   not pass {@link Notifier.assertSubscribe}.
	 */
	notify(options: NotifierOptions): Notifier {
		logger.debug('notify()');

		const notifier = new Notifier(this, options);

		this.#handleNotifier(notifier);

		return notifier;
	}

	/**
	 * Terminate every session that has not ended yet.
	 */
	terminateSessions(options?: TerminateOptions): void {
		logger.debug('terminateSessions()');

		for (const session of this.#sessions.values()) {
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
		this.#autoRegister = undefined;

		if (this.#status === Status.USER_CLOSED) {
			logger.debug('UA already closed');

			return;
		}

		// Close registrator.
		this.#registrator.close();

		// Terminate every session.
		for (const [id, session] of this.#sessions) {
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

		// End every subscription served from here. The final NOTIFY tells the
		// subscriber, and terminating clears the expires timer, which would
		// otherwise outlive the UA.
		for (const notifier of this.#notifiers) {
			logger.debug('closing notifier');

			try {
				notifier.terminate();
			} catch (error) {}
		}

		// NOTE: Applicants are left alone. A MESSAGE or an OPTIONS in flight
		// is a single transaction, and it ends on its own with the response
		// or with its timeout. Closing it would only keep the answer from
		// the application.

		this.#status = Status.USER_CLOSED;

		// Give some time for the requests sent above to be answered.
		// #mayClose() closes as soon as they are.
		this.#closeTimer = setTimeout(() => this.#close(), CLOSE_TIMEOUT_MS);

		this.#mayClose();
	}

	/**
	 * Build the transaction an outgoing request is sent over, and hold it
	 * until it closes.
	 *
	 * @remarks
	 * - What a request sender asks for. An ACK gets a transaction that is not
	 *   a real one, and the UA does not hold it.
	 *
	 * @internal
	 */
	createClientTransaction(
		request: OutgoingRequest
	): Transactions.ClientTransaction {
		switch (request.method) {
			case Method.INVITE: {
				const transaction = new Transactions.InviteClientTransaction(
					this,
					request
				);

				this.#addTransaction(transaction);

				// Only an INVITE can be cancelled, and `cancel()` goes through
				// the transaction it was sent over.
				request.transaction = transaction;

				return transaction;
			}

			case Method.ACK: {
				return new Transactions.AckClientTransaction(this, request);
			}

			default: {
				const transaction = new Transactions.NonInviteClientTransaction(
					this,
					request
				);

				this.#addTransaction(transaction);

				return transaction;
			}
		}
	}

	/**
	 * Build the dialog the message creates, and hold it until it closes.
	 *
	 * @throws
	 * - `DialogError` if the message cannot establish a dialog.
	 *
	 * @internal
	 */
	createDialog(
		message: IncomingMessage,
		type: DialogType,
		state?: DialogStatus
	): Dialog {
		const dialog = Dialog.Create(this, message, type, state);
		const id = dialog.id.toString();

		this.#dialogs.set(id, dialog);

		dialog.once('@closed', () => {
			this.#dialogs.delete(id);
		});

		return dialog;
	}

	/**
	 * Route a message the transport received, once it has been parsed and
	 * found sane.
	 */
	#receiveMessage(data: TransportDataEvent): void {
		const transport = data.transport;

		const message = parseMessage(data.message, this);

		if (!message) {
			return;
		}

		// A stopping UA drops the requests it receives, but not an ACK: it
		// answers an INVITE of ours, and a session that hung up before it
		// arrived is holding a BYE back until it does. RFC 3261 section 15.
		if (
			this.#status === Status.USER_CLOSED &&
			message instanceof IncomingRequest &&
			message.method !== Method.ACK
		) {
			return;
		}

		// Do some sanity check.
		if (
			!sanityCheck(message, transport, {
				callIdPrefix: this.#callIdPrefix,
				transactions: this.#transactions,
			})
		) {
			return;
		}

		if (message instanceof IncomingRequest) {
			message.transport = transport;
			this.#receiveRequest(message);
		} else if (message instanceof IncomingResponse) {
			// Unike stated in 18.1.2, if a response does not match
			// any transaction, it is discarded here and no passed to the core
			// in order to be discarded there.

			switch (message.method) {
				case Method.INVITE: {
					const transaction = this.#transactions.ict.get(message.viaBranch!);

					if (transaction) {
						transaction.receiveResponse(message);
					}

					break;
				}

				case Method.ACK: {
					// Just in case ;-).
					break;
				}

				default: {
					const transaction = this.#transactions.nict.get(message.viaBranch!);

					if (transaction) {
						transaction.receiveResponse(message);
					}

					break;
				}
			}
		}
	}

	/**
	 * Take over a request the transport received.
	 */
	#receiveRequest(request: IncomingRequest): void {
		const method = request.method;

		// Check that request URI points to us.
		if (!this.#doesRuriPointToUs(request.ruri)) {
			logger.debug('Request-URI does not point to us');

			if (request.method !== Method.ACK) {
				request.replyStateless(404);
			}

			return;
		}

		// Check request URI scheme. RFC 3261 8.2.2.1.
		if (request.ruri.scheme !== SIP) {
			request.replyStateless(416);

			return;
		}

		// Check transaction.
		if (Transactions.checkTransaction(this.#transactions, request)) {
			return;
		}

		// Create the server transaction and give it to the request, so that
		// `reply()` answers through it.
		if (method === Method.INVITE) {
			const transaction = new Transactions.InviteServerTransaction(
				this,
				request
			);

			this.#addTransaction(transaction);
			request.serverTransaction = transaction;

			// RFC 3261 section 17.2.1: an INVITE is answered 100 as soon as
			// its transaction exists.
			request.reply(100);
		} else if (method !== Method.ACK && method !== Method.CANCEL) {
			const transaction = new Transactions.NonInviteServerTransaction(
				this,
				request
			);

			this.#addTransaction(transaction);
			request.serverTransaction = transaction;
		}

		// RFC3261 12.2.2
		// Requests that do not change in any way the state of a dialog may be
		// received within a dialog (for example, an OPTIONS request).
		// They are processed as if they had been received outside the dialog.
		if (method === Method.OPTIONS) {
			if (this.listeners('newOptions').length === 0) {
				request.reply(200);

				return;
			}

			const message = new Options(this);

			this.#handleOptions(message);
			message.initIncoming(request);
		} else if (method === Method.MESSAGE) {
			// Nobody reads these here. The method is supported, and the Allow
			// header field of this very response says so.
			if (this.listeners('newMessage').length === 0) {
				request.reply(480);

				return;
			}

			const message = new Message(this);

			this.#handleMessage(message);
			message.initIncoming(request);
		} else if (method === Method.SUBSCRIBE) {
			// RFC 6665 section 4.2.1: a notifier that does not support the event
			// package answers 489. An application with no listener supports
			// none. The method itself is supported, and the Allow header field
			// of this very response says so.
			if (this.listeners('newSubscribe').length === 0) {
				request.reply(489);

				return;
			}
		} else if (method === Method.INVITE) {
			// Initial INVITE. RFC 3261 section 21.4.18: we were reached and
			// there is nobody here to take the call. A proxy that forked may
			// still get an answer somewhere else.
			if (!request.toTag && this.listeners('newRTCSession').length === 0) {
				request.reply(480);

				return;
			}
		}

		let dialog;
		let session;

		// Initial Request.
		if (!request.toTag) {
			switch (method) {
				case Method.INVITE: {
					if (request.hasHeader('replaces')) {
						const replaces = request.replaces!;

						dialog = this.#findDialog(replaces);

						// The dialog the INVITE asks to replace is gone, or never
						// was. RFC 3891 section 3.
						if (dialog) {
							dialog.receiveReplaces(request);
						} else {
							request.reply(481);
						}
					} else {
						session = new RTCSession(this);

						this.#handleRTCSession(session);
						session.initIncoming(request);
					}

					break;
				}

				case Method.BYE: {
					// Out of dialog BYE received.
					request.reply(481);

					break;
				}

				case Method.CANCEL: {
					session = this.#findSession(request);

					if (session) {
						session.receiveRequest(request);
					} else {
						logger.debug('received CANCEL request for a non existent session');
					}

					break;
				}

				case Method.ACK: {
					// Absorb it.
					// ACK request without a corresponding Invite Transaction
					// and without To tag.
					break;
				}

				case Method.NOTIFY: {
					// Receive new sip event.
					this.emit('sipEvent', {
						event: request.event,
						request,
					});
					request.reply(200);

					break;
				}

				case Method.SUBSCRIBE: {
					try {
						Notifier.assertSubscribe(request);
					} catch (error) {
						logger.warn(`invalid SUBSCRIBE: ${(error as Error).message}`);

						// RFC 6665 section 8.2.1: a SUBSCRIBE no notifier can be
						// built on is malformed.
						request.reply(400);

						break;
					}

					this.emit('newSubscribe', {
						event: request.event,
						request,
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
			dialog = this.#findDialog(request);

			if (dialog) {
				dialog.receiveRequest(request);
			} else if (method === Method.NOTIFY) {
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
			} else if (method !== Method.ACK) {
				// The request carries a To tag and no dialog matches it. RFC 3261
				// section 12.2.2. An ACK is the exception, since its INVITE may
				// have created no dialog.
				request.reply(481);
			}
		}
	}

	#addTransaction(transaction: Transactions.Transaction): void {
		// Each transaction goes in the table its own `type` gives, a pairing
		// the union cannot express.
		const table = this.#transactions[transaction.type] as Map<
			string,
			Transactions.Transaction
		>;

		table.set(transaction.id, transaction);

		// Typed down to what the table needs, since the four transaction
		// classes report `@closed` through event maps of their own.
		const registrable: Transactions.RegistrableTransaction = transaction;

		registrable.on('@closed', () => {
			this.#destroyTransaction(transaction);
		});

		this.emit('newTransaction', {
			transaction,
		});
	}

	#destroyTransaction(transaction: Transactions.Transaction): void {
		const table = this.#transactions[transaction.type] as Map<
			string,
			Transactions.Transaction
		>;

		table.delete(transaction.id);

		this.emit('transactionDestroyed', {
			transaction,
		});

		this.#mayClose();
	}

	#handleTransport(): void {
		this.#transport.on('@connecting', data => {
			this.emit('connecting', data);
		});

		this.#transport.on('@connect', data => {
			if (this.#status === Status.USER_CLOSED) {
				return;
			}

			this.#status = Status.READY;

			this.emit('connected', data);

			if (this.#autoRegister) {
				this.#registrator.register();
			}
		});

		this.#transport.on('@disconnect', data => {
			// Every transaction that was using the transport is told.
			for (const type of ['nict', 'ict', 'nist', 'ist'] as const) {
				const table: ReadonlyMap<string, Transactions.Transaction> =
					this.#transactions[type];

				for (const transaction of table.values()) {
					transaction.onTransportError();
				}
			}

			this.emit('disconnected', data);

			this.#registrator.onTransportClosed();

			if (this.#status !== Status.USER_CLOSED) {
				this.#status = Status.NOT_READY;
			}
		});

		this.#transport.on('@data', data => {
			this.#receiveMessage(data);
		});
	}

	#handleRegistrator(): void {
		this.#registrator.on('@registered', data => {
			this.emit('registered', data);
		});

		this.#registrator.on('@registrationrefreshed', data => {
			this.emit('registrationRefreshed', data);
		});

		this.#registrator.on('@unregistered', data => {
			this.emit('unregistered', data);
		});

		this.#registrator.on('@registrationfailed', data => {
			this.emit('registrationFailed', data);
		});

		this.#registrator.on('@registrationexpiring', () => {
			// With nobody listening the registration is renewed here. With a
			// listener, whoever listens is the one to call register().
			if (this.listeners('registrationExpiring').length === 0) {
				this.#registrator.register();
			} else {
				this.emit('registrationExpiring');
			}
		});
	}

	#handleRTCSession(session: RTCSession): void {
		session.on('@newsession', spawned => {
			this.#handleRTCSession(spawned);
		});

		session.once('@new', data => {
			this.#sessions.set(session.id!, session);

			session.once('@closed', () => {
				this.#sessions.delete(session.id!);

				this.#mayClose();
			});

			this.emit('newRTCSession', data);
		});
	}

	#handleMessage(message: Message): void {
		message.once('@new', data => {
			this.applicants.add(message);

			message.once('@closed', () => {
				this.applicants.delete(message);
			});

			this.emit('newMessage', data as IncomingMessageEvent);
		});
	}

	#handleOptions(message: Options): void {
		message.once('@new', data => {
			this.applicants.add(message);

			message.once('@closed', () => {
				this.applicants.delete(message);
			});

			this.emit('newOptions', data as IncomingOptionsEvent);
		});
	}

	#handleSubscriber(subscriber: Subscriber): void {
		subscriber.once('@new', () => {
			this.#subscribers.add(subscriber);

			subscriber.once('@closed', () => {
				this.#subscribers.delete(subscriber);
			});
		});
	}

	#handleNotifier(notifier: Notifier): void {
		this.#notifiers.add(notifier);

		notifier.once('terminated', () => {
			this.#notifiers.delete(notifier);
		});
	}

	/**
	 * Whether the UA has anything left to wait for.
	 *
	 * Sessions are looked at besides the transactions because a session sits
	 * here with none of its own once its dialog is confirmed. Subscribers and
	 * applicants are not: each is destroyed while handling the response to its
	 * last request, a tick before the transaction that carried it.
	 *
	 * A transaction only counts while {@link Transactions.isPending} says it
	 * is still waiting for its answer. A usage with something left to send
	 * keeps itself registered instead, and the session check covers that.
	 */
	#isIdle(): boolean {
		if (this.#sessions.size !== 0) {
			return false;
		}

		for (const table of Object.values(this.#transactions)) {
			for (const transaction of table.values()) {
				if (Transactions.isPending(transaction)) {
					return false;
				}
			}
		}

		return true;
	}

	/**
	 * Ends the shutdown begun by stop().
	 */
	#close(): void {
		this.#closeTimer = undefined;
		this.#transport.disconnect();
	}

	/**
	 * Close a stopping UA as soon as what was pending is done with, instead
	 * of waiting for the whole CLOSE_TIMEOUT_MS.
	 */
	#mayClose(): void {
		// A close timer is only pending while the UA is stopping.
		if (!this.#closeTimer || !this.#isIdle()) {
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
		for (const gruu of [this.#contact.pubGruu, this.#contact.tempGruu]) {
			const uri = gruu ? URI.parse(gruu) : undefined;

			if (!uri) {
				continue;
			}

			// Compare AORs plus the 'gr' parameter. That parameter identifies
			// the instance, RFC 5627 section 3.1. Any other parameter a proxy
			// may have added on the way takes no part in the match.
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
	 * Get the session the request belongs to, if any.
	 */
	#findSession({
		callId,
		fromTag,
		toTag,
	}: {
		callId?: string;
		fromTag?: string;
		toTag?: string;
	}): RTCSession | undefined {
		// A session is registered under its Call-ID and the tag of whichever
		// side started it.
		if (!callId) {
			return undefined;
		}

		const session = (tag: string | undefined): RTCSession | undefined =>
			tag ? this.#sessions.get(`${callId}${tag}`) : undefined;

		return session(fromTag) ?? session(toTag);
	}

	/**
	 * Get the subscriber whose dialog is created by the given NOTIFY, if any.
	 *
	 * The first NOTIFY of a subscription may arrive before the 2xx response to
	 * the initial SUBSCRIBE, so there is no dialog yet. Only a subscriber still
	 * waiting for that first NOTIFY matches; any later NOTIFY is routed by
	 * `#findDialog()`.
	 *
	 * @see
	 * - [RFC 6665 section 4.1.2.4](https://datatracker.ietf.org/doc/html/rfc6665#section-4.1.2.4)
	 */
	#findEarlyNotifySubscriber({
		callId,
		toTag,
	}: {
		callId?: string;
		toTag?: string;
	}): Subscriber | undefined {
		for (const subscriber of this.#subscribers) {
			if (subscriber.matchEarlyNotify(callId, toTag)) {
				return subscriber;
			}
		}

		return undefined;
	}

	/**
	 * Get the dialog the request belongs to, if any.
	 *
	 * @remarks
	 * - Each one is optional because a message may carry no Call-ID and no
	 *   tag at all.
	 */
	#findDialog({
		callId,
		fromTag,
		toTag,
	}: {
		callId?: string;
		fromTag?: string;
		toTag?: string;
	}): Dialog | undefined {
		// `Dialog.Create()` turns down anything without all three, so a message
		// missing one belongs to no dialog and there is nothing to look up.
		if (!callId || !fromTag || !toTag) {
			return undefined;
		}

		// The two orderings are the dialog seen from either side, since a
		// request carries the tags the way its sender sees them.
		const dialog = (local: string, remote: string): Dialog | undefined =>
			this.#dialogs.get(new DialogId(callId, local, remote).toString());

		return dialog(fromTag, toTag) ?? dialog(toTag, fromTag);
	}

	#loadConfig(given: UAConfiguration): {
		configuration: Configuration;
		credentials: Credentials;
		sockets: WeightedSocket[];
	} {
		// These can throw. The sockets are checked first, so a configuration
		// missing everything is turned down for them.
		const sockets = config.loadSockets(given);
		const configuration = config.load(given);
		const credentials = config.loadCredentials(given, configuration.uri);

		logger.debug('configuration parameters after validation:');

		const shown = configuration as unknown as Record<string, unknown>;

		// Taken from the object and not written out as text, so that a
		// parameter that is renamed is reported here too.
		const parameters = Object.keys(configuration) as (keyof Configuration)[];

		for (const parameter of parameters) {
			switch (parameter) {
				case 'uri':
				case 'contactUri':
				case 'registrarServer': {
					logger.debug(`- ${parameter}: ${shown[parameter]}`);

					break;
				}

				default: {
					logger.debug(`- ${parameter}: ${JSON.stringify(shown[parameter])}`);
				}
			}
		}

		logger.debug(`- authorizationUser: ${credentials.authorizationUser}`);
		logger.debug('- password, ha1 and authorizationJwt: NOT SHOWN');

		return { configuration, credentials, sockets };
	}

	#createTransport(sockets: WeightedSocket[]): Transport {
		try {
			return new Transport(sockets, {
				// Recovery options.
				maxInterval: this.#configuration.connectionRecoveryMaxInterval,
				minInterval: this.#configuration.connectionRecoveryMinInterval,
			});
		} catch (error) {
			logger.warn(error);

			throw new ConfigurationError('sockets', sockets);
		}
	}
}

/**
 * The address the UA puts in the Contact header field of its requests. It is
 * the configured one until the registrar grants a GRUU.
 */
function createContact(uri: URI): UAContact {
	return {
		uri,
		pubGruu: undefined,
		tempGruu: undefined,
		toString(options: UAContactOptions = {}) {
			const { anonymous, outbound } = options;
			let contact = '<';

			if (anonymous) {
				contact +=
					this.tempGruu || 'sip:anonymous@anonymous.invalid;transport=ws';
			} else {
				contact += this.pubGruu || this.uri.toString();
			}

			if (outbound && (anonymous ? !this.tempGruu : !this.pubGruu)) {
				contact += ';ob';
			}

			contact += '>';

			return contact;
		},
	};
}

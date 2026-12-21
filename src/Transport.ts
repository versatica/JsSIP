import {
	CONNECTION_RECOVERY_MAX_INTERVAL_SEC,
	CONNECTION_RECOVERY_MIN_INTERVAL_SEC,
} from './constants.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { Logger } from './Logger.js';
import {
	isSocketHandler,
	type SocketDisconnectedEvent,
	type SocketHandler,
	type WeightedSocket,
} from './SocketHandler.js';

const logger = new Logger('Transport');

/**
 * Transport states.
 */
enum Status {
	CONNECTED = 0,
	CONNECTING = 1,
	DISCONNECTED = 2,
}

/**
 * State of each socket of the collection.
 */
enum SocketStatus {
	READY = 0,
	ERROR = 1,
}

/**
 * Shortest and longest gap between two recovery attempts.
 */
const DEFAULT_RECOVERY_OPTIONS: RecoveryOptions = {
	minInterval: CONNECTION_RECOVERY_MIN_INTERVAL_SEC,
	maxInterval: CONNECTION_RECOVERY_MAX_INTERVAL_SEC,
};

export type RecoveryOptions = {
	minInterval: number;
	maxInterval: number;
};

/**
 * A socket of the collection, along with its weight and current status.
 */
export type TransportSocket = {
	socket: SocketHandler;
	weight: number;
	status: SocketStatus;
};

export type TransportConnectingEvent = {
	socket: SocketHandler;
	attempts: number;
};

/**
 * `socket` holds the `Transport` itself, not the underlying socket.
 */
export type TransportConnectedEvent = {
	socket: Transport;
};

export type TransportDisconnectedEvent = {
	socket: SocketHandler;
	error: boolean;
	code?: number;
	reason?: string;
};

export type TransportDataEvent = {
	transport: Transport;
	message: string;
};

/**
 * What a transport reports to the UA that owns it.
 */
export type TransportEvents = {
	// Private events.
	'@connecting': [event: TransportConnectingEvent];
	'@connect': [event: TransportConnectedEvent];
	'@disconnect': [event: TransportDisconnectedEvent];
	'@data': [event: TransportDataEvent];
};

/**
 * Manages the {@link SocketHandler} instances the UA is configured with and recovers
 * the transport if the one in use goes down, falling back to the others by
 * weight.
 */
export class Transport extends EnhancedEventEmitter<TransportEvents> {
	#status: Status;
	// Current socket.
	#socket: SocketHandler;
	// Socket collection.
	readonly #sockets: TransportSocket[] = [];
	readonly #recoveryOptions: RecoveryOptions;
	#recoverAttempts = 0;
	#recoveryTimer?: ReturnType<typeof setTimeout>;
	#closeRequested = false;
	readonly #textDecoder?: TextDecoder;

	constructor(
		sockets: WeightedSocket | WeightedSocket[],
		recoveryOptions: RecoveryOptions = DEFAULT_RECOVERY_OPTIONS
	) {
		super();

		logger.debug('new()');

		this.#status = Status.DISCONNECTED;
		this.#recoveryOptions = recoveryOptions;

		// It seems that TextDecoder is not available in some versions of React-Native.
		// See https://github.com/versatica/JsSIP/issues/695
		try {
			this.#textDecoder = new TextDecoder('utf8');
		} catch (error) {
			logger.warn(`cannot use TextDecoder: ${error}`);
		}

		if (typeof sockets === 'undefined') {
			throw new TypeError("Invalid argument. undefined 'sockets' argument");
		}

		if (!(sockets instanceof Array)) {
			sockets = [sockets];
		}

		sockets.forEach(socket => {
			if (!isSocketHandler(socket.socket)) {
				throw new TypeError(
					"Invalid argument. invalid 'JsSIP.SocketHandler' instance"
				);
			}

			if (socket.weight && !Number(socket.weight)) {
				throw new TypeError(
					"Invalid argument. 'weight' attribute is not a number"
				);
			}

			this.#sockets.push({
				socket: socket.socket,
				weight: socket.weight ?? 0,
				status: SocketStatus.READY,
			});
		});

		// Get the socket with higher weight.
		this.#socket = this.#getSocket();
	}

	/**
	 * Instance Methods
	 */

	get viaTransport(): string {
		return this.#socket.viaTransport;
	}

	get url(): string {
		return this.#socket.url;
	}

	get sipUri(): string {
		return this.#socket.sipUri;
	}

	get sockets(): TransportSocket[] {
		return this.#sockets;
	}

	get recoveryOptions(): RecoveryOptions {
		return this.#recoveryOptions;
	}

	connect(): void {
		logger.debug('connect()');

		if (this.isConnected()) {
			logger.debug('Transport is already connected');

			return;
		} else if (this.isConnecting()) {
			logger.debug('Transport is connecting');

			return;
		}

		this.#closeRequested = false;
		this.#status = Status.CONNECTING;
		this.emit('@connecting', {
			socket: this.#socket,
			attempts: this.#recoverAttempts,
		});

		if (!this.#closeRequested) {
			this.#listen();
			this.#socket.connect();
		}

		return;
	}

	disconnect(): void {
		logger.debug('close()');

		this.#closeRequested = true;
		this.#recoverAttempts = 0;
		this.#status = Status.DISCONNECTED;

		// Clear recoveryTimer.
		if (this.#recoveryTimer) {
			clearTimeout(this.#recoveryTimer);
			this.#recoveryTimer = undefined;
		}

		this.#stopListening();
		this.#socket.disconnect();
		this.emit('@disconnect', {
			socket: this.#socket,
			error: false,
		});
	}

	send(data: { toString(): string }): boolean {
		logger.debug('send()');

		if (!this.isConnected()) {
			logger.warn('unable to send message, transport is not connected');

			return false;
		}

		const message = data.toString();

		logger.debug(`sending message:\n\n${message}\n`);

		return this.#socket.send(message);
	}

	isConnected(): boolean {
		return this.#status === Status.CONNECTED;
	}

	isConnecting(): boolean {
		return this.#status === Status.CONNECTING;
	}

	/**
	 * Private API.
	 */

	/**
	 * Listen to the socket in use.
	 */
	#listen(): void {
		this.#stopListening();

		this.#socket.on('connect', this.#onConnect);
		this.#socket.on('disconnect', this.#onDisconnect);
		this.#socket.on('data', this.#onData);
	}

	/**
	 * Leave every socket alone. A socket of the application only reports to
	 * us while we are using it.
	 */
	#stopListening(): void {
		for (const { socket } of this.#sockets) {
			socket.off('connect', this.#onConnect);
			socket.off('disconnect', this.#onDisconnect);
			socket.off('data', this.#onData);
		}
	}

	#reconnect(): void {
		this.#recoverAttempts += 1;

		let k = Math.floor(Math.random() * Math.pow(2, this.#recoverAttempts) + 1);

		if (k < this.#recoveryOptions.minInterval) {
			k = this.#recoveryOptions.minInterval;
		} else if (k > this.#recoveryOptions.maxInterval) {
			k = this.#recoveryOptions.maxInterval;
		}

		logger.debug(
			`reconnection attempt: ${this.#recoverAttempts}. next connection attempt in ${k} seconds`
		);

		this.#recoveryTimer = setTimeout(() => {
			if (
				!this.#closeRequested &&
				!(this.isConnected() || this.isConnecting())
			) {
				// Get the next available socket with higher weight.
				this.#socket = this.#getSocket();

				// Connect the socket.
				this.connect();
			}
		}, k * 1000);
	}

	/**
	 * get the next available socket with higher weight
	 */
	#getSocket(): SocketHandler {
		let candidates: TransportSocket[] = [];

		this.#sockets.forEach(socket => {
			if (socket.status === SocketStatus.ERROR) {
				return; // continue the array iteration
			} else if (candidates.length === 0) {
				candidates.push(socket);
			} else if (socket.weight > candidates[0]!.weight) {
				candidates = [socket];
			} else if (socket.weight === candidates[0]!.weight) {
				candidates.push(socket);
			}
		});

		if (candidates.length === 0) {
			// All sockets have failed. reset sockets status.
			this.#sockets.forEach(socket => {
				socket.status = SocketStatus.READY;
			});

			// Get next available socket.
			return this.#getSocket();
		}

		const idx = Math.floor(Math.random() * candidates.length);

		return candidates[idx]!.socket;
	}

	/**
	 * What the socket in use reports. Arrow fields on purpose.
	 */

	readonly #onConnect = (): void => {
		this.#recoverAttempts = 0;
		this.#status = Status.CONNECTED;

		// Clear recoveryTimer.
		if (this.#recoveryTimer) {
			clearTimeout(this.#recoveryTimer);
			this.#recoveryTimer = undefined;
		}

		this.emit('@connect', { socket: this });
	};
	readonly #onDisconnect = ({
		error,
		code,
		reason,
	}: SocketDisconnectedEvent): void => {
		this.#status = Status.DISCONNECTED;
		this.emit('@disconnect', {
			socket: this.#socket,
			error,
			code,
			reason,
		});

		if (this.#closeRequested) {
			return;
		}

		// Update socket status.
		else {
			this.#sockets.forEach(socket => {
				if (this.#socket === socket.socket) {
					socket.status = SocketStatus.ERROR;
				}
			});
		}

		this.#reconnect();
	};
	readonly #onData = (data: string | ArrayBuffer): void => {
		// CRLF Keep Alive request from server, reply.
		if (data === '\r\n\r\n') {
			logger.debug('received message with double-CRLF Keep Alive request');

			try {
				// Reply with single CRLF.
				this.#socket.send('\r\n');
			} catch (error) {
				logger.warn(`error sending Keep Alive response: ${error}`);
			}

			return;
		}

		// CRLF Keep Alive response from server, ignore it.
		if (data === '\r\n') {
			logger.debug('received message with CRLF Keep Alive response');

			return;
		}

		let message: string;

		// Binary message.
		if (typeof data !== 'string') {
			try {
				if (this.#textDecoder) {
					message = this.#textDecoder.decode(data);
				} else {
					message = String.fromCharCode.apply(
						null,
						Array.from(new Uint8Array(data))
					);
				}
			} catch (error) {
				logger.debug(
					`received binary message failed to be converted into string: ${error}`
				);

				return;
			}

			logger.debug(`received binary message:\n\n${message}\n`);
		}

		// Text message.
		else {
			message = data;

			logger.debug(`received text message:\n\n${message}\n`);
		}

		this.emit('@data', { transport: this, message });
	};
}

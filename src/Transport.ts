import {
	CONNECTION_RECOVERY_MAX_INTERVAL_SEC,
	CONNECTION_RECOVERY_MIN_INTERVAL_SEC,
} from './Constants';
import { EnhancedEventEmitter } from './enhancedEvents';
import { Logger } from './Logger';
import { isSocket, type Socket, type WeightedSocket } from './Socket';
import { noop } from './Utils';

const logger = new Logger('Transport');

/**
 * Constants
 */
const C = {
	// Transport status.
	STATUS_CONNECTED: 0,
	STATUS_CONNECTING: 1,
	STATUS_DISCONNECTED: 2,

	// Socket status.
	SOCKET_STATUS_READY: 0,
	SOCKET_STATUS_ERROR: 1,

	// Recovery options.
	recovery_options: {
		// minimum interval in seconds between recover attempts.
		min_interval: CONNECTION_RECOVERY_MIN_INTERVAL_SEC,
		// maximum interval in seconds between recover attempts.
		max_interval: CONNECTION_RECOVERY_MAX_INTERVAL_SEC,
	},
};

export type RecoveryOptions = {
	min_interval: number;
	max_interval: number;
};

/**
 * A socket of the collection, along with its weight and current status.
 */
export type TransportSocket = {
	socket: Socket;
	weight: number;
	status: number;
};

export type TransportConnectingEvent = {
	socket: Socket;
	attempts: number;
};

/**
 * `socket` holds the `Transport` itself, not the underlying socket.
 */
export type TransportConnectedEvent = {
	socket: Transport;
};

export type TransportDisconnectedEvent = {
	socket: Socket;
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
 * Manages the {@link Socket} instances the UA is configured with and recovers
 * the transport when the one in use goes down, falling back to the others by
 * weight.
 */
export class Transport extends EnhancedEventEmitter<TransportEvents> {
	#status: number;
	// Current socket.
	#socket: Socket;
	// Socket collection.
	#sockets: TransportSocket[] = [];
	#recoveryOptions: RecoveryOptions;
	#recoverAttempts = 0;
	#recoveryTimer?: ReturnType<typeof setTimeout>;
	#closeRequested = false;
	#textDecoder?: TextDecoder;

	constructor(
		sockets: WeightedSocket | WeightedSocket[],
		recovery_options: RecoveryOptions = C.recovery_options
	) {
		super();

		logger.debug('new()');

		this.#status = C.STATUS_DISCONNECTED;
		this.#recoveryOptions = recovery_options;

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
			if (!isSocket(socket.socket)) {
				throw new TypeError(
					"Invalid argument. invalid 'JsSIP.Socket' instance"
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
				status: C.SOCKET_STATUS_READY,
			});
		});

		// Get the socket with higher weight.
		this.#socket = this.#getSocket();
	}

	/**
	 * Instance Methods
	 */

	get via_transport(): string {
		return this.#socket.via_transport;
	}

	get url(): string {
		return this.#socket.url;
	}

	get sip_uri(): string {
		return this.#socket.sip_uri;
	}

	get sockets(): TransportSocket[] {
		return this.#sockets;
	}

	get recovery_options(): RecoveryOptions {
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
		this.#status = C.STATUS_CONNECTING;
		this.emit('@connecting', {
			socket: this.#socket,
			attempts: this.#recoverAttempts,
		});

		if (!this.#closeRequested) {
			// Bind socket event callbacks.
			this.#socket.onconnect = this.#onConnect.bind(this);
			this.#socket.ondisconnect = this.#onDisconnect.bind(this);
			this.#socket.ondata = this.#onData.bind(this);

			this.#socket.connect();
		}

		return;
	}

	disconnect(): void {
		logger.debug('close()');

		this.#closeRequested = true;
		this.#recoverAttempts = 0;
		this.#status = C.STATUS_DISCONNECTED;

		// Clear recovery_timer.
		if (this.#recoveryTimer) {
			clearTimeout(this.#recoveryTimer);
			this.#recoveryTimer = undefined;
		}

		// Unbind socket event callbacks.
		this.#socket.onconnect = noop;
		this.#socket.ondisconnect = noop;
		this.#socket.ondata = noop;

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
		return this.#status === C.STATUS_CONNECTED;
	}

	isConnecting(): boolean {
		return this.#status === C.STATUS_CONNECTING;
	}

	/**
	 * Private API.
	 */

	#reconnect(): void {
		this.#recoverAttempts += 1;

		let k = Math.floor(Math.random() * Math.pow(2, this.#recoverAttempts) + 1);

		if (k < this.#recoveryOptions.min_interval) {
			k = this.#recoveryOptions.min_interval;
		} else if (k > this.#recoveryOptions.max_interval) {
			k = this.#recoveryOptions.max_interval;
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
	#getSocket(): Socket {
		let candidates: TransportSocket[] = [];

		this.#sockets.forEach(socket => {
			if (socket.status === C.SOCKET_STATUS_ERROR) {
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
				socket.status = C.SOCKET_STATUS_READY;
			});

			// Get next available socket.
			return this.#getSocket();
		}

		const idx = Math.floor(Math.random() * candidates.length);

		return candidates[idx]!.socket;
	}

	/**
	 * Socket Event Handlers
	 */

	#onConnect(): void {
		this.#recoverAttempts = 0;
		this.#status = C.STATUS_CONNECTED;

		// Clear recovery_timer.
		if (this.#recoveryTimer) {
			clearTimeout(this.#recoveryTimer);
			this.#recoveryTimer = undefined;
		}

		this.emit('@connect', { socket: this });
	}

	#onDisconnect(error: boolean, code?: number, reason?: string): void {
		this.#status = C.STATUS_DISCONNECTED;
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
					socket.status = C.SOCKET_STATUS_ERROR;
				}
			});
		}

		this.#reconnect();
	}

	#onData(data: string | ArrayBuffer): void {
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
	}
}

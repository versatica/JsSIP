/**
 * The {@link Socket} implementation the library ships with.
 *
 * @module WebSocketInterface
 */

import * as Grammar from './Grammar';
import { Logger } from './Logger';
import type { Socket } from './Socket';

const logger = new Logger('WebSocketInterface');

/**
 * Built-in {@link Socket} implementation for browser environments, as defined
 * by [RFC 7118](https://datatracker.ietf.org/doc/html/rfc7118).
 *
 * @remarks
 * - The underlying WebSocket is negotiated with the `sip` subprotocol, so the
 *   server must support it.
 *
 * @example
 * ```ts
 * const socket = new JsSIP.WebSocketInterface('wss://sip.example.com');
 * const ua = new JsSIP.UA({ sockets: socket, uri: 'sip:alice@example.com' });
 *
 * ua.start();
 * ```
 */
export class WebSocketInterface implements Socket {
	#url: string;
	#sipUri: string;
	#viaTransport: string;
	#ws?: WebSocket;

	/**
	 * Called once the WebSocket is open.
	 *
	 * @remarks
	 * - Assigned by the library. The application must not call it.
	 */
	declare onconnect: () => void;

	/**
	 * Called once the WebSocket is closed, cleanly or not.
	 *
	 * @remarks
	 * - Assigned by the library. The application must not call it.
	 */
	declare ondisconnect: (
		error: boolean,
		code?: number,
		reason?: string
	) => void;

	/**
	 * Called for every message received over the WebSocket.
	 *
	 * @remarks
	 * - Assigned by the library. The application must not call it.
	 */
	declare ondata: (data: string | ArrayBuffer) => void;

	/**
	 * @param url - WebSocket URI of the SIP server, whose scheme must be `ws`
	 *   or `wss`.
	 *
	 * @throws
	 * - `TypeError` if the URI is malformed or its scheme is neither `ws` nor
	 *   `wss`.
	 *
	 * @example
	 * ```ts
	 * const socket = new JsSIP.WebSocketInterface('wss://sip.example.com:8443/ws');
	 * ```
	 */
	constructor(url: string) {
		logger.debug('new() [url:"%s"]', url);

		this.#url = url;
		this.#ws = undefined;

		const parsedUrl = Grammar.parse(url, 'absoluteURI');

		if (parsedUrl === -1) {
			logger.warn(`invalid WebSocket URI: ${url}`);

			throw new TypeError(`Invalid argument: ${url}`);
		} else if (parsedUrl.scheme !== 'wss' && parsedUrl.scheme !== 'ws') {
			logger.warn(`invalid WebSocket URI scheme: ${parsedUrl.scheme}`);

			throw new TypeError(`Invalid argument: ${url}`);
		} else {
			this.#sipUri = `sip:${parsedUrl.host}${parsedUrl.port ? `:${parsedUrl.port}` : ''};transport=ws`;
			this.#viaTransport = parsedUrl.scheme.toUpperCase();
		}
	}

	/**
	 * The transport announced in the Via header field of outgoing requests,
	 * derived from the scheme of the given URI. Always uppercase.
	 *
	 * @example
	 * ```ts
	 * socket.via_transport; // 'WSS'
	 * ```
	 */
	get via_transport(): string {
		return this.#viaTransport;
	}

	set via_transport(value: string) {
		this.#viaTransport = value.toUpperCase();
	}

	/**
	 * The SIP URI of the server, derived from the host and port of the given
	 * WebSocket URI.
	 *
	 * @example
	 * ```ts
	 * socket.sip_uri; // 'sip:sip.example.com:8443;transport=ws'
	 * ```
	 */
	get sip_uri(): string {
		return this.#sipUri;
	}

	/**
	 * The WebSocket URI given to the constructor.
	 */
	get url(): string {
		return this.#url;
	}

	/**
	 * Open the WebSocket.
	 *
	 * @remarks
	 * - Does nothing if it is already open or opening.
	 */
	connect(): void {
		logger.debug('connect()');

		if (this.isConnected()) {
			logger.debug(`WebSocket ${this.#url} is already connected`);

			return;
		} else if (this.isConnecting()) {
			logger.debug(`WebSocket ${this.#url} is connecting`);

			return;
		}

		if (this.#ws) {
			this.disconnect();
		}

		logger.debug(`connecting to WebSocket ${this.#url}`);

		try {
			this.#ws = new WebSocket(this.#url, 'sip');

			this.#ws.binaryType = 'arraybuffer';

			this.#ws.onopen = this.#onOpen.bind(this);
			this.#ws.onclose = this.#onClose.bind(this);
			this.#ws.onmessage = this.#onMessage.bind(this);
			this.#ws.onerror = this.#onError.bind(this);
		} catch (error) {
			this.#onError(error);
		}
	}

	/**
	 * Close the WebSocket.
	 *
	 * @remarks
	 * - Does nothing if there is none open.
	 */
	disconnect(): void {
		logger.debug('disconnect()');

		if (this.#ws) {
			// Unbind websocket event callbacks.
			this.#ws.onopen = () => {};

			this.#ws.onclose = () => {};

			this.#ws.onmessage = () => {};

			this.#ws.onerror = () => {};

			this.#ws.close();
			this.#ws = undefined;
		}
	}

	/**
	 * Send a SIP message over the WebSocket.
	 *
	 * @returns Whether the message was handed to the WebSocket, so `false` if
	 *   it is not open.
	 */
	send(message: string | ArrayBufferLike | Blob | ArrayBufferView): boolean {
		logger.debug('send()');

		if (this.#ws && this.isConnected()) {
			this.#ws.send(message);

			return true;
		} else {
			logger.warn('unable to send message, WebSocket is not open');

			return false;
		}
	}

	/**
	 * Whether the WebSocket is open.
	 */
	isConnected(): boolean {
		return this.#ws !== undefined && this.#ws.readyState === this.#ws.OPEN;
	}

	/**
	 * Whether the WebSocket is still opening.
	 */
	isConnecting(): boolean {
		return (
			this.#ws !== undefined && this.#ws.readyState === this.#ws.CONNECTING
		);
	}

	// WebSocket event handlers.

	#onOpen(): void {
		logger.debug(`WebSocket ${this.#url} connected`);

		this.onconnect();
	}

	#onClose({ wasClean, code, reason }: CloseEvent): void {
		logger.debug(`WebSocket ${this.#url} closed`);

		if (wasClean === false) {
			logger.debug('WebSocket abrupt disconnection');
		}

		this.ondisconnect(!wasClean, code, reason);
	}

	#onMessage({ data }: MessageEvent): void {
		logger.debug('received WebSocket message');

		this.ondata(data);
	}

	#onError(e: unknown): void {
		logger.warn(`WebSocket ${this.#url} error: `, e);
	}
}

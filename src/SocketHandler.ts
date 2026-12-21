/**
 * The interface an application implements to give us a transport.
 *
 * @module SocketHandler
 */

import * as grammar from './grammar.js';
import { Logger } from './Logger.js';
import { isFunction, isString } from './utils.js';

const logger = new Logger('SocketHandler');

/**
 * Abstracts us from the mechanism used to send and receive SIP traffic.
 *
 * Implementations must follow this interface in order to get us working with
 * the underlying transport mechanism, and are given to the UA in its `sockets`
 * configuration parameter.
 *
 * @remarks
 * - {@link WebSocketHandler} is the implementation shipped for browser
 *   environments.
 *
 * @example
 * ```ts
 * const socket = new JsSIP.WebSocketHandler('wss://sip.example.com');
 * const ua = new JsSIP.UA({ sockets: socket, uri: 'sip:alice@example.com' });
 * ```
 */
export interface SocketHandler {
	/**
	 * URI of the remote peer, as given to the implementation. Only used for
	 * logging.
	 */
	readonly url: string;
	/**
	 * SIP URI of the socket, such as `sip:sip.example.com:443;transport=ws`.
	 * It builds the Route header field of outgoing requests if the UA is
	 * configured with a preloaded route.
	 */
	readonly sipUri: string;
	/**
	 * Transport protocol to announce in the Via header field of outgoing
	 * requests (for example `WSS`).
	 */
	viaTransport: string;

	/**
	 * Called by us when the socket is needed for sending and receiving data.
	 *
	 * @remarks
	 * - Call {@link SocketHandler.onconnect} as soon as the socket is ready.
	 *   Call {@link SocketHandler.ondisconnect} if it cannot connect or is not
	 *   usable.
	 */
	connect(): void;

	/**
	 * Called by us when the socket is no longer needed for now.
	 *
	 * @remarks
	 * - Event handlers called after this one are ignored.
	 */
	disconnect(): void;

	/**
	 * Called by us when the given data needs to be sent.
	 *
	 * @remarks
	 * - We only ever send a string. The other types are the ones `WebSocket`
	 *   accepts, so a `WebSocket` can be a socket handler on its own.
	 *
	 * @returns `true` if the data was successfully sent, `false` otherwise.
	 */
	send(message: string | BufferSource | Blob): boolean;

	/**
	 * Whether the transport is up and able to send.
	 */
	isConnected(): boolean;

	/**
	 * Whether the transport is in the middle of connecting.
	 */
	isConnecting(): boolean;

	/**
	 * Must be called when the socket becomes usable for sending and receiving
	 * data, after {@link SocketHandler.connect} was called or an unsolicited
	 * disconnection occurred.
	 *
	 * @remarks
	 * - Assigned by us. The application must not call it.
	 */
	onconnect(): void;

	/**
	 * Must be called when the socket becomes unusable for sending or receiving
	 * data.
	 *
	 * @param error - Whether the socket disconnected due to an error.
	 * @param code - Socket disconnection code, if any.
	 * @param reason - Socket disconnection reason, if any.
	 *
	 * @remarks
	 * - Assigned by us. The application must not call it.
	 */
	ondisconnect(error: boolean, code?: number, reason?: string): void;

	/**
	 * Must be called when there is a full SIP message to be processed by the
	 * library.
	 *
	 * @remarks
	 * - Assigned by us. The application must not call it.
	 */
	ondata(data: string | ArrayBuffer): void;
}

/**
 * A {@link SocketHandler} together with the preference the UA gives it.
 *
 * @remarks
 * - The `sockets` configuration parameter takes several of them to run
 *   several transports. The UA falls back to another one if a connection
 *   attempt fails.
 */
export interface WeightedSocket {
	/**
	 * The socket itself.
	 */
	socket: SocketHandler;
	/**
	 * How much the UA prefers this socket over the others. The highest weight
	 * is tried first and sockets of equal weight are tried in random order.
	 *
	 * @defaultValue 0
	 */
	weight?: number;
}

/**
 * Whether the given value implements {@link SocketHandler}.
 *
 * @param socket - The value to check.
 *
 * @returns Whether it can be given to the UA as a socket.
 *
 * @internal
 */
export const isSocketHandler = (socket: unknown): socket is SocketHandler => {
	// Ignore if an array is given.
	if (Array.isArray(socket)) {
		return false;
	}

	if (typeof socket === 'undefined') {
		logger.warn('undefined JsSIP.SocketHandler instance');

		return false;
	}

	const candidate = socket as Partial<SocketHandler> & Record<string, unknown>;

	// Check Properties.
	try {
		if (!isString(candidate.url)) {
			logger.warn('missing or invalid JsSIP.SocketHandler url property');

			throw new Error('Missing or invalid JsSIP.SocketHandler url property');
		}

		if (!isString(candidate.viaTransport)) {
			logger.warn(
				'missing or invalid JsSIP.SocketHandler viaTransport property'
			);

			throw new Error(
				'Missing or invalid JsSIP.SocketHandler viaTransport property'
			);
		}

		if (grammar.parse(candidate.sipUri!, 'SIP_URI') === -1) {
			logger.warn('missing or invalid JsSIP.SocketHandler sipUri property');

			throw new Error('missing or invalid JsSIP.SocketHandler sipUri property');
		}
	} catch (error) {
		return false;
	}

	// Check Methods.
	try {
		['connect', 'disconnect', 'send'].forEach(method => {
			if (!isFunction(candidate[method])) {
				logger.warn(`missing or invalid JsSIP.SocketHandler method: ${method}`);

				throw new Error(
					`Missing or invalid JsSIP.SocketHandler method: ${method}`
				);
			}
		});
	} catch (error) {
		return false;
	}

	return true;
};

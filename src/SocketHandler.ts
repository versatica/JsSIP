/**
 * The interface an application implements to give us a transport.
 *
 * @module SocketHandler
 */

import * as grammar from './grammar';
import { Logger } from './Logger';
import { isFunction, isString } from './utils';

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
	 * SIP URI of the socket, used to build the Route header field of outgoing
	 * requests when the UA is configured with a preloaded route (for example
	 * `sip:sip.example.com:443;transport=ws`).
	 */
	readonly sip_uri: string;
	/**
	 * Transport protocol to announce in the Via header field of outgoing
	 * requests (for example `WSS`).
	 */
	via_transport: string;

	/**
	 * Called by us when the socket availability for sending and
	 * receiving data is required.
	 *
	 * @remarks
	 * - {@link SocketHandler.onconnect} must be called as soon as the socket is ready,
	 *   or {@link SocketHandler.ondisconnect} if it fails to connect or is not usable.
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
	 * - We only ever send a string. The rest is what `WebSocket`
	 *   takes, so that a socket can be one.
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
 * A {@link SocketHandler} together with the preference the UA gives it. Accepted in
 * the `sockets` configuration parameter to run several transports, so that the
 * UA falls back to another one when a connection attempt fails.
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

		if (!isString(candidate.via_transport)) {
			logger.warn(
				'missing or invalid JsSIP.SocketHandler via_transport property'
			);

			throw new Error(
				'Missing or invalid JsSIP.SocketHandler via_transport property'
			);
		}

		if (grammar.parse(candidate.sip_uri!, 'SIP_URI') === -1) {
			logger.warn('missing or invalid JsSIP.SocketHandler sip_uri property');

			throw new Error(
				'missing or invalid JsSIP.SocketHandler sip_uri property'
			);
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

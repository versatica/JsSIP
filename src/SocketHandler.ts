/**
 * The interface an application implements to give us a transport.
 *
 * @module SocketHandler
 */

import type { EnhancedEventEmitter } from './enhancedEvents.js';
import * as grammar from './grammar.js';
import { Logger } from './Logger.js';
import { isFunction, isString } from './utils.js';

const logger = new Logger('SocketHandler');

/**
 * Reported when the socket goes down.
 */
export type SocketDisconnectedEvent = {
	/**
	 * Whether an error took the socket down.
	 */
	error: boolean;
	/**
	 * Code the socket closed with, if it gave one.
	 */
	code?: number;
	/**
	 * Reason the socket closed with, if it gave one.
	 */
	reason?: string;
};

/**
 * What a socket handler reports to us.
 */
export type SocketHandlerEvents = {
	/**
	 * The socket can send and receive data. Report it once
	 * {@link SocketHandler.connect} has got the socket up.
	 */
	connect: [];
	/**
	 * The socket can no longer send or receive. Report it if it goes down on
	 * its own, and if {@link SocketHandler.connect} cannot get it up.
	 */
	disconnect: [event: SocketDisconnectedEvent];
	/**
	 * A full SIP message arrived.
	 */
	data: [data: string | ArrayBuffer];
};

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
 * - A handler reports what the socket is doing through the events of
 *   {@link SocketHandlerEvents}, so it is an event emitter. One written by
 *   the application extends the `EnhancedEventEmitter` of the
 *   `jssip/enhancedEvents` module, as {@link WebSocketHandler} does. It
 *   carries the API of the `EventEmitter` of Node, with the events of the
 *   handler typed.
 *
 * @example
 * ```ts
 * const socket = new JsSIP.WebSocketHandler('wss://sip.example.com');
 * const ua = new JsSIP.UA({ sockets: socket, uri: 'sip:alice@example.com' });
 * ```
 */
export interface SocketHandler extends EnhancedEventEmitter<SocketHandlerEvents> {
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
	 * - Report `connect` as soon as the socket is ready, and `disconnect` if
	 *   it cannot be got up.
	 */
	connect(): void;

	/**
	 * Called by us when the socket is no longer needed for now.
	 *
	 * @remarks
	 * - Anything reported after this one is ignored.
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
	 * @remarks
	 * - Give `0` to every socket to express no preference, or pass the sockets
	 *   bare rather than in this form.
	 */
	weight: number;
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
		['connect', 'disconnect', 'send', 'on'].forEach(method => {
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

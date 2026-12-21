// NOTE: An application installs the library and imports it as
// `jssip/enhancedEvents`. The example is inside the repository, so it reaches
// the sources directly.
import { EnhancedEventEmitter } from '../../src/enhancedEvents';
import type {
	SocketHandler,
	SocketHandlerEvents,
} from '../../src/SocketHandler';

/**
 * A {@link SocketHandler} that hands every message it is given to another one of its
 * kind, so that two UAs in the same page talk to each other with no server in
 * between.
 *
 * @remarks
 * - A socket handler reports what the socket is doing through events, so it
 *   is an event emitter.
 */
export class LoopbackSocket
	extends EnhancedEventEmitter<SocketHandlerEvents>
	implements SocketHandler
{
	viaTransport = 'WS';
	/** The socket at the other end of the cable. */
	peer?: LoopbackSocket;
	#connected = false;

	constructor(
		readonly url: string,
		readonly sipUri: string
	) {
		super();
	}

	connect(): void {
		setTimeout(() => {
			this.#connected = true;
			this.emit('connect');
		});
	}

	disconnect(): void {
		setTimeout(() => {
			this.#connected = false;
			this.emit('disconnect', { error: false });
		});
	}

	send(message: string | BufferSource | Blob): boolean {
		if (!this.#connected || !this.peer) {
			return false;
		}

		// Asynchronously, so that the sender returns before the peer is given
		// the message, as a real transport does.
		//
		// NOTE: The cast is what the `SocketHandler` interface says: it takes what
		// `WebSocket.send()` takes, while JsSIP only ever sends a string.
		setTimeout(() => this.peer?.emit('data', message as string));

		return true;
	}

	isConnected(): boolean {
		return this.#connected;
	}

	isConnecting(): boolean {
		return false;
	}
}

/**
 * A pair of sockets wired to each other.
 */
export function loopbackPair(): [LoopbackSocket, LoopbackSocket] {
	const a = new LoopbackSocket('loopback://a', 'sip:a.invalid;transport=ws');
	const b = new LoopbackSocket('loopback://b', 'sip:b.invalid;transport=ws');

	a.peer = b;
	b.peer = a;

	return [a, b];
}

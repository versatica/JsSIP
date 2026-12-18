import type { SocketHandler } from '../../src/JsSIP';

/**
 * A {@link SocketHandler} that hands every message it is given to another one of its
 * kind, so that two UAs in the same page talk to each other with no server in
 * between.
 */
export class LoopbackSocket implements SocketHandler {
	via_transport = 'WS';
	/** The socket at the other end of the cable. */
	peer?: LoopbackSocket;
	#connected = false;

	constructor(
		readonly url: string,
		readonly sip_uri: string
	) {}

	connect(): void {
		setTimeout(() => {
			this.#connected = true;
			this.onconnect();
		});
	}

	disconnect(): void {
		setTimeout(() => {
			this.#connected = false;
			this.ondisconnect(false);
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
		setTimeout(() => this.peer?.ondata(message as string));

		return true;
	}

	isConnected(): boolean {
		return this.#connected;
	}

	isConnecting(): boolean {
		return false;
	}

	// Assigned by JsSIP.
	onconnect!: () => void;
	ondisconnect!: (error: boolean, code?: number, reason?: string) => void;
	ondata!: (data: string | ArrayBuffer) => void;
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

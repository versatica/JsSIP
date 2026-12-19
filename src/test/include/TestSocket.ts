// Base for the sockets that play the remote peer in tests.

import type { SocketHandler } from '../../SocketHandler.js';
import { header, isRequest, method, status } from './sipMessage.js';

/**
 * Implements the whole SocketHandler interface, records every message the UA writes
 * and feeds messages back into it, so that a suite only has to say what the
 * peer answers.
 *
 * Subclasses react to what the UA sends by overriding onRequest() and
 * onResponse(), and reply through receive().
 */
export default abstract class TestSocket implements SocketHandler {
	url = 'ws://localhost:12345';
	viaTransport = 'WS';
	sipUri = 'sip:localhost:12345;transport=ws';
	// Every message the UA has written, in order.
	readonly sent: string[] = [];
	// Whatever the UA threw while processing a message. In a real host these
	// escape the socket's data handler and go uncaught.
	readonly thrown: unknown[] = [];
	// Delivery instant of the last message handed to the UA. Kept monotonic so
	// that messages reach the UA in the order they were given.
	private tick = 0;

	connect(): void {
		setTimeout(() => this.onconnect(), 0);
	}

	disconnect(): void {}

	isConnected(): boolean {
		return true;
	}

	isConnecting(): boolean {
		return false;
	}

	send(message: string): boolean {
		this.sent.push(message);

		if (isRequest(message)) {
			this.onRequest?.(message);
		} else {
			this.onResponse?.(message);
		}

		return true;
	}

	onconnect(): void {}

	ondisconnect(): void {}

	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	ondata(_data: string | ArrayBuffer): void {}

	/**
	 * Hands the messages to the UA, asynchronously and in the given order.
	 */
	receive(...messages: string[]): void {
		for (const message of messages) {
			setTimeout(() => {
				try {
					this.ondata(message);
				} catch (error) {
					this.thrown.push(error);
				}
			}, ++this.tick);
		}
	}

	/**
	 * The requests the UA sent, of the given method only if one is given.
	 */
	requests(name?: string): string[] {
		return this.sent.filter(
			message => isRequest(message) && (!name || method(message) === name)
		);
	}

	/**
	 * The responses the UA sent, to the given method only if one is given.
	 */
	responses(name?: string): string[] {
		return this.sent.filter(
			message => !isRequest(message) && (!name || method(message) === name)
		);
	}

	/**
	 * Status code the UA answered the request with the given Call-ID with.
	 */
	statusFor(callId: string): number | undefined {
		const response = this.responses().find(
			message => header(message, 'Call-ID') === callId
		);

		return response ? status(response) : undefined;
	}

	/**
	 * Called for every request the UA sends.
	 */
	protected onRequest?(request: string): void;

	/**
	 * Called for every response the UA sends.
	 */
	protected onResponse?(response: string): void;
}

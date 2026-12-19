// LoopSocket sends every message to its peer socket, so that two UAs talk to
// each other. Unpaired, it talks to itself, with the Call-ID modified on each
// leg so that the single UA sees two distinct dialogs.

import TestSocket from './TestSocket.js';

export default class LoopSocket extends TestSocket {
	// LoopSocket.pair() links two sockets, so that two UAs talk to each other.
	static pair(): [LoopSocket, LoopSocket] {
		const a = new LoopSocket();
		const b = new LoopSocket();

		a.peer = b;
		b.peer = a;

		return [a, b];
	}

	private peer: LoopSocket = this;

	protected override onRequest(message: string): void {
		this.forward(message);
	}

	protected override onResponse(message: string): void {
		this.forward(message);
	}

	private forward(message: string): void {
		this.peer.receive(this.modifyCallId(message));
	}

	// Call-ID: add or drop word '_second'.
	private modifyCallId(message: string): string {
		const begin = message.indexOf('Call-ID');
		const end = message.indexOf('\r', begin);
		let callId = message.substring(begin + 9, end);

		if (callId.endsWith('_second')) {
			callId = callId.substring(0, callId.length - 7);
		} else {
			callId += '_second';
		}

		return `${message.substring(0, begin)}Call-ID: ${callId}${message.substring(end)}`;
	}
}

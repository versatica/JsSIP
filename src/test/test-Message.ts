import { setTimeout as delay } from 'timers/promises';
import { Cause } from '../common.js';
import { UnsupportedError } from '../errors.js';
import type { Message, MessageFailedEvent } from '../Message.js';
import { UA } from '../UA.js';
import {
	body,
	buildRequest,
	buildResponse,
	header,
	headers,
} from './include/sipMessage.js';
import TestSocket from './include/TestSocket.js';
import { startUA, stopUA } from './include/ua.js';

import './include/common.js';

const AOR = 'sip:alice@example.com';
const TARGET = 'sip:bob@example.com';
const TEXT = 'Hello there';

// Answers every MESSAGE the UA sends with the given status code.
class AnsweringSocket extends TestSocket {
	constructor(private readonly status: number) {
		super();
	}

	protected override onRequest(request: string): void {
		this.receive(buildResponse(request, this.status, { toTag: 'remotetag' }));
	}
}

// What the UA made of an outgoing MESSAGE.
type Sent = {
	outcome: 'succeeded' | 'failed';
	cause?: Cause;
	// The MESSAGE as it left the UA.
	request: string;
};

/**
 * Sends a MESSAGE and resolves once the UA reports its outcome.
 */
async function sendMessage(status: number): Promise<Sent> {
	const socket = new AnsweringSocket(status);
	const ua = new UA({ sockets: socket, uri: AOR, register: false });

	await startUA(ua);

	const outcome = await new Promise<Omit<Sent, 'request'>>(resolve => {
		ua.sendMessage({
			target: TARGET,
			body: TEXT,
			eventHandlers: {
				succeeded: () => resolve({ outcome: 'succeeded' }),
				failed: ({ cause }: MessageFailedEvent) =>
					resolve({ outcome: 'failed', cause }),
			},
		});
	});

	await stopUA(ua);

	return { ...outcome, request: socket.requests('MESSAGE')[0]! };
}

describe('outgoing MESSAGE', () => {
	test('a 200 reports "succeeded"', async () => {
		const sent = await sendMessage(200);

		expect(sent.outcome).toBe('succeeded');
	});

	test('the request carries the body and the default content type', async () => {
		const sent = await sendMessage(200);

		expect(body(sent.request)).toBe(TEXT);
		expect(header(sent.request, 'Content-Type')).toBe('text/plain');
	});

	test('a 404 reports "failed" with the mapped cause', async () => {
		const sent = await sendMessage(404);

		expect(sent.outcome).toBe('failed');
		expect(sent.cause).toBe(Cause.NOT_FOUND);
	});

	test('a 486 reports "failed" with the mapped cause', async () => {
		const sent = await sendMessage(486);

		expect(sent.outcome).toBe('failed');
		expect(sent.cause).toBe(Cause.BUSY);
	});

	// RFC 3261 section 21: a SIP response carries a code between 100 and 699.
	// Anything else is no response at all, so the transaction drops it and the
	// request is left waiting for a real one.
	test('a status code outside 100 to 699 is ignored', async () => {
		const socket = new AnsweringSocket(750);
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		const reported: string[] = [];
		const message = ua.sendMessage({ target: TARGET, body: TEXT });

		message.on('succeeded', () => reported.push('succeeded'));
		message.on('failed', () => reported.push('failed'));

		await delay(50);

		// Read before stopping: the request is still waiting for a response,
		// and giving up on it at close time is a failure of its own.
		const ignored = [...reported];

		await stopUA(ua);

		expect(ignored).toEqual([]);
	});

	test('accept() and reject() are refused on an outgoing message', async () => {
		const socket = new AnsweringSocket(200);
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		const message = ua.sendMessage({ target: TARGET, body: TEXT });

		expect(() => message.accept()).toThrow(UnsupportedError);
		expect(() => message.reject()).toThrow(UnsupportedError);

		await stopUA(ua);
	});

	/* NOTE: `normalizeTarget()` coerces most strings into a SIP URI by taking
	 * them as the user part. A target only fails if the result cannot be
	 * parsed, such as one with an empty host.
	 */
	test('a target that is not a valid SIP URI is refused', async () => {
		const socket = new AnsweringSocket(200);
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		expect(() => ua.sendMessage({ target: 'bob@', body: TEXT })).toThrow(
			TypeError
		);
		expect(() => ua.sendMessage({ target: '', body: TEXT })).toThrow(TypeError);

		await stopUA(ua);
	});
});

// A socket that only records what the UA writes.
class PlainSocket extends TestSocket {}

/**
 * Feeds the UA a MESSAGE and returns the status code it is answered with,
 * letting the application react through `newMessage` first.
 */
async function receiveMessage(
	onNewMessage?: (message: Message) => void
): Promise<{
	status?: number;
	response?: string;
	seen?: string;
	error?: unknown;
}> {
	const callId = 'the-call-id';
	const socket = new PlainSocket();
	const ua = new UA({ sockets: socket, uri: AOR, register: false });

	let seen: string | undefined;
	let error: unknown;

	/* NOTE: The listener runs synchronously within the transport callback, so
	 * anything it throws would escape into a timer instead of reaching the
	 * test. Catch it here and report it back.
	 */
	ua.on('newMessage', ({ message, request }) => {
		seen = request.body;

		try {
			onNewMessage?.(message);
		} catch (caught) {
			error = caught;
		}
	});

	await startUA(ua);

	socket.receive(
		buildRequest('MESSAGE', AOR, {
			from: `<${TARGET}>;tag=remotetag`,
			to: `<${AOR}>`,
			callId,
			cseq: 1,
			contentType: 'text/plain',
			body: TEXT,
		})
	);

	await delay(50);
	await stopUA(ua);

	return {
		status: socket.statusFor(callId),
		response: socket.responses('MESSAGE')[0],
		seen,
		error,
	};
}

describe('incoming MESSAGE', () => {
	test('is reported through "newMessage" with its body', async () => {
		const received = await receiveMessage();

		expect(received.seen).toBe(TEXT);
	});

	test('is answered 200 when the application does not reply', async () => {
		const received = await receiveMessage();

		expect(received.status).toBe(200);
	});

	test('reject() answers with the given status code', async () => {
		const received = await receiveMessage(message =>
			message.reject({ statusCode: 603 })
		);

		expect(received.status).toBe(603);
	});

	test('accept() answers 200', async () => {
		const received = await receiveMessage(message => message.accept());

		expect(received.status).toBe(200);
	});

	test('accept() labels a body it is given no content type for', async () => {
		const received = await receiveMessage(message =>
			message.accept({ body: 'v=0' })
		);

		expect(headers(received.response!, 'Content-Type')).toEqual([
			'application/sdp',
		]);
		expect(body(received.response!)).toBe('v=0');
	});

	test('accept() keeps the content type it is given, just the one', async () => {
		const received = await receiveMessage(message =>
			message.accept({
				body: 'Got it',
				extraHeaders: ['Content-Type: text/plain'],
			})
		);

		expect(headers(received.response!, 'Content-Type')).toEqual(['text/plain']);
		expect(body(received.response!)).toBe('Got it');
	});

	test('reject() keeps the content type it is given, just the one', async () => {
		const received = await receiveMessage(message =>
			message.reject({
				statusCode: 488,
				body: 'No way',
				extraHeaders: ['Content-Type: text/plain'],
			})
		);

		expect(received.status).toBe(488);
		expect(headers(received.response!, 'Content-Type')).toEqual(['text/plain']);
	});

	test('replying twice is refused', async () => {
		const received = await receiveMessage(message => {
			message.accept();
			message.accept();
		});

		expect(received.error).toBeInstanceOf(Error);
		expect(received.error).toHaveProperty(
			'message',
			'incoming Message already replied'
		);
	});
});

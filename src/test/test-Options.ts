import { setTimeout as delay } from 'timers/promises';

import './include/common';
import { buildRequest, buildResponse, method } from './include/sipMessage';
import TestSocket from './include/TestSocket';
import { startUA, stopUA } from './include/ua';

import { UA } from '../JsSIP';
import type { IncomingOptionsEvent } from '../UA';

const AOR = 'sip:alice@example.com';
const REMOTE = 'sip:bob@example.com';

// Answers every OPTIONS with the given status code.
class OptionsSocket extends TestSocket {
	constructor(private readonly status: number = 200) {
		super();
	}

	protected override onRequest(request: string): void {
		if (method(request) !== 'OPTIONS') {
			return;
		}

		this.receive(buildResponse(request, this.status, { toTag: 'remotetag' }));
	}
}

/**
 * The applicants the UA is holding on to. They are the `Message` and
 * `Options` instances that have not been destroyed yet.
 *
 * NOTE: Reaches into the UA because there is no public way to observe them.
 */
function applicants(ua: UA): unknown[] {
	return Object.values(
		(ua as unknown as { _applicants: Record<string, unknown> })._applicants
	);
}

describe('UA.destroyOptions()', () => {
	test('an answered outgoing OPTIONS is destroyed', async () => {
		const socket = new OptionsSocket();
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		let succeeded = false;

		ua.sendOptions(REMOTE, undefined, {
			eventHandlers: { succeeded: () => (succeeded = true) },
		});

		// The OPTIONS is in flight, so the UA is holding its applicant.
		expect(applicants(ua)).toHaveLength(1);

		await delay(50);

		expect(succeeded).toBe(true);
		expect(applicants(ua)).toHaveLength(0);

		await stopUA(ua);
	});

	test('a rejected outgoing OPTIONS is destroyed too', async () => {
		const socket = new OptionsSocket(486);
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		let failed = false;

		ua.sendOptions(REMOTE, undefined, {
			eventHandlers: { failed: () => (failed = true) },
		});

		await delay(50);

		expect(failed).toBe(true);
		expect(applicants(ua)).toHaveLength(0);

		await stopUA(ua);
	});

	test('an accepted incoming OPTIONS is destroyed', async () => {
		const socket = new OptionsSocket();
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		let held: unknown[] = [];

		// Without a 'newOptions' listener the UA answers the request itself and
		// never builds an Options, so there would be nothing to destroy.
		ua.on('newOptions', ({ message }: IncomingOptionsEvent) => {
			// The OPTIONS is being handled, so the UA is holding its applicant.
			held = applicants(ua);

			message.accept();
		});

		socket.receive(
			buildRequest('OPTIONS', AOR, {
				from: `<${REMOTE}>;tag=remotetag`,
				to: `<${AOR}>`,
				callId: 'the-call-id',
				cseq: 1,
			})
		);

		await delay(50);

		expect(held).toHaveLength(1);
		expect(socket.statusFor('the-call-id')).toBe(200);
		expect(applicants(ua)).toHaveLength(0);

		await stopUA(ua);
	});

	test('an incoming OPTIONS the application ignores is destroyed too', async () => {
		const socket = new OptionsSocket();
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		let held: unknown[] = [];

		// The listener does not reply, so init_incoming() answers with a 200 on
		// its way out and destroys the Options all the same.
		ua.on('newOptions', () => {
			held = applicants(ua);
		});

		socket.receive(
			buildRequest('OPTIONS', AOR, {
				from: `<${REMOTE}>;tag=remotetag`,
				to: `<${AOR}>`,
				callId: 'the-call-id',
				cseq: 1,
			})
		);

		await delay(50);

		expect(held).toHaveLength(1);
		expect(socket.statusFor('the-call-id')).toBe(200);
		expect(applicants(ua)).toHaveLength(0);

		await stopUA(ua);
	});
});

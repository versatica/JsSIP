import { setTimeout as delay } from 'timers/promises';
import { UA } from '../UA.js';
import {
	buildResponse,
	cseq,
	header,
	headers,
	method,
} from './include/sipMessage.js';
import TestSocket from './include/TestSocket.js';
import { startUA, stopUA } from './include/ua.js';

import './include/common.js';

const AOR = 'sip:alice@example.com';

const PROXY = { code: 407, name: 'Proxy', nonce: 'proxynonce' };
const SERVER = { code: 401, name: 'WWW', nonce: 'servernonce' };

type Challenger = typeof PROXY;

/**
 * Answers a MESSAGE with one challenge after the other, and with a 200 once
 * there are none left.
 */
class ChallengingSocket extends TestSocket {
	constructor(private readonly challengers: Challenger[]) {
		super();
	}

	protected override onRequest(request: string): void {
		if (method(request) !== 'MESSAGE') {
			return;
		}

		const challenger = this.challengers.shift();

		this.receive(
			challenger
				? buildResponse(request, challenger.code, {
						toTag: 'peertag',
						extraHeaders: [
							`${challenger.name}-Authenticate: Digest realm="example.com", nonce="${challenger.nonce}", qop="auth"`,
						],
					})
				: buildResponse(request, 200, { toTag: 'peertag' })
		);
	}
}

/**
 * Sends a MESSAGE through the given challengers.
 *
 * @returns The requests that went out, and the event that ended it.
 */
async function sendThrough(
	challengers: Challenger[]
): Promise<{ requests: string[]; outcome?: string }> {
	const socket = new ChallengingSocket(challengers);
	const ua = new UA({
		sockets: socket,
		uri: AOR,
		password: 'secret',
		register: false,
	});

	await startUA(ua);

	let outcome: string | undefined;

	ua.sendMessage({
		target: 'sip:bob@example.com',
		body: 'hello',
		eventHandlers: {
			succeeded: () => (outcome = 'succeeded'),
			failed: () => (outcome = 'failed'),
		},
	});

	await delay(50);
	await stopUA(ua);

	return { requests: socket.requests('MESSAGE'), outcome };
}

describe('RequestSender', () => {
	// RFC 3261 section 22.3: a request may need the credentials of a proxy and
	// those of the server at the same time.
	//
	// NOTE: Both give the same realm. The UA keeps the hash of a single one.
	test.each([
		{ order: 'the proxy and then the server', challengers: [PROXY, SERVER] },
		{ order: 'the server and then the proxy', challengers: [SERVER, PROXY] },
	])('answers $order', async ({ challengers }) => {
		const { requests, outcome } = await sendThrough(challengers.slice());

		expect(outcome).toBe('succeeded');
		expect(requests).toHaveLength(3);

		const last = requests[2]!;

		expect(header(last, 'Proxy-Authorization')).toContain('nonce="proxynonce"');
		expect(header(last, 'Authorization')).toContain('nonce="servernonce"');

		// The first nonce is used for the second time.
		const [first, second] = challengers.map(({ code }) =>
			header(last, code === 407 ? 'Proxy-Authorization' : 'Authorization')
		);

		expect(first).toContain('nc=00000002');
		expect(second).toContain('nc=00000001');

		const sequence = requests.map(request => cseq(request).number);

		expect(sequence).toEqual([0, 1, 2].map(i => sequence[0]! + i));
	});

	test.each([
		{ who: 'the proxy', challenger: PROXY },
		{ who: 'the server', challenger: SERVER },
	])('gives up when $who asks twice', async ({ challenger }) => {
		const { requests, outcome } = await sendThrough([challenger, challenger]);

		expect(outcome).toBe('failed');
		expect(requests).toHaveLength(2);
		expect(headers(requests[0]!, 'Authorization')).toEqual([]);
	});
});

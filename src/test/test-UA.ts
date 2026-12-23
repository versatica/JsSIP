import { setTimeout as delay } from 'timers/promises';
import * as common from '../common.js';
import * as errors from '../errors.js';
import { UA, type UAContactOptions } from '../UA.js';
import { WebSocketHandler } from '../WebSocketHandler.js';
import * as consts from './include/consts.js';
import RegistrarSocket from './include/RegistrarSocket.js';
import {
	buildRequest,
	buildResponse,
	header,
	status,
} from './include/sipMessage.js';
import TestSocket from './include/TestSocket.js';
import { startUA, stopUA, untilRegistered } from './include/ua.js';

import './include/common.js';

describe('UA', () => {
	test('UA wrong configuration', () => {
		expect(() => new UA({ lalala: 'lololo' } as never)).toThrow(
			errors.ConfigurationError
		);
	});

	test('UA no WS connection', () => {
		const ua = new UA(
			consts.uaConfiguration({
				sockets: new WebSocketHandler(consts.SOCKET_DESCRIPTION.url),
			})
		);

		expect(ua instanceof UA).toBeTruthy();

		ua.start();

		const { configuration, transport } = ua;

		const contact = `sip:${ua.contact.uri.user}@${ua.viaHost};transport=ws`;

		expect(ua.contact.toString()).toBe(`<${contact}>`);
		expect(
			ua.contact.toString({
				outbound: false,
				anonymous: false,
				// An option we know nothing about is ignored.
				foo: true,
			} as UAContactOptions)
		).toBe(`<${contact}>`);
		expect(ua.contact.toString({ outbound: true })).toBe(`<${contact};ob>`);
		expect(ua.contact.toString({ anonymous: true })).toBe(
			'<sip:anonymous@anonymous.invalid;transport=ws>'
		);
		expect(ua.contact.toString({ anonymous: true, outbound: true })).toBe(
			'<sip:anonymous@anonymous.invalid;transport=ws;ob>'
		);

		expect({
			uri: configuration.uri.toString(),
			password: ua.password,
			displayName: configuration.displayName,
			authorizationUser: ua.authorizationUser,
			instanceId: configuration.instanceId,
			registrarServer: configuration.registrarServer.toString(),
			registerExpires: configuration.registerExpires,
			register: configuration.register,
			usePreloadedRoute: configuration.usePreloadedRoute,
			noAnswerTimeout: configuration.noAnswerTimeout,
			sessionTimers: configuration.sessionTimers,
		}).toEqual(consts.UA_CONFIGURATION_AFTER_START);

		expect({
			sockets: transport.sockets.map(({ socket, weight }) => ({
				socket: {
					viaTransport: socket.viaTransport,
					sipUri: socket.sipUri,
					url: socket.url,
				},
				weight,
			})),
			recoveryOptions: transport.recoveryOptions,
		}).toEqual(consts.UA_TRANSPORT_AFTER_START);

		ua.sendMessage({
			target: 'test',
			body: 'FAIL WITH CONNECTION_ERROR PLEASE',
			eventHandlers: {
				failed: e => {
					expect(e.cause).toEqual(common.Cause.CONNECTION_ERROR);
				},
			},
		});

		expect(() =>
			ua.sendMessage({
				target: 'sip:ibc@iñaki.ðđß',
				body: 'FAIL WITH INVALID_TARGET PLEASE',
			})
		).toThrow();

		ua.stop();
	});
});

const AOR = 'sip:AliCe@example.com';

// The registrar builds the public GRUU out of a lowercased AOR, so its user
// part matches neither the configured URI nor the Contact URI (issue #844).
const PUB_GRUU =
	'sip:alice@example.com;gr=urn:uuid:3d1b40b8-07e4-4f5e-9d5b-1c2d3e4f5a6b';
const TEMP_GRUU = 'sip:uloc-65a69615-354ff-915-b804a376@example.com;gr';

// An in-dialog BYE for a dialog the UA knows nothing about.
function bye(requestUri: string, callId: string): string {
	return buildRequest('BYE', requestUri, {
		from: '<sip:bob@example.com>;tag=remotetag',
		to: `<${AOR}>;tag=localtag`,
		callId,
		cseq: 102,
	});
}

/**
 * Registers, then feeds the UA an in-dialog BYE per given Request-URI and
 * returns the status code each one is answered with.
 */
async function runByes(
	ruris: Record<string, string>
): Promise<Record<string, number | undefined>> {
	const socket = new RegistrarSocket({
		pubGruu: PUB_GRUU,
		tempGruu: TEMP_GRUU,
	});

	const ua = new UA({ sockets: socket, uri: AOR, register: true });

	const registered = untilRegistered(ua);

	await startUA(ua);
	await registered;

	// The GRUUs are known only once the registrar has granted them.
	for (const [name, requestUri] of Object.entries(ruris)) {
		socket.receive(bye(requestUri, name));
	}

	await delay(50);
	await stopUA(ua);

	const statuses: Record<string, number | undefined> = {};

	for (const name of Object.keys(ruris)) {
		statuses[name] = socket.statusFor(name);
	}

	return statuses;
}

describe('UA Request-URI check', () => {
	// 481 means the request got past the Request-URI check and was rejected
	// for having no matching dialog. That is all this UA can say about a BYE
	// it never had a session for.
	test('accepts requests addressed to a granted GRUU', async () => {
		await expect(
			runByes({
				'pub-gruu': PUB_GRUU,
				'temp-gruu': TEMP_GRUU,
				// Same GRUU as advertised, reached through a proxy that tacked a
				// parameter onto the Request-URI.
				'pub-gruu-with-param': `${PUB_GRUU};transport=ws`,
			})
		).resolves.toEqual({
			'pub-gruu': 481,
			'temp-gruu': 481,
			'pub-gruu-with-param': 481,
		});
	});

	test('rejects requests addressed to somebody else', async () => {
		await expect(
			runByes({
				stranger: 'sip:carol@example.com',
				// A GRUU for another instance of the same AOR.
				'foreign-gruu': 'sip:alice@example.com;gr=urn:uuid:not-our-instance',
			})
		).resolves.toEqual({ stranger: 404, 'foreign-gruu': 404 });
	});
});

// A socket that only records what the UA writes.
class PlainSocket extends TestSocket {}

/**
 * Feeds the UA one request and returns the response it is answered with.
 */
async function answerTo(request: string): Promise<string | undefined> {
	const socket = new PlainSocket();
	const ua = new UA({ sockets: socket, uri: AOR, register: false });

	await startUA(ua);

	socket.receive(request);

	await delay(50);
	await stopUA(ua);

	return socket.responses()[0];
}

// These answers are sent straight over the transport, before the request
// reaches a transaction of its own.
describe('a request that fails the sanity check', () => {
	// RFC 3261 8.2.2.1.
	test('answers 416 to a To URI whose scheme we do not support', async () => {
		const answer = await answerTo(
			buildRequest('OPTIONS', AOR, {
				from: '<sip:bob@example.com>;tag=remotetag',
				to: '<sips:alice@example.com>',
				callId: 'sips-to',
				cseq: 1,
			})
		);

		expect(status(answer!)).toBe(416);
		// Built by `replyStateless()`, as every answer sent without a
		// transaction is.
		expect(header(answer!, 'Content-Length')).toBe('0');
	});

	// RFC 3261 18.3: a body shorter than the Content-Length says means the
	// message was cut short on the way.
	test('answers 400 to a body shorter than its Content-Length', async () => {
		const request = buildRequest('OPTIONS', AOR, {
			from: '<sip:bob@example.com>;tag=remotetag',
			to: `<${AOR}>`,
			callId: 'short-body',
			cseq: 1,
			contentType: 'text/plain',
			body: 'hi',
		}).replace('Content-Length: 2', 'Content-Length: 200');

		const answer = await answerTo(request);

		expect(status(answer!)).toBe(400);
		expect(header(answer!, 'Content-Length')).toBe('0');
	});
});

describe('configuration parameters', () => {
	const build = (): UA => new UA({ sockets: new PlainSocket(), uri: AOR });

	test('the mutable ones are read back from their accessors', () => {
		const ua = build();

		ua.authorizationUser = 'alice';
		ua.password = 'secret';
		ua.realm = 'example.com';
		ua.authorizationJwt = 'token';
		ua.displayName = 'Alice';
		ua.extraHeaders = ['X-Foo: bar'];

		expect({
			authorizationUser: ua.authorizationUser,
			password: ua.password,
			realm: ua.realm,
			authorizationJwt: ua.authorizationJwt,
			displayName: ua.displayName,
			extraHeaders: ua.extraHeaders,
		}).toEqual({
			authorizationUser: 'alice',
			password: 'secret',
			realm: 'example.com',
			authorizationJwt: 'token',
			displayName: 'Alice',
			extraHeaders: ['X-Foo: bar'],
		});
	});

	test('the ha1 accessor drops the plain password', () => {
		const ua = build();

		ua.password = 'secret';
		ua.ha1 = 'hash';

		expect(ua.ha1).toBe('hash');
		expect(ua.password).toBeUndefined();
	});

	test('the rest are sealed', () => {
		const ua = build();

		expect(() => {
			(ua.configuration as { register: boolean }).register = false;
		}).toThrow(TypeError);
	});
});

/**
 * Feeds the UA the given messages and reports how it answered them, along
 * with anything it threw while they were delivered.
 */
async function feed(
	...messages: string[]
): Promise<{ statuses: number[]; thrown: unknown[] }> {
	const socket = new PlainSocket();
	const ua = new UA({ sockets: socket, uri: AOR, register: false });

	await startUA(ua);

	socket.receive(...messages);

	await delay(50);
	await stopUA(ua);

	return {
		statuses: socket.responses().map(response => status(response)),
		thrown: socket.thrown,
	};
}

/**
 * Every method the UA lists in its Allow header field is one it carries. What
 * it has no listener for is a request the application does not serve, which
 * is not the same as a method the UA does not know.
 */
describe('a request the application does not listen for', () => {
	const REMOTE = '<sip:bob@example.com>;tag=remotetag';

	function request(name: string, extraHeaders: string[] = []): string {
		return buildRequest(name, AOR, {
			from: REMOTE,
			to: `<${AOR}>`,
			callId: 'a-call-of-its-own',
			cseq: 1,
			extraHeaders,
		});
	}

	// RFC 3261 section 21.4.18: the callee was reached and is not available.
	// 100 is the Trying the INVITE server transaction sends on its own.
	test('an INVITE nobody takes is answered 480', async () => {
		await expect(feed(request('INVITE'))).resolves.toEqual({
			statuses: [100, 480],
			thrown: [],
		});
	});

	test('a MESSAGE nobody reads is answered 480', async () => {
		await expect(feed(request('MESSAGE'))).resolves.toEqual({
			statuses: [480],
			thrown: [],
		});
	});

	// RFC 6665 section 4.2.1: no listener means no event package is served.
	test('a SUBSCRIBE nobody serves is answered 489', async () => {
		await expect(
			feed(
				request('SUBSCRIBE', ['Event: weather', 'Contact: <sip:bob@b.invalid>'])
			)
		).resolves.toEqual({ statuses: [489], thrown: [] });
	});

	// An OPTIONS is answered by the UA itself, since it asks about the UA and
	// not about the application.
	test('an OPTIONS nobody listens for is answered 200', async () => {
		await expect(feed(request('OPTIONS'))).resolves.toEqual({
			statuses: [200],
			thrown: [],
		});
	});
});

/**
 * The tables a message is routed through are keyed by what it carries. A key
 * that spells something `Object.prototype` holds must not pass for an entry
 * of ours.
 */
describe('a message naming a property of Object.prototype', () => {
	// 481 means the request was routed, found to belong to nothing, and
	// answered for it. That is all these can amount to.
	test('a BYE whose dialog id spells one is answered like any other', async () => {
		// 'constr' + 'uct' + 'or'.
		const crafted = buildRequest('BYE', AOR, {
			from: '<sip:bob@example.com>;tag=uct',
			to: `<${AOR}>;tag=or`,
			callId: 'constr',
			cseq: 1,
		});

		await expect(feed(crafted)).resolves.toEqual({
			statuses: [481],
			thrown: [],
		});
	});

	test('and so is one whose dialog id spells __proto__', async () => {
		const crafted = buildRequest('BYE', AOR, {
			from: '<sip:bob@example.com>;tag=to',
			to: `<${AOR}>;tag=__`,
			callId: '__pro',
			cseq: 1,
		});

		await expect(feed(crafted)).resolves.toEqual({
			statuses: [481],
			thrown: [],
		});
	});

	test('a NOTIFY whose session id spells one is answered too', async () => {
		// 'constr' + 'uctor', the key a session is held under.
		const crafted = buildRequest('NOTIFY', AOR, {
			from: '<sip:bob@example.com>;tag=uctor',
			to: `<${AOR}>;tag=localtag`,
			callId: 'constr',
			cseq: 1,
			extraHeaders: ['Event: refer', 'Subscription-State: active'],
		});

		await expect(feed(crafted)).resolves.toEqual({
			statuses: [481],
			thrown: [],
		});
	});

	test('a response whose Via branch is one is dropped', async () => {
		const crafted = [
			'SIP/2.0 200 OK',
			'Via: SIP/2.0/WS peer.invalid;branch=constructor',
			'From: <sip:alice@example.com>;tag=remotetag',
			`To: <${AOR}>;tag=localtag`,
			'Call-ID: a-call-of-its-own',
			'CSeq: 1 OPTIONS',
			'Content-Length: 0',
			'',
			'',
		].join('\r\n');

		// A response belongs to a transaction or to nothing, and is never
		// answered either way.
		await expect(feed(crafted)).resolves.toEqual({ statuses: [], thrown: [] });
	});

	// Whoever sent the message chose its URI headers and parameters. The two
	// names that are already lowercase, `__proto__` and `constructor`, reach
	// the maps the grammar fills in.
	test.each(['__proto__', 'constructor'])(
		'a URI header named %s is parsed like any other',
		async name => {
			const crafted = buildRequest('MESSAGE', AOR, {
				from: `<sip:bob@example.com?${name}=1>;tag=remotetag`,
				to: `<${AOR}>`,
				callId: 'a-call-of-its-own',
				cseq: 1,
			});

			// A UA with no 'newMessage' listener answers 480, so the message
			// was read and routed and did not throw on the way in.
			await expect(feed(crafted)).resolves.toEqual({
				statuses: [480],
				thrown: [],
			});
		}
	);

	test('a Contact of * is parsed like any other', async () => {
		const crafted = buildRequest('MESSAGE', AOR, {
			from: '<sip:bob@example.com>;tag=remotetag',
			to: `<${AOR}>`,
			callId: 'a-call-of-its-own',
			cseq: 1,
			extraHeaders: ['Contact: *'],
		});

		await expect(feed(crafted)).resolves.toEqual({
			statuses: [480],
			thrown: [],
		});
	});
});

describe('the transaction table', () => {
	// Answers every request the UA sends with a 200. That closes a non-INVITE
	// client transaction on the next tick, since Timer K is zero over a
	// reliable transport.
	class AnsweringSocket extends TestSocket {
		protected override onRequest(request: string): void {
			this.receive(buildResponse(request, 200, { toTag: 'remotetag' }));
		}
	}

	test('a transaction is held while it runs and given up once it closes', async () => {
		const socket = new AnsweringSocket();
		const ua = new UA({ sockets: socket, uri: AOR, register: false });

		await startUA(ua);

		// What the UA reports of the transaction it is holding. The table
		// itself is private, and `@transactiondestroyed` is emitted by the very
		// code that gives the transaction up.
		const held: string[] = [];

		ua.on('@newtransaction', ({ transaction }) =>
			held.push(`took ${transaction.type}`)
		);
		ua.on('@transactiondestroyed', ({ transaction }) =>
			held.push(`gave up ${transaction.type}`)
		);

		const closed: Promise<void> = new Promise(resolve => {
			ua.on('@transactiondestroyed', () => resolve());
		});

		ua.sendMessage({ target: 'sip:bob@example.com', body: 'Hello there' });

		await closed;

		expect(held).toEqual(['took nict', 'gave up nict']);

		await stopUA(ua);
	});
});

describe('UA.stop()', () => {
	// CLOSE_TIMEOUT in src/UA.js.
	const CLOSE_TIMEOUT = 2000;

	// How long a registered UA takes to close once stopped.
	async function timeStop(answerUnregister: boolean): Promise<number> {
		const socket = new RegistrarSocket();
		const ua = new UA({ sockets: socket, uri: AOR, register: true });

		const registered = untilRegistered(ua);

		await startUA(ua);
		await registered;

		socket.answering = answerUnregister;

		const started = Date.now();

		await stopUA(ua);

		return Date.now() - started;
	}

	test('closes as soon as the pending transactions are done', async () => {
		// The un-REGISTER is answered, so there is nothing left to wait for.
		expect(await timeStop(true)).toBeLessThan(CLOSE_TIMEOUT / 4);
	});

	test('closes anyway when they never finish', async () => {
		const elapsed = await timeStop(false);

		// NOTE: A timer and `Date.now()` read different clocks, so the former can
		// fire a millisecond before the latter says its delay has passed.
		expect(elapsed).toBeGreaterThanOrEqual(CLOSE_TIMEOUT - 50);
		expect(elapsed).toBeLessThan(CLOSE_TIMEOUT * 2);
	});
});

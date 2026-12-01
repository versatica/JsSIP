import { setTimeout as delay } from 'timers/promises';

import './include/common';
import * as consts from './include/consts';
import RegistrarSocket from './include/RegistrarSocket';
import { expectDefined } from './include/expect';
import { startUA, stopUA, untilRegistered } from './include/ua';
import { buildRequest } from './include/sipMessage';

import { C, Exceptions, UA, WebSocketInterface } from '../JsSIP';
import type { UAContactOptions } from '../UA';

describe('UA', () => {
	test('UA wrong configuration', () => {
		expect(() => new UA({ lalala: 'lololo' } as never)).toThrow(
			Exceptions.ConfigurationError
		);
	});

	test('UA no WS connection', () => {
		const ua = new UA(
			consts.uaConfiguration({
				sockets: new WebSocketInterface(consts.SOCKET_DESCRIPTION.url),
			})
		);

		expect(ua instanceof UA).toBeTruthy();

		ua.start();

		const { configuration, transport } = ua;

		const contact = `sip:${ua.contact.uri.user}@${configuration.via_host};transport=ws`;

		expect(ua.contact.toString()).toBe(`<${contact}>`);
		expect(
			ua.contact.toString({
				outbound: false,
				anonymous: false,
				// An option the library knows nothing about is ignored.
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

		expectDefined(configuration.uri);
		expectDefined(configuration.registrar_server);

		expect({
			uri: configuration.uri.toString(),
			password: configuration.password,
			display_name: configuration.display_name,
			authorization_user: configuration.authorization_user,
			instance_id: configuration.instance_id,
			registrar_server: configuration.registrar_server.toString(),
			register_expires: configuration.register_expires,
			register: configuration.register,
			use_preloaded_route: configuration.use_preloaded_route,
			no_answer_timeout: configuration.no_answer_timeout,
			session_timers: configuration.session_timers,
		}).toEqual(consts.UA_CONFIGURATION_AFTER_START);

		expect({
			sockets: transport.sockets.map(({ socket, weight }) => ({
				socket: {
					via_transport: socket.via_transport,
					sip_uri: socket.sip_uri,
					url: socket.url,
				},
				weight,
			})),
			recovery_options: transport.recovery_options,
		}).toEqual(consts.UA_TRANSPORT_AFTER_START);

		ua.sendMessage('test', 'FAIL WITH CONNECTION_ERROR PLEASE', {
			eventHandlers: {
				failed: e => {
					expect(e.cause).toEqual(C.causes.CONNECTION_ERROR);
				},
			},
		});

		expect(() =>
			ua.sendMessage('sip:ibc@iñaki.ðđß', 'FAIL WITH INVALID_TARGET PLEASE')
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
	// 481 means the request got past the Request-URI check and was rejected for
	// having no matching dialog, which is all this UA can say about a BYE it
	// never had a session for.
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

		expect(elapsed).toBeGreaterThanOrEqual(CLOSE_TIMEOUT);
		expect(elapsed).toBeLessThan(CLOSE_TIMEOUT * 2);
	});
});

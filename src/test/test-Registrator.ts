import { setTimeout as delay } from 'timers/promises';
import { type RegisteredEvent, UA } from '../UA.js';
import RegistrarSocket from './include/RegistrarSocket.js';
import {
	buildResponse,
	cseq,
	header,
	headers,
	method,
} from './include/sipMessage.js';
import { startUA, stopUA, untilRegistered } from './include/ua.js';

import './include/common.js';

const SUBSCRIBER_URI = 'sip:alice@example.com';
const CONTACT_URI = 'sip:alice@abcdefabcdef.invalid;transport=ws';

const REQUESTED_EXPIRES = 600;

// MIN_REGISTER_EXPIRES in src/Registrator.js, the floor applied to the refresh
// timer.
const MIN_REGISTER_EXPIRES = 10;

type Event = { name: string; expires: number; status: number };

/**
 * Registers, then refreshes the binding once, the way an application driven by
 * 'registrationExpiring' does. Resolves on timers and not on the events
 * under test, so that a missing event fails the assertion instead of
 * hanging.
 */
async function runRegistration(grantedExpires: number): Promise<Event[]> {
	const socket = new RegistrarSocket({ expires: grantedExpires });

	const ua = new UA({
		sockets: socket,
		uri: SUBSCRIBER_URI,
		contactUri: CONTACT_URI,
		register: true,
		registerExpires: REQUESTED_EXPIRES,
	});

	const events: Event[] = [];

	const record =
		(name: string) =>
		({ expires, response }: RegisteredEvent): number =>
			events.push({ name, expires, status: response.statusCode });

	ua.on('registered', record('registered'));
	ua.on('registrationRefreshed', record('registrationRefreshed'));

	await startUA(ua);

	// The initial REGISTER is answered by then: refresh the binding.
	await delay(50);

	ua.register();

	await delay(50);
	await stopUA(ua);

	return events;
}

/**
 * A registrar that challenges every REGISTER that carries no credentials.
 */
class ChallengingRegistrarSocket extends RegistrarSocket {
	// Whether the next REGISTER that carries credentials cannot be sent.
	failsOnce = false;

	override send(message: string): boolean {
		if (this.failsOnce && headers(message, 'Authorization').length > 0) {
			this.failsOnce = false;

			return false;
		}

		return super.send(message);
	}

	protected override onRequest(request: string): void {
		if (
			method(request) !== 'REGISTER' ||
			headers(request, 'Authorization').length > 0
		) {
			super.onRequest(request);

			return;
		}

		this.receive(
			buildResponse(request, 401, {
				toTag: 'registrartag',
				extraHeaders: [
					'WWW-Authenticate: Digest realm="example.com", nonce="abc"',
				],
			})
		);
	}
}

describe('Registrator', () => {
	test('reports every successful REGISTER with the granted expiry', async () => {
		const granted = 20;

		await expect(runRegistration(granted)).resolves.toEqual([
			{ name: 'registered', expires: granted, status: 200 },
			{ name: 'registrationRefreshed', expires: granted, status: 200 },
		]);
	});

	test('reports the granted expiry, not the refresh timer floor', async () => {
		// Shorter than the floor JsSIP applies to its own refresh timer. The
		// binding still dies when the registrar says it does. Reporting the
		// floor would promise more lifetime than there is.
		const granted = MIN_REGISTER_EXPIRES - 5;

		await expect(runRegistration(granted)).resolves.toEqual([
			{ name: 'registered', expires: granted, status: 200 },
			{ name: 'registrationRefreshed', expires: granted, status: 200 },
		]);
	});

	// RFC 3261 section 10.2: the un-REGISTER is answered before anything else
	// is sent to the registrar.
	test('registering right after unregistering registers again', async () => {
		const socket = new ChallengingRegistrarSocket();
		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contactUri: CONTACT_URI,
			password: 'secret',
			register: true,
			registerExpires: REQUESTED_EXPIRES,
		});
		const events: string[] = [];

		ua.on('registered', () => events.push('registered'));
		ua.on('unregistered', () => events.push('unregistered'));

		const registered = untilRegistered(ua);

		await startUA(ua);
		await registered;

		ua.unregister();
		ua.register();

		await delay(50);

		const sequence = socket
			.requests('REGISTER')
			.map(request => cseq(request).number);
		const isRegistered = ua.isRegistered();

		await stopUA(ua);

		expect(events.slice(0, 3)).toEqual([
			'registered',
			'unregistered',
			'registered',
		]);
		expect(isRegistered).toBe(true);
		// No two of them carry the same sequence number.
		expect(new Set(sequence).size).toBe(sequence.length);
	});

	test('unregistering again calls the pending registration off', async () => {
		const socket = new ChallengingRegistrarSocket();
		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contactUri: CONTACT_URI,
			password: 'secret',
			register: true,
			registerExpires: REQUESTED_EXPIRES,
		});

		const registered = untilRegistered(ua);

		await startUA(ua);
		await registered;

		ua.unregister();
		ua.register();
		ua.unregister();

		await delay(50);

		const last = socket.requests('REGISTER').at(-1)!;
		const isRegistered = ua.isRegistered();

		await stopUA(ua);

		expect(header(last, 'Expires')).toBe('0');
		expect(isRegistered).toBe(false);
	});

	test('a disconnection calls the pending registration off', async () => {
		const socket = new ChallengingRegistrarSocket();
		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contactUri: CONTACT_URI,
			password: 'secret',
			register: true,
			registerExpires: REQUESTED_EXPIRES,
		});
		let failed = false;

		ua.on('registrationFailed', () => (failed = true));

		const registered = untilRegistered(ua);

		await startUA(ua);
		await registered;

		socket.answering = false;
		ua.unregister();
		ua.register();

		await delay(50);

		const sent = socket.requests('REGISTER').length;

		socket.emit('disconnect', { error: true });

		await delay(50);

		const sentAfter = socket.requests('REGISTER').length;

		await stopUA(ua);

		expect(failed).toBe(false);
		expect(sentAfter).toBe(sent);
	});

	test('an un-REGISTER that cannot be sent does not keep it back', async () => {
		const socket = new ChallengingRegistrarSocket();
		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contactUri: CONTACT_URI,
			password: 'secret',
			register: true,
			registerExpires: REQUESTED_EXPIRES,
		});

		const registered = untilRegistered(ua);

		await startUA(ua);
		await registered;

		socket.failsOnce = true;
		ua.unregister();
		ua.register();

		await delay(50);

		const isRegistered = ua.isRegistered();

		await stopUA(ua);

		expect(isRegistered).toBe(true);
	});
});

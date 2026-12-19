import { setTimeout as delay } from 'timers/promises';
import { UA } from '../JsSIP.js';
import type { RegisteredEvent } from '../UA.js';
import RegistrarSocket from './include/RegistrarSocket.js';
import { startUA, stopUA } from './include/ua.js';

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
 * 'registrationExpiring' does. Resolves on timers rather than on the events
 * under test, so that a missing event fails the assertion instead of hanging.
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
		// binding still dies when the registrar says it does, so reporting the
		// floor would promise more lifetime than there is.
		const granted = MIN_REGISTER_EXPIRES - 5;

		await expect(runRegistration(granted)).resolves.toEqual([
			{ name: 'registered', expires: granted, status: 200 },
			{ name: 'registrationRefreshed', expires: granted, status: 200 },
		]);
	});
});

import { setTimeout as delay } from 'timers/promises';
import {
	Dialog,
	DialogError,
	DialogErrorReason,
	type DialogOwner,
} from '../Dialog';
import { UA, WebSocketInterface } from '../JsSIP';
import type { Notifier } from '../Notifier';
import * as Parser from '../Parser';
import type { RTCSession } from '../RTCSession';
import type { IncomingMessage } from '../SIPMessage';
import * as consts from './include/consts';
import {
	buildRequest,
	buildResponse,
	header,
	status,
} from './include/sipMessage';
import TestSocket from './include/TestSocket';
import { startUA, stopUA } from './include/ua';
import { installWebRTC } from './include/webrtc';

import './include/common';

const AOR = 'sip:alice@example.com';
const REMOTE = '<sip:bob@example.com>';
const CONTACT = 'Contact: <sip:bob@abcdefabcdef.invalid;transport=ws>';

describe('Dialog.Create()', () => {
	// The dialogs below are never used, so the owner only has to carry the `ua`
	// that `Create()` registers them with.
	const dialogs: Dialog[] = [];

	// `DialogOwner` is the union of the three real usages, so a stand-in has
	// to be cast. It carries only what `Create()` reads of its owner, which
	// is the UA to register the new dialog with. That the usages really do
	// provide it is checked where each of them calls `Create()`.
	const owner = {
		ua: {
			newDialog: (dialog: Dialog) => dialogs.push(dialog),
		},
	} as unknown as DialogOwner;

	let ua: UA;

	beforeAll(() => {
		ua = new UA(
			consts.uaConfiguration({
				sockets: new WebSocketInterface(consts.SOCKET_DESCRIPTION.url),
			})
		);
	});

	/**
	 * A SUBSCRIBE as it arrives from the wire, so that the dialog is built out
	 * of a real `IncomingMessage` rather than a stub.
	 */
	function subscribe(fields: string[]): IncomingMessage {
		const data = buildRequest('SUBSCRIBE', AOR, {
			from: REMOTE,
			to: `<${AOR}>;tag=localtag`,
			callId: 'the-call-id',
			cseq: 1,
			extraHeaders: ['Event: weather', 'Expires: 3600', ...fields],
		});

		const message = Parser.parseMessage(data, ua);

		if (!message) {
			throw new Error('parseMessage() did not return a message');
		}

		return message;
	}

	test('rejects a message with no Contact', () => {
		const message = subscribe([`From: ${REMOTE};tag=remotetag`]);
		const create = (): Dialog => Dialog.Create(owner, message, 'UAS');

		expect(create).toThrow(DialogError);
		expect(create).toThrow(DialogErrorReason.NO_CONTACT);
	});

	test('rejects a message that cannot identify a dialog', () => {
		// No From tag, so there is no remote tag to build the dialog id with.
		const message = subscribe([`From: ${REMOTE}`, CONTACT]);
		const create = (): Dialog => Dialog.Create(owner, message, 'UAS');

		expect(create).toThrow(DialogError);
		expect(create).toThrow(DialogErrorReason.NO_ID);
	});

	test('builds the dialog id out of the Call-ID and both tags', () => {
		const message = subscribe([`From: ${REMOTE};tag=remotetag`, CONTACT]);
		const dialog = Dialog.Create(owner, message, 'UAS');

		// RFC 3261 12.1.1: the local tag of a UAS dialog is the To tag.
		expect(dialog.id).toMatchObject({
			call_id: 'the-call-id',
			local_tag: 'localtag',
			remote_tag: 'remotetag',
		});

		// The key the UA indexes dialogs by.
		expect(dialog.id.toString()).toBe('the-call-idlocaltagremotetag');

		expect(dialog.isTerminated()).toBe(false);
	});
});

/**
 * Answers every request the UA sends with a 200, so that terminating the
 * notifier does not leave a transaction pending when the UA stops.
 */
class PlainSocket extends TestSocket {
	protected override onRequest(request: string): void {
		this.receive(buildResponse(request, 200, { toTag: 'remotetag' }));
	}
}

/**
 * Feeds a UA with a notifier an initial SUBSCRIBE carrying the given header
 * fields and returns the status code it is answered with.
 */
async function subscribeStatus(fields: string[]): Promise<number | undefined> {
	const callId = 'the-call-id';
	const socket = new PlainSocket();
	const ua = new UA({ sockets: socket, uri: AOR, register: false });

	let notifier: Notifier | undefined;

	ua.on('newSubscribe', ({ request }) => {
		notifier = ua.notify(request, 'text/plain', { pending: false });
		notifier.start();
	});

	await startUA(ua);

	socket.receive(
		buildRequest('SUBSCRIBE', AOR, {
			from: REMOTE,
			to: `<${AOR}>`,
			callId,
			cseq: 1,
			extraHeaders: ['Event: weather', 'Expires: 3600', ...fields],
		})
	);

	await delay(50);

	// A notifier that got its dialog arms an expires timer, and `UA.stop()`
	// does not terminate notifiers the way it does sessions and subscribers,
	// so the timer would outlive the test.
	if (notifier?.id) {
		notifier.terminate();
	}

	await stopUA(ua);

	return socket.statusFor(callId);
}

describe('notifier receiving a SUBSCRIBE that cannot establish a dialog', () => {
	// Not 400: `Notifier.checkSubscribe()` rejects a SUBSCRIBE with no Contact
	// before the UA even emits 'newSubscribe', so `Dialog.Create()` never sees
	// it. Asserted so that the earlier gate is not removed unnoticed.
	test('answers a SUBSCRIBE with no Contact', async () => {
		await expect(
			subscribeStatus([`From: ${REMOTE};tag=remotetag`])
		).resolves.toBe(405);
	});

	test('answers a SUBSCRIBE with no From tag', async () => {
		await expect(subscribeStatus([`From: ${REMOTE}`, CONTACT])).resolves.toBe(
			400
		);
	});

	// The control: the very same SUBSCRIBE, only well formed, is accepted.
	test('accepts a well formed SUBSCRIBE', async () => {
		await expect(
			subscribeStatus([`From: ${REMOTE};tag=remotetag`, CONTACT])
		).resolves.toBe(200);
	});
});

/**
 * Feeds a UA an INVITE carrying the given header fields and reports the
 * status codes it was answered with, along with how many sessions reached the
 * application.
 */
async function receiveInvite(
	fields: string[]
): Promise<{ statuses: number[]; sessionCount: number }> {
	installWebRTC();

	const callId = 'the-call-id';
	const socket = new PlainSocket();
	const ua = new UA({ sockets: socket, uri: AOR, register: false });
	const sessions: RTCSession[] = [];

	// Without a listener the UA answers an INVITE 405 and builds no session at
	// all, which would hide what is being checked here.
	ua.on('newRTCSession', ({ session }) => sessions.push(session));

	await startUA(ua);

	socket.receive(
		buildRequest('INVITE', AOR, {
			from: REMOTE,
			to: `<${AOR}>`,
			callId,
			cseq: 1,
			extraHeaders: fields,
		})
	);

	await delay(50);

	for (const session of sessions) {
		session.terminate();
	}

	await stopUA(ua);

	const statuses = socket
		.responses()
		.filter(response => header(response, 'Call-ID') === callId)
		.map(response => status(response));

	return { statuses, sessionCount: sessions.length };
}

describe('a session receiving an INVITE that cannot establish a dialog', () => {
	// The counterpart of the SUBSCRIBE cases above. `init_incoming()` creates
	// the early dialog before the UA emits 'newRTCSession', so an INVITE that
	// cannot form one is answered before any session reaches the application
	// and none is ever registered with the UA.
	test('answers an INVITE with no From tag and builds no session', async () => {
		// 100 is the Trying the INVITE server transaction sends on its own.
		await expect(receiveInvite([CONTACT])).resolves.toEqual({
			statuses: [100, 400],
			sessionCount: 0,
		});
	});

	test('answers an INVITE with no Contact and builds no session', async () => {
		await expect(
			receiveInvite([`From: ${REMOTE};tag=remotetag`])
		).resolves.toEqual({ statuses: [100, 400], sessionCount: 0 });
	});

	// The control: the very same INVITE, only well formed, gets its dialog and
	// reaches the application. 180 is the ringing the session sends once it is
	// handed over, and 480 the `terminate()` the helper ends it with.
	test('accepts a well formed INVITE', async () => {
		await expect(
			receiveInvite([`From: ${REMOTE};tag=remotetag`, CONTACT])
		).resolves.toEqual({ statuses: [100, 180, 480], sessionCount: 1 });
	});
});

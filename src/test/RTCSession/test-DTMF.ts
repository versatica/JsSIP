import { once } from 'events';
import { setTimeout as delay } from 'timers/promises';
import type { Originator } from '../../constants.js';
import type { DialogRequestOptions } from '../../Dialog.js';
import type {
	DialogRequestSender,
	DialogRequestSenderEvents,
} from '../../Dialog/RequestSender.js';
import { EnhancedEventEmitter } from '../../enhancedEvents.js';
import { UA } from '../../JsSIP.js';
import type { RTCSession } from '../../RTCSession.js';
import {
	DEFAULT_DURATION_MS,
	DTMF,
	MIN_DURATION_MS,
} from '../../RTCSession/DTMF.js';
import type { MediaKinds } from '../../RTCSession/MediaHandler.js';
import { WebRTCMediaHandler } from '../../RTCSession/WebRTCMediaHandler.js';
import type { IncomingRequest, IncomingResponse } from '../../SIPMessage.js';
import {
	body,
	buildRequest,
	buildResponse,
	header,
	method,
	status,
} from '../include/sipMessage.js';
import TestSocket from '../include/TestSocket.js';
import { startUA, stopUA } from '../include/ua.js';
import { fakeTracks, installWebRTC, sdp } from '../include/webrtc.js';

import '../include/common.js';

const CONTENT_TYPE = 'application/dtmf-relay';

/**
 * What a session reports through 'newDTMF'.
 */
type NewDTMFEvent = {
	originator: Originator;
	dtmf: DTMF;
};

// A response is only handed around, so nothing has to be in it.
const RESPONSE = {} as IncomingResponse;

/**
 * Stands in for the sender of the INFO, so that the test can report what
 * becomes of the request.
 */
class FakeRequestSender extends EnhancedEventEmitter<DialogRequestSenderEvents> {
	sent = false;

	send(): void {
		this.sent = true;
	}
}

/**
 * Stands in for the `RTCSession` a tone belongs to, recording what the tone
 * asks of it.
 */
class FakeSession {
	// Every request the tone has asked to be sent, in order.
	readonly sent: {
		method: string;
		options: DialogRequestOptions;
		sender: FakeRequestSender;
	}[] = [];
	// The tones reported through '@newdtmf'.
	readonly reported: NewDTMFEvent[] = [];
	// The failures the tone has handed back, in order.
	readonly failures: string[] = [];

	/**
	 * The INFO the tone sent, as the request sender sees it.
	 */
	get info(): DialogRequestOptions {
		return this.sent[0]!.options;
	}

	/**
	 * The sender of the INFO, which the test reports through.
	 */
	get sender(): FakeRequestSender {
		return this.sent[0]!.sender;
	}
}

/**
 * A tone wired to the session the way `RTCSession` wires the ones it builds,
 * so that what the tone reports lands in the fake session.
 */
function createDTMF(session: FakeSession): DTMF {
	const dtmf = new DTMF({
		createRequestSender: (sentMethod, options) => {
			const sender = new FakeRequestSender();

			session.sent.push({ method: sentMethod, options, sender });

			return sender as unknown as DialogRequestSender;
		},
	});

	dtmf.on('@newdtmf', ({ originator }) => {
		session.reported.push({ originator, dtmf });
	});

	dtmf.on('@transporterror', () => session.failures.push('transport'));
	dtmf.on('@requesttimeout', () => session.failures.push('timeout'));
	dtmf.on('@dialogerror', () => session.failures.push('dialog'));

	return dtmf;
}

/**
 * Stands in for a received INFO, of which a tone only reads the body and
 * which it only answers.
 */
class FakeRequest {
	// Status codes this request has been answered with, in order.
	readonly replies: number[] = [];
	readonly body: string;

	constructor(payload: string) {
		this.body = payload;
	}

	reply(code: number): void {
		this.replies.push(code);
	}

	get asRequest(): IncomingRequest {
		return this as unknown as IncomingRequest;
	}
}

describe('DTMF.send()', () => {
	test('the INFO carries the tone and the duration', () => {
		const session = new FakeSession();

		createDTMF(session).send({ tone: '1', duration: 250 });

		expect(session.sent).toHaveLength(1);
		expect(session.sent[0]!.method).toBe('INFO');
		expect(session.info.extraHeaders).toEqual([
			`Content-Type: ${CONTENT_TYPE}`,
		]);
		expect(session.info.body).toBe('Signal=1\r\nDuration=250');
	});

	test('extra header fields are kept ahead of the content type', () => {
		const session = new FakeSession();

		createDTMF(session).send({
			tone: '1',
			duration: 100,
			extraHeaders: ['X-Foo: bar'],
		});

		expect(session.info.extraHeaders).toEqual([
			'X-Foo: bar',
			`Content-Type: ${CONTENT_TYPE}`,
		]);
	});

	test('a lowercase tone is sent uppercased', () => {
		const session = new FakeSession();
		const dtmf = createDTMF(session);

		dtmf.send({ tone: 'd', duration: 100 });

		expect(dtmf.tone).toBe('D');
		expect(session.info.body).toBe('Signal=D\r\nDuration=100');
	});

	test('a numeric tone is sent as its digit', () => {
		const session = new FakeSession();
		const dtmf = createDTMF(session);

		dtmf.send({ tone: 7, duration: 100 });

		expect(dtmf.tone).toBe('7');
	});

	test('the tone is reported as outgoing before the INFO goes out', () => {
		const session = new FakeSession();
		const dtmf = createDTMF(session);

		expect(dtmf.direction).toBeUndefined();

		dtmf.send({ tone: '1', duration: 100 });

		expect(session.reported).toHaveLength(1);
		expect(session.reported[0]!.originator).toBe('local');
		expect(session.reported[0]!.dtmf).toBe(dtmf);
		expect(dtmf.direction).toBe('outgoing');
	});

	test('a tone that is not a DTMF symbol is refused', () => {
		const session = new FakeSession();

		for (const tone of ['X', '12', '', ' 1']) {
			expect(() => createDTMF(session).send({ tone: tone })).toThrow(TypeError);
		}

		// Anything that is neither a string nor a number is refused outright.
		expect(() =>
			createDTMF(session).send({ tone: null as unknown as string })
		).toThrow(TypeError);

		expect(session.sent).toHaveLength(0);
	});

	test('no tone at all is refused', () => {
		const session = new FakeSession();

		expect(() =>
			createDTMF(session).send({ tone: undefined as unknown as string })
		).toThrow(TypeError);
	});

	test('a final positive response reports "succeeded"', () => {
		const session = new FakeSession();
		const dtmf = createDTMF(session);

		const outcomes: unknown[] = [];

		dtmf.on('succeeded', event => outcomes.push(event));
		dtmf.on('failed', event => outcomes.push(event));

		dtmf.send({ tone: '1', duration: 100 });
		session.sender.emit('@successresponse', RESPONSE);

		expect(outcomes).toEqual([{ originator: 'remote', response: RESPONSE }]);
	});

	test('a negative response reports "failed"', () => {
		const session = new FakeSession();
		const dtmf = createDTMF(session);

		const outcomes: unknown[] = [];

		dtmf.on('failed', event => outcomes.push(event));

		dtmf.send({ tone: '1', duration: 100 });

		session.sender.emit('@errorresponse', RESPONSE);

		expect(outcomes).toEqual([{ originator: 'remote', response: RESPONSE }]);
	});

	test('a failure of the request itself is handed back to the session', () => {
		const session = new FakeSession();

		createDTMF(session).send({ tone: '1', duration: 100 });

		session.sender.emit('@transporterror');
		session.sender.emit('@requesttimeout');
		session.sender.emit('@dialogerror', RESPONSE);

		expect(session.failures).toEqual(['transport', 'timeout', 'dialog']);
	});
});

describe('DTMF.initIncoming()', () => {
	test('the INFO is answered and the tone reported', () => {
		const session = new FakeSession();
		const dtmf = createDTMF(session);
		const request = new FakeRequest('Signal=5\r\nDuration=250');

		dtmf.initIncoming(request.asRequest);

		expect(request.replies).toEqual([200]);
		expect(dtmf.direction).toBe('incoming');
		expect(dtmf.tone).toBe('5');
		expect(dtmf.duration).toBe(250);
		expect(session.reported).toHaveLength(1);
		expect(session.reported[0]!.originator).toBe('remote');
		expect(session.reported[0]!.dtmf).toBe(dtmf);
	});

	test('a body without a duration falls back to the default one', () => {
		const session = new FakeSession();
		const dtmf = createDTMF(session);

		dtmf.initIncoming(new FakeRequest('Signal=*').asRequest);

		expect(dtmf.tone).toBe('*');
		expect(dtmf.duration).toBe(DEFAULT_DURATION_MS);
	});

	test('a body carrying no tone is answered but reported to nobody', () => {
		const session = new FakeSession();
		const request = new FakeRequest('what you will');

		createDTMF(session).initIncoming(request.asRequest);

		expect(request.replies).toEqual([200]);
		expect(session.reported).toHaveLength(0);
	});
});

// What follows drives the tones through a real session, so that what the
// tests above assert against a stand-in is known to match what RTCSession
// asks of a tone and what it does with the result.

const LOCAL_URI = 'sip:alice@example.com';
const LOCAL_CONTACT = 'sip:alice@abcdefabcdef.invalid;transport=ws';
const PEER_URI = 'sip:bob@example.com';
const PEER_CONTACT = 'sip:bob@192.0.2.1:5060';
const PEER_TAG = 'peertag';

/**
 * A socket that plays the party being called: it answers the INVITE, answers
 * every INFO with the given status code and takes the BYE. It can also send
 * an INFO of its own within the established dialog.
 */
class PeerSocket extends TestSocket {
	// CSeq of the last request the peer sent within the dialog.
	private cseq = 0;

	constructor(private readonly toInfo: number = 200) {
		super();
	}

	protected override onRequest(request: string): void {
		switch (method(request)) {
			case 'INVITE': {
				this.receive(
					...[100, 180, 200].map(code => this.answer(request, code))
				);

				break;
			}

			case 'INFO': {
				this.receive(this.answer(request, this.toInfo));

				break;
			}

			case 'BYE': {
				this.receive(this.answer(request, 200));

				break;
			}
		}
	}

	/**
	 * Sends an INFO within the dialog the INVITE established.
	 */
	sendInfo(payload: string): void {
		const invite = this.requests('INVITE')[0]!;

		this.receive(
			buildRequest('INFO', LOCAL_CONTACT, {
				// The dialog as the peer sees it: its own URI and tag in the From,
				// ours in the To.
				from: `${header(invite, 'To')};tag=${PEER_TAG}`,
				to: header(invite, 'From'),
				callId: header(invite, 'Call-ID'),
				cseq: ++this.cseq,
				contentType: CONTENT_TYPE,
				body: payload,
			})
		);
	}

	private answer(request: string, code: number): string {
		const invite = method(request) === 'INVITE';
		const answersTheOffer = invite && code === 200;

		return buildResponse(request, code, {
			// A 100 Trying creates nothing, so it gets no tag of ours.
			toTag: code > 100 ? PEER_TAG : undefined,
			extraHeaders: invite ? [`Contact: <${PEER_CONTACT}>`] : [],
			contentType: answersTheOffer ? 'application/sdp' : undefined,
			body: answersTheOffer ? sdp(1) : undefined,
		});
	}
}

/**
 * The media of one call, as the application builds it.
 *
 * @remarks
 * - Every call and every answer needs its own handler.
 */
function handler(kinds: MediaKinds = { audio: true }): WebRTCMediaHandler {
	return new WebRTCMediaHandler({ tracks: fakeTracks(kinds) });
}

/**
 * Places a call and resolves once it is confirmed.
 */
async function establish(socket: PeerSocket): Promise<[UA, RTCSession]> {
	const ua = new UA({
		sockets: socket,
		uri: LOCAL_URI,
		contactUri: LOCAL_CONTACT,
		register: false,
	});

	await startUA(ua);

	const session = ua.call({ target: PEER_URI, mediaHandler: handler() });

	await once(session, 'confirmed');

	return [ua, session];
}

/**
 * Hangs the call up and stops the UA.
 */
async function hangUp(ua: UA, session: RTCSession): Promise<void> {
	// 'ended' is emitted from within terminate(), so listen before calling it.
	const ended = once(session, 'ended');

	session.terminate();

	await ended;
	await stopUA(ua);
}

/**
 * Collects the tones a session reports, incoming and outgoing alike.
 */
function collectDTMF(session: RTCSession): NewDTMFEvent[] {
	const reported: NewDTMFEvent[] = [];

	session.on('newDTMF', event => reported.push(event));

	return reported;
}

/**
 * The INFO requests the UA has sent, once there are at least as many as
 * asked for or the wait runs out.
 */
async function untilSent(socket: TestSocket, count: number): Promise<string[]> {
	for (let i = 0; i < 100 && socket.requests('INFO').length < count; i++) {
		await delay(10);
	}

	return socket.requests('INFO');
}

describe('DTMF within a session', () => {
	// A fresh environment per test: a session stops the tracks it was given.
	beforeEach(() => {
		installWebRTC();
	});

	test('a string of tones goes out one INFO at a time', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await establish(socket);

		const reported = collectDTMF(session);

		// A duration below the minimum, so that the clamping RTCSession does
		// before handing the tone over shows up on the wire.
		session.sendDTMF({ tones: '1a#', duration: 1, interToneGap: 50 });

		const infos = await untilSent(socket, 3);

		await hangUp(ua, session);

		expect(infos.map(info => header(info, 'Content-Type'))).toEqual(
			Array<string>(3).fill(CONTENT_TYPE)
		);

		expect(infos.map(info => body(info))).toEqual([
			`Signal=1\r\nDuration=${MIN_DURATION_MS}`,
			`Signal=A\r\nDuration=${MIN_DURATION_MS}`,
			`Signal=#\r\nDuration=${MIN_DURATION_MS}`,
		]);

		expect(reported.map(event => [event.originator, event.dtmf.tone])).toEqual([
			['local', '1'],
			['local', 'A'],
			['local', '#'],
		]);
	});

	test('a session that ends drops the tones still queued', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await establish(socket);

		session.sendDTMF({ tones: '123', duration: 70, interToneGap: 50 });

		await untilSent(socket, 1);

		// 'ended' is emitted from within terminate(), so listen before calling
		// it.
		const ended = once(session, 'ended');

		session.terminate();

		await ended;

		// Long enough for the two remaining tones to have gone out.
		await delay(300);

		const infos = socket.requests('INFO');

		await stopUA(ua);

		expect(infos.map(info => body(info))).toEqual(['Signal=1\r\nDuration=70']);
	});

	test('a negative response drops the tones still queued', async () => {
		const socket = new PeerSocket(488);
		const [ua, session] = await establish(socket);

		const reported = collectDTMF(session);

		session.sendDTMF({ tones: '123', duration: 70, interToneGap: 50 });

		const [outcome] = await once(reported[0]!.dtmf, 'failed');

		// Long enough for the two remaining tones to have gone out.
		await delay(300);

		const infos = socket.requests('INFO');

		await hangUp(ua, session);

		expect(outcome).toMatchObject({ originator: 'remote' });
		expect(infos.map(info => body(info))).toEqual(['Signal=1\r\nDuration=70']);
	});

	test('an incoming INFO is answered and reported', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await establish(socket);

		const reported = collectDTMF(session);

		socket.sendInfo('Signal=5\r\nDuration=250');

		await delay(50);
		await hangUp(ua, session);

		expect(reported).toHaveLength(1);
		expect(reported[0]!.originator).toBe('remote');
		expect(reported[0]!.dtmf.direction).toBe('incoming');
		expect(reported[0]!.dtmf.tone).toBe('5');
		expect(reported[0]!.dtmf.duration).toBe(250);
		expect(socket.responses('INFO').map(status)).toEqual([200]);
	});
});

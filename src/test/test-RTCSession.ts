import { once } from 'events';

import './include/common';
import TestSocket from './include/TestSocket';
import { installWebRTC, sdp } from './include/webrtc';
import { startUA, stopUA } from './include/ua';
import { body, buildResponse, header, method, tag } from './include/sipMessage';

import { C, UA } from '../JsSIP';

const LOCAL_URI = 'sip:alice@example.com';
const LOCAL_CONTACT = 'sip:alice@abcdefabcdef.invalid;transport=ws';
const PEER_URI = 'sip:bob@example.com';
const PEER_CONTACT = 'sip:bob@192.0.2.1:5060';
const PEER_TAG = 'peertag';

/* The session events worth logging. 'failed' is among them so that a call
 * that goes wrong shows up in the log instead of as a timeout.
 */
enum EVENT {
	CONNECTING = 'connecting',
	SENDING = 'sending',
	PROGRESS = 'progress',
	ACCEPTED = 'accepted',
	CONFIRMED = 'confirmed',
	ENDED = 'ended',
	FAILED = 'failed',
}

// Rings and answers, which is what most of these tests want of the peer.
const RINGS_AND_ANSWERS = [100, 180, 200];

/**
 * A socket that plays the party being called: it answers the initial INVITE
 * with the given statuses, takes re-INVITEs and accepts the BYE.
 */
class PeerSocket extends TestSocket {
	constructor(private readonly toInvite: number[] = RINGS_AND_ANSWERS) {
		super();
	}

	protected override onRequest(request: string): void {
		switch (method(request)) {
			case 'INVITE': {
				// A re-INVITE travels within the dialog: no ringing, just an answer.
				const statuses = tag(header(request, 'To')) ? [200] : this.toInvite;

				this.receive(...statuses.map(status => this.answer(request, status)));
				break;
			}

			case 'BYE': {
				this.receive(this.answer(request, 200));
				break;
			}
		}
	}

	// Media directions of the SDP offers the UA has sent, in order.
	directions(): (string | undefined)[] {
		return this.requests('INVITE').map(
			invite =>
				/^a=(sendrecv|sendonly|recvonly|inactive)$/m.exec(body(invite))?.[1]
		);
	}

	private answer(request: string, status: number): string {
		// Only a 2xx to an INVITE carries the SDP answer.
		const answersTheOffer = status >= 200 && status < 300 && isInvite(request);

		return buildResponse(request, status, {
			// A 100 Trying creates nothing, so it gets no tag of ours.
			toTag: status > 100 ? PEER_TAG : undefined,
			extraHeaders: isInvite(request) ? [`Contact: <${PEER_CONTACT}>`] : [],
			contentType: answersTheOffer ? 'application/sdp' : undefined,
			body: answersTheOffer ? sdp(1) : undefined,
		});
	}
}

function isInvite(request: string): boolean {
	return method(request) === 'INVITE';
}

/**
 * Runs hold(), unhold() or renegotiate() and waits for the re-INVITE they send
 * to be answered, which is when they call their 'done' callback. They return
 * false instead when the session is in no state to re-offer.
 */
function reoffer(start: (done: () => void) => boolean): Promise<void> {
	return new Promise((resolve, reject) => {
		if (!start(resolve)) {
			reject(new Error('the session refused to re-offer'));
		}
	});
}

describe('RTCSession', () => {
	// A fresh environment per test: a session stops the tracks it was given.
	beforeEach(() => {
		installWebRTC();
	});

	test('an outgoing call, answered and then hung up', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contact_uri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const events: EVENT[] = [];

		const session = ua.call(PEER_URI, {
			mediaConstraints: { audio: true, video: false },
		});

		for (const event of Object.values(EVENT)) {
			session.on(event, () => events.push(event));
		}

		await once(session, 'confirmed');

		// The offer the UA sent, and the answer it took in.
		const invite = socket.requests('INVITE')[0]!;

		const sent = {
			offer: header(invite, 'Content-Type'),
			acked: socket.requests('ACK').length,
		};

		// 'ended' is emitted from within terminate(), so listen before calling it.
		const ended = once(session, 'ended');

		session.terminate();

		await ended;

		/* This costs the whole UA close timeout: the INVITE client transaction
		 * stays in 'accepted' for Timer M (RFC 6026, Section 7.2), so the UA
		 * never looks idle.
		 */
		await stopUA(ua);

		expect(events).toEqual([
			EVENT.CONNECTING,
			EVENT.SENDING,
			EVENT.PROGRESS,
			EVENT.ACCEPTED,
			EVENT.CONFIRMED,
			EVENT.ENDED,
		]);

		expect(sent).toEqual({ offer: 'application/sdp', acked: 1 });

		// The peer's answer reached the peer connection.
		expect(session.connection.remoteDescription).toEqual({
			type: 'answer',
			sdp: sdp(1),
		});

		expect(socket.requests('BYE')).toHaveLength(1);
	});

	test('hold and unhold re-offer the call with the right direction', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contact_uri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const session = ua.call(PEER_URI, {
			mediaConstraints: { audio: true, video: false },
		});

		await once(session, 'confirmed');

		const events: string[] = [];

		session.on('hold', () => events.push('hold'));
		session.on('unhold', () => events.push('unhold'));

		await reoffer(done => session.hold({}, done));

		const onHold = session.isOnHold();

		await reoffer(done => session.unhold({}, done));

		const ended = once(session, 'ended');

		session.terminate();

		await ended;
		await stopUA(ua);

		expect(events).toEqual(['hold', 'unhold']);
		expect(onHold).toEqual({ local: true, remote: false });
		expect(session.isOnHold()).toEqual({ local: false, remote: false });

		// The initial offer, the one that holds, and the one that resumes.
		expect(socket.directions()).toEqual(['sendrecv', 'sendonly', 'sendrecv']);
	});

	test('a call the peer is too busy to take', async () => {
		const socket = new PeerSocket([100, 180, 486]);
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contact_uri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const events: EVENT[] = [];

		const session = ua.call(PEER_URI, {
			mediaConstraints: { audio: true, video: false },
		});

		for (const event of Object.values(EVENT)) {
			session.on(event, () => events.push(event));
		}

		const [failure] = await once(session, 'failed');

		await stopUA(ua);

		expect(events).toEqual([
			EVENT.CONNECTING,
			EVENT.SENDING,
			EVENT.PROGRESS,
			EVENT.FAILED,
		]);

		expect(failure).toMatchObject({
			originator: 'remote',
			cause: C.causes.BUSY,
		});

		// A failed INVITE is still acknowledged, and no BYE follows it.
		expect(socket.requests('ACK')).toHaveLength(1);
		expect(socket.requests('BYE')).toHaveLength(0);
	});
});

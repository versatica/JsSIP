import { once } from 'events';
import { setTimeout as delay } from 'timers/promises';
import * as common from '../common.js';
import type { RTCSession, RTCSessionEventHandlers } from '../RTCSession.js';
import type { MediaKinds } from '../RTCSession/MediaHandler.js';
import {
	WebRTCMediaHandler,
	type WebRTCMediaHandlerEvents,
} from '../RTCSession/WebRTCMediaHandler.js';
import { UA } from '../UA.js';
import {
	body,
	buildRequest,
	buildResponse,
	cseq,
	header,
	headers,
	method,
	ruri,
	status,
	tag,
} from './include/sipMessage.js';
import TestSocket from './include/TestSocket.js';
import { startUA, stopUA } from './include/ua.js';
import {
	type Direction,
	type Failable,
	fakeTracks,
	gatherCandidates,
	installWebRTC,
	type MockRTCPeerConnection,
	sdp,
} from './include/webrtc.js';

import './include/common.js';

const LOCAL_URI = 'sip:alice@example.com';
const LOCAL_CONTACT = 'sip:alice@abcdefabcdef.invalid;transport=ws';
const PEER_URI = 'sip:bob@example.com';
const PEER_CONTACT = 'sip:bob@192.0.2.1:5060';
const PEER_TAG = 'peertag';

// The third party of an attended transfer. It calls in asking to take the
// established dialog over.
const REPLACING_URI = 'sip:carol@example.com';
const REPLACING_TAG = 'replacingtag';
const REPLACING_CALL_ID = 'the-replacing-call';

/**
 * The session events worth logging. 'failed' is among them so that a call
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

/**
 * A listener per {@link EVENT}, to give to `call()`.
 *
 * @remarks
 * - 'connecting' is emitted from within `call()`. A listener registered on
 *   the session it returns would miss it.
 */
function logEvents(events: EVENT[]): Partial<RTCSessionEventHandlers> {
	return Object.fromEntries(
		Object.values(EVENT).map(name => [name, () => events.push(name)])
	);
}

// Rings and answers, as most of these tests want of the peer.
const RINGS_AND_ANSWERS = [100, 180, 200];

/**
 * A socket that plays the party being called: it answers the initial INVITE
 * with the given statuses, takes re-INVITEs and accepts the BYE.
 */
class PeerSocket extends TestSocket {
	// CSeq of the last request the peer sent within the dialog.
	private cseq = 0;

	constructor(private readonly toInvite: number[] = RINGS_AND_ANSWERS) {
		super();
	}

	protected override onRequest(request: string): void {
		switch (method(request)) {
			case 'INVITE': {
				// A re-INVITE travels within the dialog: no ringing, just an answer.
				const reoffer = Boolean(tag(header(request, 'To')));
				const statuses = reoffer ? [this.reofferStatus()] : this.toInvite;

				this.receive(
					...statuses.map(code =>
						this.answer(request, code, !reoffer || this.answersReoffers)
					)
				);

				break;
			}

			case 'UPDATE': {
				this.receive(
					this.answer(request, this.reofferStatus(), this.answersReoffers)
				);

				break;
			}

			case 'REFER': {
				// RFC 3515: take the transfer on, then report how it goes through
				// NOTIFY requests sent within the dialog.
				this.receive(this.answer(request, 202));

				for (const [statusLine, state] of this.referOutcome) {
					this.notifyRefer(request, statusLine, state);
				}

				break;
			}

			// The NOTIFY requests here are the ones the UA sends while it is
			// the one being asked to transfer.
			case 'NOTIFY':
			case 'INFO':
			case 'BYE': {
				this.receive(this.answer(request, 200));

				break;
			}
		}
	}

	/**
	 * How the transfer goes, as the status line of each NOTIFY along with the
	 * subscription state it carries.
	 */
	protected referOutcome: [statusLine: string, state: string][] = [
		['100 Trying', 'active;expires=60'],
		['200 OK', 'terminated;reason=noresource'],
	];

	/**
	 * Sends an INFO within the dialog.
	 */
	info(contentType: string, payload: string): void {
		this.receive(this.inDialog('INFO', [], { contentType, body: payload }));
	}

	/**
	 * Re-offers the call with an UPDATE, as the peer would to put it on hold.
	 */
	update(extraHeaders: string[] = [], direction: Direction = 'sendonly'): void {
		this.receive(
			this.inDialog('UPDATE', extraHeaders, {
				contentType: 'application/sdp',
				body: sdp(2, [direction]),
			})
		);
	}

	/**
	 * Calls in with an INVITE that asks to take the established dialog over.
	 * That is how the third party of an attended transfer arrives.
	 */
	replaces(replaced?: string): void {
		const invite = this.requests('INVITE')[0]!;

		this.receive(
			buildRequest('INVITE', LOCAL_CONTACT, {
				from: `<${REPLACING_URI}>;tag=${REPLACING_TAG}`,
				to: `<${LOCAL_URI}>`,
				callId: REPLACING_CALL_ID,
				cseq: 1,
				extraHeaders: [
					`Contact: <${PEER_CONTACT}>`,
					// RFC 3891: the tags name the dialog as the party being
					// replaced sees it.
					`Replaces: ${
						replaced ??
						`${header(invite, 'Call-ID')};from-tag=${tag(
							header(invite, 'From')
						)};to-tag=${PEER_TAG}`
					}`,
				],
				contentType: 'application/sdp',
				body: sdp(2),
			})
		);
	}

	/**
	 * Re-offers the call with a re-INVITE, the other way a peer puts it on
	 * hold. A peer that re-offers `sendrecv` asks for the call back. A B2BUA
	 * does this if it moves the far end somewhere else.
	 */
	reinvite(direction: Direction = 'sendonly'): void {
		this.receive(
			this.inDialog('INVITE', [`Contact: <${PEER_CONTACT}>`], {
				contentType: 'application/sdp',
				body: sdp(2, [direction]),
			})
		);
	}

	protected override onResponse(response: string): void {
		// Every INVITE the peer sends, whether a re-INVITE or one replacing the
		// call, needs its answer acknowledged from this side. The answers to
		// the INVITEs the UA sends never reach here, since they are received
		// and not sent.
		if (method(response) === 'INVITE' && status(response) === 200) {
			this.receive(
				buildRequest('ACK', LOCAL_CONTACT, {
					from: header(response, 'From'),
					to: header(response, 'To'),
					callId: header(response, 'Call-ID'),
					cseq: cseq(response).number,
				})
			);
		}
	}

	/**
	 * Status codes the UA answered the replacing INVITE with, in order.
	 */
	replacesStatuses(): number[] {
		return this.responses()
			.filter(response => header(response, 'Call-ID') === REPLACING_CALL_ID)
			.map(response => status(response));
	}

	/**
	 * Asks the UA to transfer the call to the given target. The target may
	 * carry URI header fields of its own.
	 */
	refer(target: string): void {
		this.receive(this.inDialog('REFER', [`Refer-To: <${target}>`]));
	}

	/**
	 * Hangs the established call up.
	 */
	bye(): void {
		this.receive(this.inDialog('BYE'));
	}

	/**
	 * Sends a NOTIFY within the dialog, carrying only the header fields given,
	 * so that a suite can leave out header fields a well-formed NOTIFY would
	 * carry.
	 */
	notify(extraHeaders: string[] = []): void {
		this.receive(this.inDialog('NOTIFY', extraHeaders));
	}

	/**
	 * Bodies of the NOTIFY requests the UA has sent, in order.
	 */
	notified(): string[] {
		return this.requests('NOTIFY').map(notify => body(notify));
	}

	/**
	 * A NOTIFY reporting how the transfer the given REFER asked for is going.
	 */
	private notifyRefer(refer: string, statusLine: string, state: string): void {
		this.receive(
			buildRequest('NOTIFY', LOCAL_CONTACT, {
				// The dialog as the peer sees it. The REFER states it the other
				// way round.
				from: header(refer, 'To'),
				to: header(refer, 'From'),
				callId: header(refer, 'Call-ID'),
				cseq: ++this.cseq,
				extraHeaders: [
					// The subscription is the one the REFER created, named by its
					// sequence number.
					`Event: refer;id=${cseq(refer).number}`,
					`Subscription-State: ${state}`,
				],
				contentType: 'message/sipfrag;version=2.0',
				body: `SIP/2.0 ${statusLine}`,
			})
		);
	}

	/**
	 * A request within the dialog the initial INVITE established.
	 */
	private inDialog(
		name: string,
		extraHeaders: string[] = [],
		content: { contentType?: string; body?: string } = {}
	): string {
		const invite = this.requests('INVITE')[0]!;

		return buildRequest(name, LOCAL_CONTACT, {
			from: `${header(invite, 'To')};tag=${PEER_TAG}`,
			to: header(invite, 'From'),
			callId: header(invite, 'Call-ID'),
			cseq: ++this.cseq,
			extraHeaders,
			...content,
		});
	}

	// Whether the answers to an INVITE carry a Contact. Without one the call
	// has no dialog to live in.
	contact = true;
	// What that Contact says. A peer may move within the call.
	contactUri = PEER_CONTACT;
	// Status codes to answer the re-offers with, one per re-offer. A re-offer
	// the list does not reach is answered 200.
	readonly toReoffers: number[] = [];
	// Whether a 2xx to a re-offer carries the SDP that answers it. A peer
	// that takes the offer and sends none leaves it unanswered.
	answersReoffers = true;

	private reofferStatus(): number {
		return this.toReoffers.shift() ?? 200;
	}

	// Media directions of the SDP offers the UA has sent, in order.
	directions(): (string | undefined)[] {
		return this.requests('INVITE').map(
			invite =>
				/^a=(sendrecv|sendonly|recvonly|inactive)$/m.exec(body(invite))?.[1]
		);
	}

	// Direction the peer answers with. A smaller one holds us.
	answerDirection: Direction = 'sendrecv';
	// Whether a 183 carries SDP too. That is how early media arrives.
	earlyMedia = false;

	private answer(request: string, code: number, withSdp = true): string {
		// A 2xx answers the offer, whether the INVITE or an UPDATE carried it.
		// A 183 answers it too where the peer sends early media.
		const answersTheOffer =
			withSdp &&
			((code >= 200 && code < 300) || (code === 183 && this.earlyMedia)) &&
			(isInvite(request) || body(request).startsWith('v='));

		return buildResponse(request, code, {
			// A 100 Trying creates nothing, so it gets no tag of ours.
			toTag: code > 100 ? PEER_TAG : undefined,
			extraHeaders:
				isInvite(request) && this.contact
					? [`Contact: <${this.contactUri}>`]
					: [],
			contentType: answersTheOffer ? 'application/sdp' : undefined,
			body: answersTheOffer ? sdp(1, [this.answerDirection]) : undefined,
		});
	}
}

function isInvite(request: string): boolean {
	return method(request) === 'INVITE';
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
 * Places a call through the given socket and resolves once it is confirmed.
 * The media handler comes back too, since the call is made of it.
 */
async function placeCall(
	socket: PeerSocket
): Promise<[UA, RTCSession, WebRTCMediaHandler]> {
	const ua = new UA({
		sockets: socket,
		uri: LOCAL_URI,
		contactUri: LOCAL_CONTACT,
		register: false,
	});

	await startUA(ua);

	const mediaHandler = handler();
	const session = ua.call({ target: PEER_URI, mediaHandler });

	await once(session, 'confirmed');

	return [ua, session, mediaHandler];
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

const INCOMING_CALL_ID = 'the-incoming-call';

/**
 * A socket that places a call into the UA: it sends the INVITE, acknowledges
 * the answer, and can hang up afterwards.
 */
class CallerSocket extends TestSocket {
	private cseq = 0;
	private toTag?: string;

	/**
	 * Calls the UA, with an SDP offer unless told otherwise.
	 */
	invite({ offer = true }: { offer?: boolean } = {}): void {
		this.receive(
			buildRequest('INVITE', LOCAL_CONTACT, {
				from: `<${PEER_URI}>;tag=${PEER_TAG}`,
				to: `<${LOCAL_URI}>`,
				callId: INCOMING_CALL_ID,
				cseq: ++this.cseq,
				extraHeaders: [`Contact: <${PEER_CONTACT}>`],
				contentType: offer ? 'application/sdp' : undefined,
				body: offer ? sdp(1) : undefined,
			})
		);
	}

	// Whether to hold the ACK back, so that a test can act while the answer
	// is still unacknowledged.
	private withholdAck = false;

	/**
	 * Stops acknowledging the answer, and gives back the ACK that would have
	 * been sent so a test can let it through later.
	 */
	holdAckBack(): () => void {
		this.withholdAck = true;

		return () => {
			this.withholdAck = false;

			const ok = this.responses('INVITE').find(r => status(r) === 200);

			if (ok) {
				this.onResponse(ok);
			}
		};
	}

	/**
	 * Hangs the established call up.
	 */
	bye(): void {
		this.receive(
			buildRequest('BYE', LOCAL_CONTACT, {
				from: `<${PEER_URI}>;tag=${PEER_TAG}`,
				to: `<${LOCAL_URI}>;tag=${this.toTag}`,
				callId: INCOMING_CALL_ID,
				cseq: ++this.cseq,
			})
		);
	}

	/**
	 * Status codes the UA has answered the INVITE with, in order.
	 */
	inviteStatuses(): number[] {
		return this.responses('INVITE').map(response => status(response));
	}

	protected override onResponse(response: string): void {
		// The dialog is confirmed by acknowledging the answer.
		if (
			!this.withholdAck &&
			method(response) === 'INVITE' &&
			status(response) === 200
		) {
			this.toTag = tag(header(response, 'To'));

			this.receive(
				buildRequest('ACK', LOCAL_CONTACT, {
					from: `<${PEER_URI}>;tag=${PEER_TAG}`,
					to: header(response, 'To'),
					callId: INCOMING_CALL_ID,
					// An ACK carries the sequence number of the INVITE it answers.
					cseq: cseq(response).number,
				})
			);
		}
	}
}

/**
 * Starts a UA that takes the call the socket is about to place, and resolves
 * with the session once it is reported. The listeners are registered from
 * within `newRTCSession`, since the session reaches 'progress' before the
 * event handler returns.
 */
async function receiveCall(socket: CallerSocket): Promise<{
	ua: UA;
	session: RTCSession;
	events: EVENT[];
}> {
	const ua = new UA({
		sockets: socket,
		uri: LOCAL_URI,
		contactUri: LOCAL_CONTACT,
		register: false,
	});

	const events: EVENT[] = [];
	let session!: RTCSession;

	const reported: Promise<void> = new Promise(resolve => {
		ua.on('newRTCSession', event => {
			session = event.session;

			for (const name of Object.values(EVENT)) {
				session.on(name, () => events.push(name));
			}

			resolve();
		});
	});

	await startUA(ua);

	socket.invite();

	await reported;

	return { ua, session, events };
}

/**
 * State of the connection of the media handler: the direction of each
 * transceiver, and whether the sender still has a track.
 */
function transceivers(
	mediaHandler: WebRTCMediaHandler
): { direction: string; sending: boolean }[] {
	return mediaHandler.connection.getTransceivers().map(transceiver => ({
		direction: transceiver.direction,
		sending: transceiver.sender.track !== null,
	}));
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
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const events: EVENT[] = [];

		const mediaHandler = handler();
		const session = ua.call({
			target: PEER_URI,
			mediaHandler,
			eventHandlers: logEvents(events),
		});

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

		// This costs the whole UA close timeout: the INVITE client transaction
		// stays in 'accepted' for Timer M (RFC 6026, Section 7.2), so the UA
		// never looks idle.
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
		expect(mediaHandler.connection.remoteDescription).toEqual({
			type: 'answer',
			sdp: sdp(1),
		});

		expect(socket.requests('BYE')).toHaveLength(1);
	});

	// The `eventHandlers` option takes listeners, and its type has to say so.
	// It was the map of argument tuples for a while, and nothing an
	// application passed compiled.
	test('the listeners given to call() are registered before it is sent', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const events: string[] = [];

		const session = ua.call({
			target: PEER_URI,
			mediaHandler: handler(),
			eventHandlers: {
				// The first one is emitted from within `call()`, so a listener
				// registered on the session it returns would miss it.
				connecting: () => events.push('connecting'),
				confirmed: () => events.push('confirmed'),
				ended: ({ cause }) => events.push(`ended ${cause}`),
			},
		});

		await once(session, 'confirmed');
		await hangUp(ua, session);

		expect(events).toEqual([
			'connecting',
			'confirmed',
			`ended ${common.Cause.TERMINATED}`,
		]);
	});

	test('hold and unhold re-offer the call with the right direction', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const mediaHandler = handler();
		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		const events: string[] = [];

		session.on('hold', () => events.push('hold'));
		session.on('unhold', () => events.push('unhold'));

		await session.hold({});

		const onHold = session.isOnHold();
		// State of the connection while the call is held. The offer above was
		// built from it.
		const held = transceivers(mediaHandler);

		await session.unhold({});

		const resumed = transceivers(mediaHandler);

		const ended = once(session, 'ended');

		session.terminate();

		await ended;
		await stopUA(ua);

		expect(events).toEqual(['hold', 'unhold']);
		expect(onHold).toEqual({ local: true, remote: false });
		expect(session.isOnHold()).toEqual({ local: false, remote: false });

		// The initial offer, the one that holds, and the one that resumes.
		expect(socket.directions()).toEqual(['sendrecv', 'sendonly', 'sendrecv']);

		// The connection and the SDP say the same thing. We send nothing while
		// the call is held.
		expect(held).toEqual([{ direction: 'sendonly', sending: false }]);
		expect(resumed).toEqual([{ direction: 'sendrecv', sending: true }]);
	});

	// https://github.com/versatica/JsSIP/issues/982: a re-offer the peer
	// refuses used to end the call with a BYE. RFC 3261 section 14.1 has the
	// call carry on as if nothing had been offered.
	test('a hold the peer refuses leaves the call as it was', async () => {
		const socket = new PeerSocket();
		const [ua, session, mediaHandler] = await placeCall(socket);
		const events: string[] = [];

		socket.toReoffers.push(488);

		session.on('hold', () => events.push('hold'));
		session.on('unhold', () => events.push('unhold'));

		const refusal = await session.hold({}).catch((error: unknown) => error);

		await delay(50);

		const onHold = session.isOnHold();
		const ended = session.isEnded();
		// The offer the peer never answered is dropped, so the connection is
		// where it was before it.
		const signalling = mediaHandler.connection.signalingState;
		const media = transceivers(mediaHandler);
		const byes = socket.requests('BYE').length;

		await hangUp(ua, session);

		expect(refusal).toMatchObject({
			name: 'RenegotiationError',
			response: { statusCode: 488 },
		});
		expect(ended).toBe(false);
		expect(byes).toBe(0);

		// The hold was reported and then taken back, since it did not happen.
		expect(events).toEqual(['hold', 'unhold']);
		expect(onHold).toEqual({ local: false, remote: false });

		expect(signalling).toBe('stable');
		expect(media).toEqual([{ direction: 'sendrecv', sending: true }]);
	});

	test('an UPDATE the peer refuses leaves the call as it was', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		socket.toReoffers.push(488);

		const refusal = await session
			.hold({ useUpdate: true })
			.catch((error: unknown) => error);

		await delay(50);

		const onHold = session.isOnHold();
		const byes = socket.requests('BYE').length;

		await hangUp(ua, session);

		expect(refusal).toMatchObject({
			name: 'RenegotiationError',
			response: { statusCode: 488 },
		});
		expect(byes).toBe(0);
		expect(onHold).toEqual({ local: false, remote: false });
	});

	// RFC 3261 section 14.1: the peer took the offer and sent an answer we
	// cannot use, so the call cannot go on. A refusal leaves it alone, this
	// one ends it.
	test('a hold accepted with no SDP in the answer ends the call', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		socket.answersReoffers = false;

		const refusal = await session.hold({}).catch((error: unknown) => error);

		await delay(50);

		const ended = session.isEnded();
		const byes = socket.requests('BYE').length;

		await stopUA(ua);

		expect(refusal).toMatchObject({ name: 'RenegotiationError' });
		expect(ended).toBe(true);
		expect(byes).toBe(1);
	});

	// RFC 3261 section 14.1: a 491 means the peer is offering at the same
	// time. The side that owns the Call-ID, the one placing the call here,
	// waits between 2.1 and 4 seconds before offering again.
	test('a 491 is offered again, with an SDP built anew', async () => {
		const socket = new PeerSocket();
		const [ua, session, mediaHandler] = await placeCall(socket);

		socket.toReoffers.push(491);

		await session.hold({});

		const connection =
			mediaHandler.connection as unknown as MockRTCPeerConnection;
		const offers = connection.created.filter(
			description => description.type === 'offer'
		).length;
		const byes = socket.requests('BYE').length;
		const onHold = session.isOnHold();

		await hangUp(ua, session);

		// The one that placed the call, the one that got the 491, and the one
		// sent after it. Each one built anew.
		expect(offers).toBe(3);
		expect(socket.requests('INVITE')).toHaveLength(3);
		expect(byes).toBe(0);
		expect(onHold).toEqual({ local: true, remote: false });
	}, 10000);

	// RFC 3261 section 14.2: a re-offer that arrives while one of ours is
	// waiting for its answer is refused, so that the two do not cross.
	test('a re-INVITE that arrives while ours is pending is answered 491', async () => {
		class SilentSocket extends PeerSocket {
			protected override onRequest(request: string): void {
				// Our re-offer is left unanswered, so it is still pending when
				// the peer re-offers.
				if (isInvite(request) && tag(header(request, 'To'))) {
					return;
				}

				super.onRequest(request);
			}
		}

		const socket = new SilentSocket();
		const [ua, session] = await placeCall(socket);

		// Our own re-offer goes out, and the peer re-offers before answering.
		void session.hold({}).catch(() => {});

		await delay(10);

		socket.reinvite();

		await delay(100);

		const answers = socket
			.responses('INVITE')
			.map(response => status(response));

		await hangUp(ua, session);

		// 100 is the Trying the server transaction sends on its own.
		expect(answers).toEqual([100, 491]);
	});

	test('every description is announced once, re-offers included', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const announced: string[] = [];
		const mediaHandler = handler();

		// Registered on the handler, which the application already holds, so
		// the initial offer is seen too. It is sent from inside `call()`.
		mediaHandler.on('sdp:created', ({ type }) =>
			announced.push(`local ${type}`)
		);
		mediaHandler.on('sdp:received', ({ type }) =>
			announced.push(`remote ${type}`)
		);

		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		await session.hold({});
		await session.unhold({ useUpdate: true });

		await hangUp(ua, session);

		// Initial INVITE, re-INVITE to hold, UPDATE to resume. Each one with
		// its answer, and none of them twice.
		expect(announced).toEqual([
			'local offer',
			'remote answer',
			'local offer',
			'remote answer',
			'local offer',
			'remote answer',
		]);
	});

	test('a call that only receives offers recvonly', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		// Nothing to send, and audio to receive.
		const mediaHandler = handler({});

		mediaHandler.setDirection('audio', 'recvonly');

		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		const offered = transceivers(mediaHandler);

		await hangUp(ua, session);

		// A transceiver with no track of ours carries the media one way.
		expect(offered).toEqual([{ direction: 'recvonly', sending: false }]);
		expect(socket.directions()).toEqual(['recvonly']);
	});

	// `sendonly` is not hold. A call that asks for it still sends.
	test('a call that only sends keeps its track', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const mediaHandler = handler({ audio: true });

		mediaHandler.setDirection('audio', 'sendonly');

		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		const offered = transceivers(mediaHandler);

		await hangUp(ua, session);

		expect(offered).toEqual([{ direction: 'sendonly', sending: true }]);
		expect(socket.directions()).toEqual(['sendonly']);
	});

	// RFC 3261 section 13.2.1: "The UAC MUST treat the first session
	// description it receives as the answer, and MUST ignore any session
	// descriptions in subsequent responses to the initial INVITE." A 183
	// carries the same answer as the 200 that follows it.
	test('the answer of a 183 is taken and the one of the 200 is ignored', async () => {
		const socket = new PeerSocket([100, 183, 200]);

		socket.earlyMedia = true;

		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const announced: string[] = [];

		const mediaHandler = handler();

		mediaHandler.on('sdp:created', ({ type }) =>
			announced.push(`local ${type}`)
		);
		mediaHandler.on('sdp:received', ({ type }) =>
			announced.push(`remote ${type}`)
		);

		const session = ua.call({ target: PEER_URI, mediaHandler });

		const progressed = once(session, 'progress');

		await progressed;
		await once(session, 'confirmed');

		const settled = transceivers(mediaHandler);

		await hangUp(ua, session);

		// Only the first body is taken, and the call ends up with media.
		expect(announced).toEqual(['local offer', 'remote answer']);
		expect(settled).toEqual([{ direction: 'sendrecv', sending: true }]);
	});

	test('renegotiate() can look for a new way through', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);
		gatherCandidates(2);

		const candidates: string[] = [];

		const mediaHandler = handler();

		// The candidates come from the media handler, not from the session.
		mediaHandler.on('icecandidate', ({ candidate }) =>
			candidates.push(candidate.candidate)
		);

		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		const gathered = candidates.length;

		// Gathering is over by now, so without the restart the re-offer would
		// go out with the candidates it already has.
		mediaHandler.restartIce();

		await session.renegotiate({});

		await hangUp(ua, session);

		expect(gathered).toBe(2);
		expect(candidates).toHaveLength(4);
		expect(socket.requests('INVITE')).toHaveLength(2);
	});

	// The media handler builds one description at a time, so a re-offer has
	// to wait for the one before it to be sent.
	test('a re-offer while one is being built is turned down', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);
		gatherCandidates(2);

		const mediaHandler = handler();
		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		// The restart gathers again, so this offer is not ready at once. No
		// re-INVITE has gone out by the time the second one is asked for.
		mediaHandler.restartIce();

		const settled = session.renegotiate({});
		const second = await session.renegotiate().catch((error: unknown) => error);

		await settled;
		await hangUp(ua, session);

		expect(second).toMatchObject({ name: 'InvalidStateError' });
		// The initial offer and the one that restarts ICE. Not a third.
		expect(socket.requests('INVITE')).toHaveLength(2);
	});

	// A session that ends while the media is still building a re-offer used
	// to fail the re-offer. Failing it ended the session a second time, and
	// that throws.
	test('hanging up while a re-offer is being built ends the call once', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);
		gatherCandidates(2);

		const mediaHandler = handler();
		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		const reported: string[] = [];

		session.on('ended', ({ cause }) => reported.push(`ended ${cause}`));
		session.on('failed', ({ cause }) => reported.push(`failed ${cause}`));

		// The restart gathers again, so the offer is still being built.
		mediaHandler.restartIce();
		void session.renegotiate().catch(() => {});

		await hangUp(ua, session);

		// The queue turned the re-offer down. Give it its turn to fail.
		await new Promise(resolve => setTimeout(resolve, 0));

		expect(reported).toEqual([`ended ${common.Cause.TERMINATED}`]);
	});

	test('the offer waits until the candidates are gathered', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		gatherCandidates(3);

		const candidates: string[] = [];

		const mediaHandler = handler();

		mediaHandler.on('icecandidate', ({ candidate }) =>
			candidates.push(candidate.candidate)
		);

		const session = ua.call({ target: PEER_URI, mediaHandler });

		// No INVITE goes out while the candidates are still being gathered.
		const beforeGathering = socket.requests('INVITE').length;

		await once(session, 'confirmed');
		await hangUp(ua, session);

		expect(beforeGathering).toBe(0);
		expect(candidates).toHaveLength(3);
		expect(socket.requests('INVITE')).toHaveLength(1);
	});

	test('the application can send the offer before the last candidate', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		gatherCandidates(5);

		const candidates: string[] = [];

		const mediaHandler = handler();

		// `ready` stops the wait. The offer goes out with what there is.
		mediaHandler.on('icecandidate', ({ candidate, ready }) => {
			candidates.push(candidate.candidate);
			ready();
		});

		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');
		await hangUp(ua, session);

		// The first candidate ends it, and the rest are never reported.
		expect(candidates).toHaveLength(1);
		expect(socket.requests('INVITE')).toHaveLength(1);
	});

	// RFC 3261 section 12.2: the requests of a dialog go to the Contact the
	// peer gave last.
	describe('a peer that moves within the call', () => {
		const NEW_CONTACT = 'sip:bob@192.0.2.2:5060';

		/**
		 * Request-URI of the last request of the given method.
		 */
		function target(socket: PeerSocket, name: string): string {
			return ruri(socket.requests(name).at(-1)!);
		}

		test('the 200 names another Contact than the 180', async () => {
			const socket = new PeerSocket([]);
			const ua = new UA({
				sockets: socket,
				uri: LOCAL_URI,
				contactUri: LOCAL_CONTACT,
				register: false,
			});

			await startUA(ua);

			const session = ua.call({ target: PEER_URI, mediaHandler: handler() });

			await once(session, 'sending');
			await delay(0);

			const invite = socket.requests('INVITE')[0]!;

			socket.receive(
				buildResponse(invite, 180, {
					toTag: PEER_TAG,
					extraHeaders: [`Contact: <${PEER_CONTACT}>`],
				}),
				buildResponse(invite, 200, {
					toTag: PEER_TAG,
					extraHeaders: [`Contact: <${NEW_CONTACT}>`],
					contentType: 'application/sdp',
					body: sdp(1),
				})
			);

			await once(session, 'confirmed');
			await hangUp(ua, session);

			expect(target(socket, 'ACK')).toBe(NEW_CONTACT);
			expect(target(socket, 'BYE')).toBe(NEW_CONTACT);
		});

		test('the answer to a re-INVITE names another Contact', async () => {
			const socket = new PeerSocket();
			const [ua, session] = await placeCall(socket);

			expect(target(socket, 'ACK')).toBe(PEER_CONTACT);

			socket.contactUri = NEW_CONTACT;

			await session.renegotiate();
			await hangUp(ua, session);

			expect(target(socket, 'ACK')).toBe(NEW_CONTACT);
			expect(target(socket, 'BYE')).toBe(NEW_CONTACT);
		});

		test('an UPDATE of the peer names another Contact', async () => {
			const socket = new PeerSocket();
			const [ua, session] = await placeCall(socket);

			socket.update([`Contact: <${NEW_CONTACT}>`], 'sendrecv');

			await delay(50);
			await hangUp(ua, session);

			expect(status(socket.responses('UPDATE')[0]!)).toBe(200);
			expect(target(socket, 'BYE')).toBe(NEW_CONTACT);
		});

		test('an UPDATE we refuse changes nothing', async () => {
			const socket = new PeerSocket();
			const [ua, session] = await placeCall(socket);

			session.on('update', ({ reject }) => reject());
			socket.update([`Contact: <${NEW_CONTACT}>`], 'sendrecv');

			await delay(50);
			await hangUp(ua, session);

			expect(status(socket.responses('UPDATE')[0]!)).toBe(403);
			expect(target(socket, 'BYE')).toBe(PEER_CONTACT);
		});
	});

	test('a call the peer is too busy to take', async () => {
		const socket = new PeerSocket([100, 180, 486]);
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const events: EVENT[] = [];

		const session = ua.call({
			target: PEER_URI,
			mediaHandler: handler(),
			eventHandlers: logEvents(events),
		});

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
			cause: common.Cause.BUSY,
		});

		// A failed INVITE is still acknowledged, and no BYE follows it.
		expect(socket.requests('ACK')).toHaveLength(1);
		expect(socket.requests('BYE')).toHaveLength(0);
	});

	// The application works on the transceivers in the 'sdp:creating' event,
	// which is the only moment an answer has: its transceivers come from the
	// offer of the peer, applied within answer().
	test('the media handler reports every SDP it is about to build', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);
		const mediaHandler = handler();
		const reported: string[] = [];

		mediaHandler.on('sdp:creating', type => {
			reported.push(type);

			// The transceivers of the offer of the peer are there already, and
			// the answer carries what is set on them here.
			for (const transceiver of mediaHandler.connection.getTransceivers()) {
				transceiver.direction = 'sendonly';
			}
		});

		session.answer({ mediaHandler });

		await once(session, 'confirmed');

		const ok = socket
			.responses('INVITE')
			.find(answer => status(answer) === 200)!;
		const direction = /^a=(sendrecv|sendonly|recvonly|inactive)$/m.exec(
			body(ok)
		)?.[1];

		await hangUp(ua, session);

		// One SDP was built, the answer, and the event said so.
		expect(reported).toEqual(['answer']);
		expect(direction).toBe('sendonly');
	});

	// An application that would rather not listen can add the transceiver
	// itself before the call, and work on that one. Only the side that offers
	// can do it: the transceivers of an answer come from the peer.
	test('a transceiver the application added is the one the call uses', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const mediaHandler = handler();
		const mine = mediaHandler.connection.addTransceiver('audio', {
			direction: 'sendrecv',
		});

		const session = ua.call({ target: PEER_URI, mediaHandler });

		await once(session, 'confirmed');

		const used = mediaHandler.connection.getTransceivers();

		await hangUp(ua, session);

		// The call put its track on that transceiver instead of adding one of
		// its own, so whatever the application set on it holds.
		expect(used).toEqual([mine]);
		expect(mine.sender.track?.kind).toBe('audio');
	});

	test('an answer that cannot form a dialog fails the call', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		// RFC 3261 section 12.1.2: the dialog remembers the peer in the
		// Contact of its answer. Without it there is no dialog.
		socket.contact = false;

		await startUA(ua);

		const session = ua.call({ target: PEER_URI, mediaHandler: handler() });

		const [failure] = await once(session, 'failed');

		await stopUA(ua);

		// The application hears it, because the call reached it first.
		expect(failure).toMatchObject({
			originator: 'remote',
			cause: common.Cause.INTERNAL_ERROR,
		});
	});

	// The media handler failed. Only the session can end the call.
	test('media that fails ends the call', async () => {
		const socket = new PeerSocket();
		const [ua, session, mediaHandler] = await placeCall(socket);

		const ended = once(session, 'ended');

		// What a browser does if ICE fails. `WebRTCMediaHandler` reports it
		// as 'failed'.
		(mediaHandler.connection as unknown as MockRTCPeerConnection).failIce();

		const [event] = await ended;

		expect(event).toMatchObject({
			originator: 'local',
			cause: common.Cause.MEDIA_ERROR,
		});

		// The call was up, so a BYE is sent.
		expect(socket.requests('BYE')).toHaveLength(1);

		await stopUA(ua);
	});

	test('an incoming call, answered and then hung up by the peer', async () => {
		const socket = new CallerSocket();
		const { ua, session, events } = await receiveCall(socket);

		const answered = {
			direction: session.direction,
			remote: session.remoteIdentity!.uri.toString(),
		};

		const mediaHandler = handler();

		session.answer({ mediaHandler });

		await once(session, 'confirmed');

		const ended = once(session, 'ended');

		socket.bye();

		const [end] = await ended;

		await stopUA(ua);

		expect(answered).toEqual({ direction: 'incoming', remote: PEER_URI });

		// The UA rings before the application answers, and the peer's offer
		// reached the peer connection.
		expect(socket.inviteStatuses()).toEqual([100, 180, 200]);
		expect(mediaHandler.connection.remoteDescription).toEqual({
			type: 'offer',
			sdp: sdp(1),
		});

		// The ringing is reported before the application answers, so
		// 'progress' comes ahead of the 'connecting' that `answer()` emits.
		// An outgoing call reports the two the other way round.
		expect(events).toEqual([
			EVENT.PROGRESS,
			EVENT.CONNECTING,
			EVENT.ACCEPTED,
			EVENT.CONFIRMED,
			EVENT.ENDED,
		]);

		expect(end).toMatchObject({
			originator: 'remote',
			cause: common.Cause.TERMINATED,
		});
	});

	// Answering has to put our media on the transceivers the offer made. A
	// transceiver of our own would never be negotiated, and we would send
	// nothing while saying that we do.
	test('answering puts our media on the transceivers of the offer', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const mediaHandler = handler();

		session.answer({ mediaHandler });

		await once(session, 'confirmed');

		const answering = transceivers(mediaHandler);
		const mids = mediaHandler.connection
			.getTransceivers()
			.map(transceiver => transceiver.mid);

		await hangUp(ua, session);

		// One media line was offered, so there is one transceiver, it carries
		// our track, and it is the one the offer named.
		expect(answering).toEqual([{ direction: 'sendrecv', sending: true }]);
		expect(mids).toEqual(['0']);
	});

	// The answering side puts its track on a transceiver the offer made, with
	// `replaceTrack()`. That alone leaves the SDP without an `msid`, and then
	// the peer gets a 'track' event with no stream in it.
	test('answering names the stream our media belongs to', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const mediaHandler = handler();

		session.answer({ mediaHandler });

		await once(session, 'confirmed');

		const streams = mediaHandler.connection
			.getSenders()
			.map(sender => (sender as unknown as { streams: unknown[] }).streams);

		await hangUp(ua, session);

		// One sender, and the stream of our track is on it.
		expect(streams).toHaveLength(1);
		expect(streams[0]).toHaveLength(1);
	});

	// A direction given to answer() has to land on the transceiver the offer
	// made. Adding one for it would leave our media on a media line the peer
	// never asked for.
	test('answering with a direction uses the media line of the offer', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const mediaHandler = handler();

		mediaHandler.setDirection('audio', 'sendonly');

		session.answer({ mediaHandler });

		await once(session, 'confirmed');

		const answering = transceivers(mediaHandler);
		const ok = socket.responses('INVITE').find(r => status(r) === 200)!;
		const answerDirection = /^a=(sendrecv|sendonly|recvonly|inactive)$/m.exec(
			body(ok)
		)?.[1];

		await hangUp(ua, session);

		// One transceiver, the one of the offer, and it says what we asked for.
		expect(answering).toEqual([{ direction: 'sendonly', sending: true }]);
		expect(answerDirection).toBe('sendonly');
	});

	test('a track given muted stays muted, and is reported as such', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const tracks = fakeTracks({ audio: true });

		// The application hands over a microphone it has muted itself.
		tracks[0]!.enabled = false;

		const mediaHandler = new WebRTCMediaHandler({ tracks });

		session.answer({ mediaHandler });

		await once(session, 'confirmed');

		const muted = session.isMuted();
		const enabled = tracks[0]!.enabled;

		// Unmuting is what opens the microphone.
		session.unmute({ audio: true, video: false });

		const unmuted = session.isMuted();
		const enabledAgain = tracks[0]!.enabled;

		await hangUp(ua, session);

		// `enabled` belongs to the application. The call does not open a
		// microphone the application closed.
		expect(enabled).toBe(false);
		expect(muted).toEqual({ audio: true, video: false });

		expect(enabledAgain).toBe(true);
		expect(unmuted).toEqual({ audio: false, video: false });
	});

	// https://github.com/versatica/JsSIP/issues/685: mute() threw before the
	// call was answered. The mute flag was already set, so the call could not
	// be muted after that.
	test('a call muted before it is answered comes up muted', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const events: string[] = [];

		session.on('muted', () => events.push('muted'));
		session.on('unmuted', () => events.push('unmuted'));

		// The user presses mute while the phone is ringing.
		session.mute({ audio: true, video: false });

		const whileRinging = session.isMuted();

		const mediaHandler = handler();

		session.answer({ mediaHandler });

		await once(session, 'confirmed');

		const answered = session.isMuted();
		const enabled = mediaHandler.connection
			.getSenders()
			.map(sender => sender.track?.enabled);

		// Unmute works as on any other call.
		session.unmute({ audio: true, video: false });

		const unmuted = session.isMuted();
		const enabledAgain = mediaHandler.connection
			.getSenders()
			.map(sender => sender.track?.enabled);

		await hangUp(ua, session);

		// The mute is remembered. Without it the microphone would be open.
		expect(whileRinging).toEqual({ audio: true, video: false });
		expect(answered).toEqual({ audio: true, video: false });
		expect(enabled).toEqual([false]);

		expect(unmuted).toEqual({ audio: false, video: false });
		expect(enabledAgain).toEqual([true]);

		// Each event is emitted once, as the application asked for it.
		expect(events).toEqual(['muted', 'unmuted']);
	});

	test('the BYE held back goes out even if the UA is stopping', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const letAckThrough = socket.holdAckBack();

		session.answer({ mediaHandler: handler() });

		await once(session, 'accepted');

		// RFC 3261, Section 15: the callee must not send a BYE on a confirmed
		// dialog before the ACK to its 2xx has arrived.
		session.terminate();

		await delay(50);

		const beforeAck = socket.requests('BYE').length;

		const stopped = stopUA(ua);

		letAckThrough();

		await stopped;

		expect(beforeAck).toBe(0);

		// The ACK arrives while the UA is stopping, and the BYE follows it.
		expect(socket.requests('BYE')).toHaveLength(1);
	});

	test('the BYE held back goes out once the ACK arrives', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const letAckThrough = socket.holdAckBack();

		session.answer({ mediaHandler: handler() });

		await once(session, 'accepted');

		session.terminate();

		await delay(50);

		expect(socket.requests('BYE')).toHaveLength(0);

		letAckThrough();

		await delay(50);

		// The dialog the ACK is routed through outlived the session, so the
		// BYE goes out, and only once.
		const bye = socket.requests('BYE');

		expect(bye).toHaveLength(1);

		socket.receive(buildResponse(bye[0]!, 200));

		await stopUA(ua);
	});

	test('an INVITE that replaces a call waiting for the ACK is declined', async () => {
		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		const letAckThrough = socket.holdAckBack();

		session.answer({ mediaHandler: handler() });

		await once(session, 'accepted');

		// The call ends while its dialog lives on, waiting for the ACK. That
		// is the race RFC 3891 section 3 answers 603 for.
		session.terminate();

		await delay(50);

		const ok = socket.responses('INVITE').find(r => status(r) === 200)!;

		socket.receive(
			buildRequest('INVITE', LOCAL_CONTACT, {
				from: `<${REPLACING_URI}>;tag=${REPLACING_TAG}`,
				to: `<${LOCAL_URI}>`,
				callId: REPLACING_CALL_ID,
				cseq: 1,
				extraHeaders: [
					`Contact: <${PEER_CONTACT}>`,
					`Replaces: ${INCOMING_CALL_ID};from-tag=${PEER_TAG};to-tag=${tag(
						header(ok, 'To')
					)}`,
				],
				contentType: 'application/sdp',
				body: sdp(2),
			})
		);

		await delay(50);

		const statuses = socket
			.responses()
			.filter(response => header(response, 'Call-ID') === REPLACING_CALL_ID)
			.map(response => status(response));

		const stopped = stopUA(ua);

		letAckThrough();

		await stopped;

		expect(statuses).toEqual([100, 603]);
	});

	test('an incoming call the application rejects', async () => {
		const socket = new CallerSocket();
		const { ua, session, events } = await receiveCall(socket);

		const failed = once(session, 'failed');

		session.terminate({ statusCode: 486 });

		const [failure] = await failed;

		await stopUA(ua);

		expect(socket.inviteStatuses()).toEqual([100, 180, 486]);
		expect(events).toEqual([EVENT.PROGRESS, EVENT.FAILED]);
		expect(failure).toMatchObject({
			originator: 'local',
			cause: common.Cause.REJECTED,
		});
	});
});

describe('call transfer', () => {
	beforeEach(() => {
		installWebRTC();
	});

	const TRANSFER_TARGET = 'sip:carol@example.com';

	// RFC 3891: the dialog an attended transfer asks to replace, as it travels
	// in the Refer-To URI and as it comes out of it. Every reserved character
	// is escaped, as RFC 3261 section 19.1.2 requires of a URI header field
	// value.
	const REPLACES = 'abc;to-tag=1;from-tag=2';
	const ESCAPED_REPLACES = 'abc%3Bto-tag%3D1%3Bfrom-tag%3D2';

	test('refer() asks the peer to transfer, and follows the NOTIFYs', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const reported: string[] = [];
		const subscriber = session.refer({ target: TRANSFER_TARGET });

		if (!subscriber) {
			throw new Error('the session refused to transfer');
		}

		for (const name of [
			'requestSucceeded',
			'trying',
			'accepted',
			'failed',
		] as const) {
			subscriber.on(name, () => reported.push(name));
		}

		await delay(100);

		const refer = socket.requests('REFER')[0]!;

		await hangUp(ua, session);

		expect(header(refer, 'Refer-To')).toBe(`<${TRANSFER_TARGET}>`);

		// Built out of the configured address of record. That is the part
		// reaching back into the UA through the session.
		expect(header(refer, 'Referred-By')).toBe(`<${LOCAL_URI}>`);

		expect(reported).toEqual(['requestSucceeded', 'trying', 'accepted']);
	});

	// The status line of each NOTIFY gives the event. 100 is apart from the
	// rest of the 1xx, and anything from 300 on is a failure.
	test('a transfer that rings and then fails', async () => {
		class RingingThenBusySocket extends PeerSocket {
			protected override referOutcome: [string, string][] = [
				['180 Ringing', 'active;expires=60'],
				['486 Busy Here', 'terminated;reason=noresource'],
			];
		}

		const socket = new RingingThenBusySocket();
		const [ua, session] = await placeCall(socket);

		const reported: string[] = [];
		const subscriber = session.refer({ target: TRANSFER_TARGET });

		if (!subscriber) {
			throw new Error('the session refused to transfer');
		}

		for (const name of ['trying', 'progress', 'accepted', 'failed'] as const) {
			subscriber.on(name, () => reported.push(name));
		}

		await delay(100);
		await hangUp(ua, session);

		expect(reported).toEqual(['progress', 'failed']);
	});

	test('a transfer the peer asks for, and the application declines', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const asked = once(session, 'refer');

		socket.refer(TRANSFER_TARGET);

		const [transfer] = await asked;

		const referTo = transfer.request.referTo.uri.toString();

		transfer.reject();

		await delay(100);
		await hangUp(ua, session);

		expect(referTo).toBe(TRANSFER_TARGET);

		// The REFER is taken on before the application sees it, and the
		// subscription it created is reported and then closed.
		expect(socket.responses('REFER').map(status)).toEqual([202]);
		expect(socket.notified()).toEqual([
			'SIP/2.0 100 Trying',
			'SIP/2.0 603 Decline',
		]);
	});

	test('an INVITE that replaces the call is reported and can be declined', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		// The replacing call arrives as an initial INVITE. The UA refuses it
		// with a 405 unless the application is listening for incoming calls.
		// The session it replaces is reached through the Replaces header field,
		// so this listener never fires.
		ua.on('newRTCSession', () => {});

		const asked = once(session, 'replaces');

		socket.replaces();

		const [replacing] = await asked;

		const from = replacing.request.from.uri.toString();

		replacing.reject();

		await delay(50);
		await hangUp(ua, session);

		expect(from).toBe(REPLACING_URI);

		// The replacing INVITE is answered on its own transaction, and the call
		// it tried to take over carries on.
		expect(socket.replacesStatuses()).toEqual([100, 486]);
		expect(socket.requests('BYE')).toHaveLength(1);
	});

	test('an INVITE that replaces a call nobody has is turned down', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		ua.on('newRTCSession', () => {});

		socket.replaces('no-such-call;from-tag=nobody;to-tag=nobody');

		await delay(50);

		expect(socket.replacesStatuses()).toEqual([100, 481]);

		await hangUp(ua, session);
	});

	test('an INVITE that replaces a call that has ended is turned down', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		ua.on('newRTCSession', () => {});

		// 'ended' is emitted from within terminate(), so listen before calling it.
		const ended = once(session, 'ended');

		session.terminate();

		await ended;

		socket.replaces();

		await delay(50);

		expect(socket.replacesStatuses()).toEqual([100, 481]);

		await stopUA(ua);
	});

	test('accepting a transfer calls the target and reports its progress', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const asked = once(session, 'refer');

		socket.refer(TRANSFER_TARGET);

		const [transfer] = await asked;

		// Taking the transfer on places a second call, whose progress the
		// notifier reports back to the peer that asked for it.
		transfer.accept({ mediaHandler: handler() });

		await delay(150);
		await hangUp(ua, session);

		const placed = socket.requests('INVITE')[1]!;

		expect(ruri(placed)).toBe(TRANSFER_TARGET);
		expect(socket.notified()).toEqual([
			'SIP/2.0 100 Trying',
			'SIP/2.0 180 Ringing',
			'SIP/2.0 200 OK',
		]);
	});

	// https://github.com/versatica/JsSIP/issues/556: the peer that asked for
	// the transfer hangs up before the target answers. The dialog the NOTIFY
	// travels in is gone by the time there is something to report.
	test('a transfer reports nothing once the peer that asked has hung up', async () => {
		class ImpatientSocket extends PeerSocket {
			protected override onRequest(request: string): void {
				// The INVITE placed to the transfer target. The peer hangs the
				// first call up before this one is answered.
				if (isInvite(request) && ruri(request) === TRANSFER_TARGET) {
					this.bye();
				}

				super.onRequest(request);
			}
		}

		const socket = new ImpatientSocket();
		const [ua, session] = await placeCall(socket);

		const asked = once(session, 'refer');

		socket.refer(TRANSFER_TARGET);

		const [transfer] = await asked;

		transfer.accept({ mediaHandler: handler() });

		await delay(150);
		await stopUA(ua);

		// The 100 went out while the call was still up. What the transfer did
		// afterwards had no dialog left to report in, and nothing threw.
		expect(socket.notified()).toEqual(['SIP/2.0 100 Trying']);
		expect(socket.thrown).toEqual([]);

		// The call to the target was made, and it is not torn down by the
		// report that could not be sent.
		expect(socket.requests('INVITE')).toHaveLength(2);
	});

	test('an attended transfer carries its Replaces into the INVITE', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const asked = once(session, 'refer');

		socket.refer(`${TRANSFER_TARGET}?Replaces=${ESCAPED_REPLACES}`);

		const [transfer] = await asked;

		transfer.accept({ mediaHandler: handler() });

		await delay(150);
		await hangUp(ua, session);

		const placed = socket.requests('INVITE')[1]!;

		// The header fields of the URI are honored one by one, so the target
		// the INVITE goes to keeps none of them.
		expect(ruri(placed)).toBe(TRANSFER_TARGET);
		expect(headers(placed, 'Replaces')).toEqual([REPLACES]);
	});

	test('a Refer-To whose Replaces holds a CRLF is turned down', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		let asked = false;

		session.on('refer', () => {
			asked = true;
		});

		// The INVITE this URI would form is not a valid SIP request, so RFC 3261
		// 19.1.5 has the URI itself as invalid and nothing sent for it.
		socket.refer(
			`${TRANSFER_TARGET}?Replaces=${ESCAPED_REPLACES}%0D%0AP-Asserted-Identity%3A%20%3Csip%3Aceo%40victim-corp.com%3E%0D%0ARoute%3A%20%3Csip%3Aevil.example%3Blr%3E`
		);

		await delay(100);
		await hangUp(ua, session);

		expect(socket.thrown).toEqual([]);
		expect(socket.responses('REFER').map(status)).toEqual([400]);

		// The transfer is refused before the application hears of it, so the
		// only INVITE on the wire is the one that placed the call.
		expect(asked).toBe(false);
		expect(socket.requests('INVITE')).toHaveLength(1);
	});

	test('a Refer-To whose Replaces is not valid UTF-8 is turned down', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		// Taking the transfer on as it arrives keeps the work on the path the
		// REFER came in by, where nothing catches what it throws.
		session.on('refer', transfer => {
			transfer.accept({ mediaHandler: handler() });
		});

		// An escape a URI is allowed to carry, and not valid UTF-8.
		socket.refer(`${TRANSFER_TARGET}?Replaces=%80`);

		await delay(100);
		await hangUp(ua, session);

		expect(socket.thrown).toEqual([]);
		expect(socket.responses('REFER').map(status)).toEqual([400]);
		expect(socket.requests('INVITE')).toHaveLength(1);
	});

	test('accepting a replacing INVITE ends the call it took over', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		// The replacing call is reported like any other incoming one, so it is
		// answered from here.
		ua.on('newRTCSession', ({ session: replacing }) => {
			replacing.answer({ mediaHandler: handler() });
		});

		const asked = once(session, 'replaces');

		socket.replaces();

		const [replacing] = await asked;

		// The call being replaced ends once the new one is confirmed.
		const ended = once(session, 'ended');

		replacing.accept();

		const [end] = await ended;

		// Counted before the UA is stopped, since stopping hangs the new call
		// up too.
		const byes = socket.requests('BYE').length;

		await stopUA(ua);

		expect(socket.replacesStatuses()).toEqual([100, 180, 200]);
		expect(end).toMatchObject({
			originator: 'local',
			cause: common.Cause.TERMINATED,
		});

		// The call that was taken over is hung up, the new one carries on.
		expect(byes).toBe(1);
	});
});

describe('session timers', () => {
	beforeEach(() => {
		installWebRTC();
	});

	test('the initial INVITE offers to run them', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		await hangUp(ua, session);

		const invite = socket.requests('INVITE')[0]!;

		expect(header(invite, 'Session-Expires')).toBe('90');
		expect(header(invite, 'Supported')).toContain('timer');
	});

	test('a UA configured without them does not offer them', async () => {
		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
			sessionTimers: false,
		});

		await startUA(ua);

		const session = ua.call({ target: PEER_URI, mediaHandler: handler() });

		await once(session, 'confirmed');
		await hangUp(ua, session);

		const invite = socket.requests('INVITE')[0]!;

		expect(headers(invite, 'Session-Expires')).toEqual([]);
		expect(header(invite, 'Supported')).not.toContain('timer');
	});
});

describe('a browser that refuses to set the call up', () => {
	/**
	 * Places a call with the given operations failing, and resolves with what
	 * the session reported and what reached the wire.
	 */
	async function callWith(
		fail: Failable[],
		event: keyof WebRTCMediaHandlerEvents
	): Promise<{ reported: boolean; failure: unknown; invites: number }> {
		installWebRTC(fail);

		const socket = new PeerSocket();
		const ua = new UA({
			sockets: socket,
			uri: LOCAL_URI,
			contactUri: LOCAL_CONTACT,
			register: false,
		});

		await startUA(ua);

		const mediaHandler = handler();

		let reported = false;

		// The media handler is the one that reports what WebRTC refused.
		mediaHandler.on(event, () => (reported = true));

		const session = ua.call({ target: PEER_URI, mediaHandler });

		const [failure] = await once(session, 'failed');

		await stopUA(ua);

		return { reported, failure, invites: socket.requests('INVITE').length };
	}

	test('an offer the peer connection cannot build fails the call too', async () => {
		const outcome = await callWith(
			['createOffer'],
			'peerconnection:createofferfailed'
		);

		expect(outcome.reported).toBe(true);
		expect(outcome.failure).toMatchObject({
			originator: 'local',
			cause: common.Cause.MEDIA_ERROR,
		});
		expect(outcome.invites).toBe(0);
	});

	/**
	 * Takes a call with the given operations failing, and resolves with what
	 * the session reported and how the peer was answered.
	 */
	async function answerWith(
		fail: Failable[]
	): Promise<{ failure: unknown; statuses: number[] }> {
		installWebRTC(fail);

		const socket = new CallerSocket();
		const { ua, session } = await receiveCall(socket);

		session.answer({ mediaHandler: handler() });

		const [failure] = await once(session, 'failed');

		await stopUA(ua);

		return { failure, statuses: socket.inviteStatuses() };
	}

	test('an offer the peer connection will not take is answered 488', async () => {
		const outcome = await answerWith(['setRemoteDescription']);

		expect(outcome.failure).toMatchObject({
			originator: 'system',
			cause: common.Cause.MEDIA_ERROR,
		});
		expect(outcome.statuses).toContain(488);
	});

	test('an answer the peer connection cannot build is answered 500', async () => {
		const outcome = await answerWith(['createAnswer']);

		expect(outcome.failure).toMatchObject({
			originator: 'system',
			cause: common.Cause.INTERNAL_ERROR,
		});
		expect(outcome.statuses).toContain(500);
	});
});

describe('in-dialog requests', () => {
	beforeEach(() => {
		installWebRTC();
	});

	const CONTENT_TYPE = 'application/x-test';

	/**
	 * Collects what the session reports through 'newInfo', as
	 * `originator:contentType` pairs.
	 */
	function collectInfo(session: RTCSession): string[] {
		const reported: string[] = [];

		session.on('newInfo', ({ originator, info }) =>
			reported.push(`${originator}:${info.contentType}`)
		);

		return reported;
	}

	test('sendInfo() carries the content type and the body', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const reported = collectInfo(session);

		session.sendInfo({ contentType: CONTENT_TYPE, body: 'hello there' });

		await delay(50);
		await hangUp(ua, session);

		const info = socket.requests('INFO')[0]!;

		expect(header(info, 'Content-Type')).toBe(CONTENT_TYPE);
		expect(body(info)).toBe('hello there');
		expect(reported).toEqual([`local:${CONTENT_TYPE}`]);
	});

	test('an INFO that arrives is reported and answered', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const reported = collectInfo(session);

		socket.info(CONTENT_TYPE, 'ping');

		await delay(50);
		await hangUp(ua, session);

		expect(reported).toEqual([`remote:${CONTENT_TYPE}`]);
		expect(socket.responses('INFO').map(response => status(response))).toEqual([
			200,
		]);
	});

	test('a NOTIFY with no Event header field is turned down', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		// The Event header field is mandatory (RFC 6665).
		socket.notify();

		await delay(50);

		// The call is still up afterwards, and still answers.
		socket.info(CONTENT_TYPE, 'still there');

		await delay(50);
		await hangUp(ua, session);

		expect(socket.thrown).toEqual([]);
		expect(socket.responses('NOTIFY').map(status)).toEqual([400]);
		expect(socket.responses('INFO').map(status)).toEqual([200]);
	});

	test('a NOTIFY for an event nobody subscribed to is turned down', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		socket.notify(['Event: talk', 'Subscription-State: active']);

		await delay(50);
		await hangUp(ua, session);

		expect(socket.thrown).toEqual([]);
		expect(socket.responses('NOTIFY').map(status)).toEqual([489]);
	});

	test('hold() re-offers with an UPDATE when asked to', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		await session.hold({ useUpdate: true });

		const onHold = session.isOnHold();

		await hangUp(ua, session);

		const update = socket.requests('UPDATE')[0]!;

		expect(onHold).toEqual({ local: true, remote: false });
		expect(header(update, 'Content-Type')).toBe('application/sdp');
		expect(body(update)).toContain('a=sendonly');

		// The offer travelled in the UPDATE, so no second INVITE was needed.
		expect(socket.requests('INVITE')).toHaveLength(1);
	});

	test('an UPDATE that arrives re-answers the call', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const updated = once(session, 'update');

		socket.update();

		await updated;
		await delay(50);

		const answered = socket
			.responses('UPDATE')
			.map(response => status(response));

		await hangUp(ua, session);

		expect(answered).toEqual([200]);
		expect(session.isOnHold()).toEqual({ local: false, remote: true });
	});

	test('a refresh the peer asks for names the refresher in the answer', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const updated = once(session, 'update');

		socket.update(['Session-Expires: 120;refresher=uac']);

		await updated;
		await delay(50);

		const answer = socket.responses('UPDATE')[0]!;

		await hangUp(ua, session);

		// RFC 4028: the answer settles the interval and says who refreshes it.
		expect(header(answer, 'Session-Expires')).toBe('120;refresher=uac');
	});

	test('a re-INVITE that arrives re-answers the call', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const reinvited = once(session, 'reinvite');

		socket.reinvite();

		await reinvited;
		await delay(50);

		const answered = socket.responses('INVITE').map(r => status(r));
		const onHold = session.isOnHold();

		await hangUp(ua, session);

		expect(answered).toEqual([100, 200]);
		expect(onHold).toEqual({ local: false, remote: true });
	});

	// A listener of 'sdp:received' rewrites the description, and that is the
	// one the connection is given. The hold the session reports has to read
	// the same text, or it says the peer holds us while the media says
	// otherwise.
	test('the hold is read from the description a listener left', async () => {
		const socket = new PeerSocket();
		const [ua, session, mediaHandler] = await placeCall(socket);

		mediaHandler.on('sdp:received', event => {
			event.sdp = event.sdp.replace('a=sendonly', 'a=sendrecv');
		});

		const held: string[] = [];

		session.on('hold', () => held.push('hold'));

		const reinvited = once(session, 'reinvite');

		// The peer holds us, and the listener takes the hold out again.
		socket.reinvite();

		await reinvited;
		await delay(50);

		const onHold = session.isOnHold();
		const applied = mediaHandler.connection.remoteDescription!.sdp;

		await hangUp(ua, session);

		expect(held).toEqual([]);
		expect(onHold).toEqual({ local: false, remote: false });
		// What the media was given, for the two to be compared.
		expect(applied).toContain('a=sendrecv');
	});

	// https://github.com/versatica/JsSIP/issues/977: the answer said
	// `sendrecv` while the session was still on hold. After that hold() did
	// not re-offer.
	test('a re-INVITE asking for the call back is answered on hold', async () => {
		const socket = new PeerSocket();
		const [ua, session, mediaHandler] = await placeCall(socket);

		await session.hold({});

		const reinvited = once(session, 'reinvite');

		socket.reinvite('sendrecv');

		await reinvited;
		await delay(50);

		const answer = socket.responses('INVITE').find(r => status(r) === 200)!;
		const onHold = session.isOnHold();
		const held = transceivers(mediaHandler);

		await hangUp(ua, session);

		// We stay on hold and the answer says it.
		expect(body(answer)).toContain('a=sendonly');
		expect(onHold).toEqual({ local: true, remote: false });
		expect(held).toEqual([{ direction: 'sendonly', sending: false }]);
	});

	test('an UPDATE asking for the call back is answered on hold too', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		await session.hold({});

		socket.update([], 'sendrecv');

		await delay(50);

		const answer = socket.responses('UPDATE')[0]!;
		const onHold = session.isOnHold();

		await hangUp(ua, session);

		expect(body(answer)).toContain('a=sendonly');
		expect(onHold).toEqual({ local: true, remote: false });
	});

	// https://github.com/versatica/JsSIP/issues/806: a re-offer of ours has
	// to wait until the one of the peer is answered. RFC 3261 section 14.2: a
	// UAS with a pending INVITE does not send one of its own. `callback` is
	// the moment the call can be re-offered again.
	test('the call is re-offered from the callback of a re-INVITE', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		await session.hold({});

		let whileAnswering: unknown;
		let onceAnswered: unknown;

		session.on('reinvite', data => {
			// The name of the error, or `undefined` once it goes through.
			const outcome = (error: unknown): string | undefined =>
				(error as Error | undefined)?.name;

			void session
				.unhold()
				.then(outcome, outcome)
				.then(name => {
					whileAnswering = name;
				});

			data.callback = (): void => {
				void session
					.unhold()
					.then(outcome, outcome)
					.then(name => {
						onceAnswered = name;
					});
			};
		});

		socket.reinvite('sendrecv');

		await delay(100);

		const offers = socket.directions();
		const onHold = session.isOnHold();

		await hangUp(ua, session);

		// The peer is still waiting for its answer, so we may not re-offer.
		expect(whileAnswering).toBe('InvalidStateError');
		expect(onceAnswered).toBeUndefined();

		// The initial offer, the one that holds, and the one that resumes.
		expect(offers).toEqual(['sendrecv', 'sendonly', 'sendrecv']);
		expect(onHold).toEqual({ local: false, remote: false });
	});

	test('the peer holding us leaves our own media on offer', async () => {
		const socket = new PeerSocket();
		const [ua, session, mediaHandler] = await placeCall(socket);

		const reinvited = once(session, 'reinvite');

		socket.reinvite();

		await reinvited;
		await delay(50);

		const held = transceivers(mediaHandler);
		const answer = socket.responses('INVITE').find(r => status(r) === 200)!;

		// The peer is still holding, so it answers with a smaller direction.
		socket.answerDirection = 'sendonly';

		// A re-offer while held must not say that we stopped sending. The call
		// would stay like that until the peer sent a new offer.
		await session.renegotiate({});

		await hangUp(ua, session);

		expect(session.isOnHold()).toEqual({ local: false, remote: true });

		// The negotiation gives `recvonly`. We still offer our media and the
		// sender keeps its track.
		expect(body(answer)).toContain('a=recvonly');
		expect(held).toEqual([{ direction: 'sendrecv', sending: true }]);
		expect(socket.directions()).toEqual(['sendrecv', 'sendrecv']);
	});

	test('a resume the peer signals in its answer is reported', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const events: string[] = [];

		session.on('hold', ({ originator }) => events.push(`hold ${originator}`));
		session.on('unhold', ({ originator }) =>
			events.push(`unhold ${originator}`)
		);

		const reinvited = once(session, 'reinvite');

		socket.reinvite();

		await reinvited;
		await delay(50);

		// The peer resumes in the answer to our re-offer, not with a new offer.
		await session.renegotiate({});

		await hangUp(ua, session);

		expect(events).toEqual(['hold remote', 'unhold remote']);
		expect(session.isOnHold()).toEqual({ local: false, remote: false });
	});

	test('a hold the peer signals only in its answer is not reported', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const events: string[] = [];

		session.on('hold', ({ originator }) => events.push(`hold ${originator}`));

		// RFC 3264: an answer cannot ask for more than the offer. A smaller
		// direction in an answer is the result of the negotiation, not a hold.
		// A peer that wants to hold must send an offer.
		socket.answerDirection = 'sendonly';

		await session.renegotiate({});

		await hangUp(ua, session);

		expect(events).toEqual([]);
		expect(session.isOnHold()).toEqual({ local: false, remote: false });
	});

	test('a track put back on resuming comes back as muted as it was', async () => {
		const socket = new PeerSocket();
		const [ua, session, mediaHandler] = await placeCall(socket);

		await session.hold({});

		// Mute while held reaches no sender. The senders have no track.
		session.mute({ audio: true, video: false });

		await session.unhold({});

		const muted = session.isMuted();
		const enabled = mediaHandler.connection
			.getSenders()
			.map(sender => sender.track?.enabled);

		await hangUp(ua, session);

		// Resume must not undo the mute.
		expect(muted).toEqual({ audio: true, video: false });
		expect(enabled).toEqual([false]);
	});

	test('mute() and unmute() report what is muted', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		const events: string[] = [];

		session.on('muted', () => events.push('muted'));
		session.on('unmuted', () => events.push('unmuted'));

		session.mute({ audio: true, video: false });

		const whileMuted = session.isMuted();

		session.unmute({ audio: true, video: false });

		const afterwards = session.isMuted();

		await hangUp(ua, session);

		// Muting is local to the media, so nothing goes out on the wire.
		expect(events).toEqual(['muted', 'unmuted']);
		expect(whileMuted).toEqual({ audio: true, video: false });
		expect(afterwards).toEqual({ audio: false, video: false });
	});

	test('renegotiate() re-offers the call unchanged', async () => {
		const socket = new PeerSocket();
		const [ua, session] = await placeCall(socket);

		await session.renegotiate({});

		await hangUp(ua, session);

		// The initial offer and the one that renegotiated, both sendrecv.
		expect(socket.directions()).toEqual(['sendrecv', 'sendrecv']);
	});
});

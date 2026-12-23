// A WebRTC environment that answers RTCSession the way a browser would,
// without any media. Install it with installWebRTC() before building a UA.
//
// It is deliberately minimal: it covers what RTCSession asks of the browser
// and nothing else. ICE gathering is reported as already complete, so an
// offer or an answer is ready as soon as it is created. The tracks are real
// W3C MediaStreamTrack implementations, from 'fake-mediastreamtrack'.
//
// NOTE: It reports an absent value as `null`, as the browser does, and not
// as `undefined` like the rest of the library. A mock that departs from the
// browser here would let a test pass where a real call fails.

import { FakeMediaStreamTrack } from 'fake-mediastreamtrack';
import type { MediaKinds } from '../../RTCSession/MediaHandler.js';

export { FakeMediaStreamTrack };

export class MockMediaStream {
	readonly id = `stream-${++streamCount}`;

	constructor(private readonly tracks: FakeMediaStreamTrack[]) {}

	getTracks(): FakeMediaStreamTrack[] {
		return [...this.tracks];
	}

	getAudioTracks(): FakeMediaStreamTrack[] {
		return this.tracks.filter(track => track.kind === 'audio');
	}

	getVideoTracks(): FakeMediaStreamTrack[] {
		return this.tracks.filter(track => track.kind === 'video');
	}
}

let streamCount = 0;

export type Description = { type: string; sdp: string };

export type Direction = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive';

/** What a direction allows, from the point of view of whoever wrote it. */
function allows(direction: Direction): { send: boolean; recv: boolean } {
	return {
		send: direction === 'sendrecv' || direction === 'sendonly',
		recv: direction === 'sendrecv' || direction === 'recvonly',
	};
}

function toDirection({
	send,
	recv,
}: {
	send: boolean;
	recv: boolean;
}): Direction {
	if (send && recv) {
		return 'sendrecv';
	} else if (send) {
		return 'sendonly';
	} else if (recv) {
		return 'recvonly';
	}

	return 'inactive';
}

/**
 * The direction we can answer with. RFC 3264 section 6.1: the answer cannot
 * ask for more than the offer. The offer is written from the point of view
 * of the peer, so it is read the other way round.
 */
function intersect(wanted: Direction, offered: Direction): Direction {
	const mine = allows(wanted);
	const theirs = allows(offered);

	return toDirection({
		send: mine.send && theirs.recv,
		recv: mine.recv && theirs.send,
	});
}

/** The media directions a description carries, in order. */
function directionsOf(description: Description | null): Direction[] {
	return [
		...(description?.sdp ?? '').matchAll(
			/^a=(sendrecv|sendonly|recvonly|inactive)$/gm
		),
	].map(([, direction]) => direction as Direction);
}

/**
 * The SDP of the mock. One media line per direction given. As in a browser,
 * the direction comes from the transceiver.
 */
export function sdp(
	sessionId: number,
	directions: Direction[] = ['sendrecv']
): string {
	return [
		'v=0',
		`o=- ${sessionId} ${sessionId} IN IP4 127.0.0.1`,
		's=-',
		't=0 0',
		...directions.flatMap(direction => [
			'm=audio 10000 RTP/AVP 0',
			'c=IN IP4 127.0.0.1',
			'a=rtpmap:0 PCMU/8000',
			`a=${direction}`,
		]),
		'',
	].join('\r\n');
}

/**
 * The operations a test can make fail, so that the paths handling a browser
 * that refuses to cooperate can be driven.
 */
export type Failable =
	| 'createOffer'
	| 'createAnswer'
	| 'setLocalDescription'
	| 'setRemoteDescription';

let failing: Set<Failable> = new Set();

// How many candidates a new connection gathers. Zero means it is done
// already, and most tests want that.
let candidatesToGather = 0;

/**
 * Make the next connections gather candidates instead of being done already.
 *
 * A browser has the SDP ready only after it has found the addresses the call
 * can be reached on. Call this to take that path.
 */
export function gatherCandidates(howMany: number): void {
	candidatesToGather = howMany;
}

function refuse<T>(operation: Failable, value: T): Promise<T> {
	return failing.has(operation)
		? Promise.reject(new Error(`${operation} failed`))
		: Promise.resolve(value);
}

type Listener = (event: unknown) => void;

/** What a transceiver sends, and what can be put in its place. */
export class MockRTCRtpSender {
	streams: MockMediaStream[] = [];

	constructor(public track: FakeMediaStreamTrack | null) {}

	replaceTrack(track: FakeMediaStreamTrack | null): Promise<void> {
		this.track = track;

		return Promise.resolve();
	}

	// The stream the track belongs to. The SDP carries it in `msid`.
	setStreams(...streams: MockMediaStream[]): void {
		this.streams = streams;
	}
}

/**
 * One direction of media. `direction` holds what the application asked for,
 * and the next SDP says it. `currentDirection` is the result of the last
 * negotiation.
 */
export class MockRTCRtpTransceiver {
	direction: Direction;
	currentDirection: Direction | null = null;
	// Set once a media line of the negotiation is this transceiver's.
	mid: string | null = null;
	readonly sender: MockRTCRtpSender;
	readonly receiver: { track: FakeMediaStreamTrack };

	constructor(
		kind: string,
		track: FakeMediaStreamTrack | null,
		direction: Direction
	) {
		this.direction = direction;
		this.sender = new MockRTCRtpSender(track);
		this.receiver = { track: new FakeMediaStreamTrack({ kind }) };
	}
}

export class MockRTCPeerConnection {
	signalingState = 'stable';
	iceConnectionState = 'new';
	iceGatheringState = candidatesToGather > 0 ? 'new' : 'complete';
	connectionState = 'new';
	// Candidates still to be found, once a local description is set.
	private pending = candidatesToGather;
	localDescription: Description | null = null;
	remoteDescription: Description | null = null;
	// Every description this connection has produced, in order.
	readonly created: Description[] = [];
	private readonly transceivers: MockRTCRtpTransceiver[] = [];
	private readonly listeners: Map<string, Listener[]> = new Map();
	private readonly id = ++connectionCount;

	createOffer(): Promise<Description> {
		return this.describe('offer');
	}

	createAnswer(): Promise<Description> {
		return this.describe('answer');
	}

	setLocalDescription(description: Description): Promise<void> {
		// An offer of ours that was never answered is dropped, and the
		// connection is back where it was.
		if (description.type === 'rollback') {
			this.localDescription = null;
			this.signalingState = 'stable';

			return Promise.resolve();
		}

		this.localDescription = description;
		this.signalingState =
			description.type === 'offer' ? 'have-local-offer' : 'stable';

		// A description of ours gives a media line to every transceiver that
		// does not have one yet.
		this.transceivers.forEach((transceiver, line) => {
			transceiver.mid ??= String(line);
		});

		this.settle();

		if (this.pending > 0) {
			this.gather();
		}

		return refuse('setLocalDescription', undefined);
	}

	setRemoteDescription(description: Description): Promise<void> {
		this.remoteDescription = description;
		this.signalingState =
			description.type === 'offer' ? 'have-remote-offer' : 'stable';

		if (description.type === 'offer') {
			this.associate(directionsOf(description).length);
		}

		this.settle();

		return refuse('setRemoteDescription', undefined);
	}

	/**
	 * An offer that arrives brings its own media lines. Each one that has no
	 * transceiver yet gets a new one.
	 *
	 * @remarks
	 * - A transceiver added before the offer arrived is not reused. Chrome
	 *   does the same. Media of ours has to go on the transceivers the offer
	 *   made, and not on ones of our own.
	 * - Every media line of this mock is audio, as `sdp()` writes it.
	 */
	private associate(lines: number): void {
		const taken = this.transceivers.filter(one => one.mid !== null).length;

		for (let line = taken; line < lines; line++) {
			const transceiver = this.addTransceiver('audio', {
				direction: 'recvonly',
			});

			transceiver.mid = String(line);
		}
	}

	addTrack(track: FakeMediaStreamTrack): MockRTCRtpSender {
		return this.addTransceiver(track).sender;
	}

	/**
	 * Add a transceiver, from a track or from a kind. A kind with no track
	 * is how a call receives media it does not send.
	 */
	addTransceiver(
		trackOrKind: FakeMediaStreamTrack | string,
		init: { direction?: Direction } = {}
	): MockRTCRtpTransceiver {
		const track = typeof trackOrKind === 'string' ? null : trackOrKind;
		const kind =
			typeof trackOrKind === 'string' ? trackOrKind : trackOrKind.kind;

		const transceiver = new MockRTCRtpTransceiver(
			kind,
			track,
			init.direction ?? 'sendrecv'
		);

		this.transceivers.push(transceiver);

		return transceiver;
	}

	getTransceivers(): MockRTCRtpTransceiver[] {
		return [...this.transceivers];
	}

	getSenders(): MockRTCRtpSender[] {
		return this.transceivers.map(transceiver => transceiver.sender);
	}

	getReceivers(): { track: FakeMediaStreamTrack }[] {
		return this.transceivers.map(transceiver => transceiver.receiver);
	}

	addEventListener(type: string, listener: Listener): void {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
	}

	removeEventListener(type: string, listener: Listener): void {
		this.listeners.set(
			type,
			(this.listeners.get(type) ?? []).filter(entry => entry !== listener)
		);
	}

	/** Report a failed ICE connection, as a browser does. */
	failIce(): void {
		this.iceConnectionState = 'failed';
		this.dispatch('iceconnectionstatechange', {});
	}

	/** Gather again, to find a new way through. */
	restartIce(): void {
		this.pending = candidatesToGather;
		this.iceGatheringState = this.pending > 0 ? 'new' : 'complete';
	}

	close(): void {
		this.signalingState = 'closed';
		this.connectionState = 'closed';
	}

	/** Tells the listeners of an event, as the browser does. */
	private dispatch(type: string, event: unknown): void {
		for (const listener of [...(this.listeners.get(type) ?? [])]) {
			listener(event);
		}
	}

	/**
	 * Find the candidates, one per turn of the event loop. The last event
	 * carries no candidate, and the state becomes 'complete'.
	 */
	private gather(): void {
		this.iceGatheringState = 'gathering';

		const next = (): void => {
			if (this.signalingState === 'closed') {
				return;
			}

			if (this.pending > 0) {
				this.pending--;

				const candidate = {
					candidate: `candidate:${this.pending} 1 UDP 1 127.0.0.1 10000 typ host`,
				};

				this.dispatch('icecandidate', { candidate });
				setTimeout(next, 0);

				return;
			}

			this.iceGatheringState = 'complete';
			this.dispatch('icecandidate', { candidate: null });
			this.dispatch('icegatheringstatechange', {});
		};

		setTimeout(next, 0);
	}

	private describe(type: 'offer' | 'answer'): Promise<Description> {
		// Directions of the transceivers. The browser puts these in the SDP.
		// An answer cannot ask for more than the offer.
		const offered =
			type === 'answer' ? directionsOf(this.remoteDescription) : [];
		const directions = this.transceivers.map((transceiver, index) => {
			const theirs = offered[index];

			return theirs
				? intersect(transceiver.direction, theirs)
				: transceiver.direction;
		});

		const description = {
			type,
			sdp: sdp(this.id, directions.length > 0 ? directions : undefined),
		};

		this.created.push(description);

		return refuse(
			type === 'offer' ? 'createOffer' : 'createAnswer',
			description
		);
	}

	/**
	 * With both SDPs set, each transceiver gets the negotiated direction.
	 * It is not always the one we asked for.
	 */
	private settle(): void {
		if (this.signalingState !== 'stable') {
			return;
		}

		const remote = directionsOf(this.remoteDescription);

		this.transceivers.forEach((transceiver, index) => {
			const theirs = remote[index];

			transceiver.currentDirection = theirs
				? intersect(transceiver.direction, theirs)
				: transceiver.direction;
		});
	}
}

let connectionCount = 0;

/**
 * Define the globals a media handler reaches for.
 *
 * @param fail - Operations that reject instead of succeeding. Each one is
 *   the browser refusing at a different point of setting a call up.
 */
export function installWebRTC(fail: Failable[] = []): void {
	failing = new Set(fail);
	candidatesToGather = 0;

	const globals = globalThis as Record<string, unknown>;

	globals['RTCPeerConnection'] = MockRTCPeerConnection;
	globals['MediaStream'] = MockMediaStream;
	globals['RTCSessionDescription'] = class {
		type: string;
		sdp: string;

		constructor({ type, sdp: body }: Description) {
			this.type = type;
			this.sdp = body;
		}
	};

	globals['navigator'] = { userAgent: '' };
}

/**
 * Tracks for a call, as `getUserMedia()` would hand them over.
 */
export function fakeTracks({
	audio = false,
	video = false,
}: MediaKinds = {}): MediaStreamTrack[] {
	const tracks: FakeMediaStreamTrack[] = [];

	if (audio) {
		tracks.push(new FakeMediaStreamTrack({ kind: 'audio' }));
	}

	if (video) {
		tracks.push(new FakeMediaStreamTrack({ kind: 'video' }));
	}

	return tracks as unknown as MediaStreamTrack[];
}

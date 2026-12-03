// A WebRTC environment that answers RTCSession the way a browser would,
// without any media. Install it with installWebRTC() before building a UA.
//
// It is deliberately minimal: it covers what RTCSession asks of the browser
// and nothing else. ICE gathering is reported as already complete, so an
// offer or an answer is ready as soon as it is created. The tracks are real
// W3C MediaStreamTrack implementations, from 'fake-mediastreamtrack'.

import { FakeMediaStreamTrack } from 'fake-mediastreamtrack';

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

/**
 * The SDP the mock offers and answers with. One audio line, enough for
 * sdp-transform to parse it and for RTCSession to mangle its direction when
 * the call is put on hold.
 */
export function sdp(sessionId: number): string {
	return [
		'v=0',
		`o=- ${sessionId} ${sessionId} IN IP4 127.0.0.1`,
		's=-',
		't=0 0',
		'm=audio 10000 RTP/AVP 0',
		'c=IN IP4 127.0.0.1',
		'a=rtpmap:0 PCMU/8000',
		'a=sendrecv',
		'',
	].join('\r\n');
}

/**
 * The operations a test can make fail, so that the paths handling a browser
 * that refuses to cooperate can be driven.
 */
export type Failable =
	| 'getUserMedia'
	| 'createOffer'
	| 'createAnswer'
	| 'setLocalDescription'
	| 'setRemoteDescription';

let failing: Set<Failable> = new Set();

function refuse<T>(operation: Failable, value: T): Promise<T> {
	return failing.has(operation)
		? Promise.reject(new Error(`${operation} failed`))
		: Promise.resolve(value);
}

type Listener = (event: unknown) => void;

export class MockRTCPeerConnection {
	signalingState = 'stable';
	iceConnectionState = 'new';
	iceGatheringState = 'complete';
	connectionState = 'new';

	localDescription: Description | null = null;
	remoteDescription: Description | null = null;

	// Every description this connection has produced, in order.
	readonly created: Description[] = [];

	private readonly senders: { track: FakeMediaStreamTrack }[] = [];
	private readonly listeners: Map<string, Listener[]> = new Map();
	private readonly id = ++connectionCount;

	createOffer(): Promise<Description> {
		return this.describe('offer');
	}

	createAnswer(): Promise<Description> {
		return this.describe('answer');
	}

	setLocalDescription(description: Description): Promise<void> {
		this.localDescription = description;
		this.signalingState =
			description.type === 'offer' ? 'have-local-offer' : 'stable';

		return refuse('setLocalDescription', undefined);
	}

	setRemoteDescription(description: Description): Promise<void> {
		this.remoteDescription = description;
		this.signalingState =
			description.type === 'offer' ? 'have-remote-offer' : 'stable';

		return refuse('setRemoteDescription', undefined);
	}

	addTrack(track: FakeMediaStreamTrack): { track: FakeMediaStreamTrack } {
		const sender = { track };

		this.senders.push(sender);

		return sender;
	}

	getSenders(): { track: FakeMediaStreamTrack }[] {
		return [...this.senders];
	}

	getReceivers(): { track: FakeMediaStreamTrack }[] {
		return [];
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

	close(): void {
		this.signalingState = 'closed';
		this.connectionState = 'closed';
	}

	private describe(type: 'offer' | 'answer'): Promise<Description> {
		const description = { type, sdp: sdp(this.id) };

		this.created.push(description);

		return refuse(
			type === 'offer' ? 'createOffer' : 'createAnswer',
			description
		);
	}
}

let connectionCount = 0;

/**
 * Defines the globals RTCSession reaches for. Returns the media stream that
 * getUserMedia() hands out, so that a test can check what was attached.
 *
 * @param fail - Operations that reject rather than succeed. Each one is the
 *   browser refusing at a different point of setting a call up.
 */
export function installWebRTC(fail: Failable[] = []): MockMediaStream {
	failing = new Set(fail);

	const stream = new MockMediaStream([
		new FakeMediaStreamTrack({ kind: 'audio' }),
	]);

	const globals = globalThis as Record<string, unknown>;

	globals['RTCPeerConnection'] = MockRTCPeerConnection;
	globals['RTCSessionDescription'] = class {
		type: string;
		sdp: string;

		constructor({ type, sdp: body }: Description) {
			this.type = type;
			this.sdp = body;
		}
	};

	// UA.receiveRequest() refuses an incoming INVITE without this one.
	globals['window'] = { RTCPeerConnection: MockRTCPeerConnection };

	globals['navigator'] = {
		userAgent: '',
		mediaDevices: {
			getUserMedia: (): Promise<MockMediaStream> =>
				refuse('getUserMedia', stream),
		},
	};

	return stream;
}

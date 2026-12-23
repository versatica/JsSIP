import { UA } from '../../src/index';
import type { RTCSession } from '../../src/RTCSession';
import { WebRTCMediaHandler } from '../../src/RTCSession/WebRTCMediaHandler';
import { loopbackPair } from './loopback';

const ALICE = 'sip:alice@example.com';
const BOB = 'sip:bob@example.com';

function element<T extends HTMLElement>(id: string): T {
	return document.getElementById(id) as T;
}

/** Writes into the box of the side it is about. */
function log(name: 'alice' | 'bob', ...parts: unknown[]): void {
	const box = element<HTMLTextAreaElement>(`${name}Log`);

	box.value += `${parts.join(' ')}\n`;
	box.scrollTop = box.scrollHeight;
}

/** Whatever went wrong before there is a session to report it on. */
function status(text: string): void {
	element('status').textContent = text;
}

/**
 * Plays what the side receives, or not. Both of them capture the same
 * microphone, so the two playbacks together are an echo of it.
 */
function speaker(name: 'alice' | 'bob'): void {
	element<HTMLVideoElement>(`${name}Video`).muted = !element<HTMLInputElement>(
		`${name}Speaker`
	).checked;
}

/** What the side is up to, kept out of its log so as not to fill it. */
function readout(
	name: 'alice' | 'bob',
	which: 'Receiving' | 'Sending' | 'Directions',
	text: string
): void {
	element<HTMLInputElement>(`${name}${which}`).value = text;
}

/** Whether a box is ticked. */
function checked(id: string): boolean {
	return element<HTMLInputElement>(id).checked;
}

/**
 * State of each transceiver of the peer connection. The SDP on the wire
 * must say the same.
 */
function directions(name: 'alice' | 'bob'): void {
	const connection = handlers[name]?.connection;

	readout(
		name,
		'Directions',
		connection
			? connection
					.getTransceivers()
					.map(
						transceiver =>
							`${transceiver.receiver.track.kind} ${transceiver.direction}` +
							`/${transceiver.currentDirection ?? '-'}`
					)
					.join('  ')
			: ''
	);
}

const [aliceSocket, bobSocket] = loopbackPair();

const alice = new UA({ uri: ALICE, sockets: aliceSocket, register: false });
const bob = new UA({ uri: BOB, sockets: bobSocket, register: false });

alice.start();
bob.start();

/** What each side is up to, as the buttons need to know it. */
const sessions: { alice?: RTCSession; bob?: RTCSession } = {};
// The media of each side. The application builds it and keeps it.
const handlers: {
	alice?: WebRTCMediaHandler;
	bob?: WebRTCMediaHandler;
} = {};

/** The media for one side, and the video it shows. */
function useMediaHandler(name: 'alice' | 'bob'): WebRTCMediaHandler {
	// NOTE: A clone of its own for each side. `track.enabled`, which is what
	// mute sets, belongs to the track rather than to the sender, so sharing
	// one capture between the two of them would have either side mute both.
	const tracks = mediaStream?.clone().getTracks() ?? [];

	// A microphone the application has muted before the call starts. The
	// call leaves it off and reports the side as muted.
	if (checked(`${name}StartMuted`)) {
		for (const track of tracks) {
			track.enabled = false;
		}
	}

	const handler = new WebRTCMediaHandler({ tracks });

	// The codec the side wants first. The transceivers it is set on only
	// exist while an SDP is created, and the handler reports that moment.
	if (checked(`${name}PcmuFirst`)) {
		handler.on('sdp:creating', () => {
			const codecs = RTCRtpSender.getCapabilities('audio')?.codecs ?? [];
			const preferred = [
				...codecs.filter(codec => /pcmu/i.test(codec.mimeType)),
				...codecs.filter(codec => !/pcmu/i.test(codec.mimeType)),
			];

			for (const transceiver of handler.connection.getTransceivers()) {
				if (transceiver.receiver.track.kind === 'audio') {
					transceiver.setCodecPreferences(preferred);
				}
			}
		});
	}

	// The directions of each SDP, which is what hold is about. The handler
	// reports the local one as it is created and the remote one before it is
	// applied, and a listener may rewrite either.
	handler.on('sdp:created', ({ type, sdp }) =>
		log(name, 'local', type, signalled(sdp))
	);
	handler.on('sdp:received', ({ type, sdp }) =>
		log(name, 'remote', type, signalled(sdp))
	);

	handlers[name] = handler;

	handler.connection.addEventListener('track', ({ streams }) => {
		element<HTMLVideoElement>(`${name}Video`).srcObject = streams[0] ?? null;
	});

	return handler;
}

/** What an SDP says it carries, as a line of text to log. */
function signalled(sdp: string): string {
	return sdp
		.split(/\r?\n/)
		.filter(line => /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(line))
		.map(line => line.slice(2))
		.join(' ');
}

let mediaStream: MediaStream | undefined;
let ringing = false;

// In global scope, so that a console can reach them.
Object.assign(window, { alice, bob, sessions, handlers, mediaStream });

function updateButtons(): void {
	const enable = (id: string, enabled: boolean): void => {
		element<HTMLButtonElement>(id).disabled = !enabled;
	};

	enable('start', mediaStream === undefined);
	enable('aliceCall', mediaStream !== undefined && !sessions.alice);
	enable('bobAnswer', ringing);
	enable(
		'glare',
		[sessions.alice, sessions.bob].every(
			session => session?.isEstablished() && !session.isOnHold().local
		)
	);

	for (const name of ['alice', 'bob'] as const) {
		const session = sessions[name];
		// Each action is offered only where it does something, so that the
		// buttons say what the session is up to.
		const established = session?.isEstablished() ?? false;
		const held = established && session!.isOnHold().local;
		const muted = established && session!.isMuted().audio === true;

		enable(`${name}Hold`, established && !held);
		enable(`${name}Unhold`, held);
		enable(`${name}Mute`, established && !muted);
		enable(`${name}Unmute`, muted);
		enable(`${name}Renegotiate`, established);
		enable(`${name}Hangup`, established);
	}
}

/** Reports what the session does, and shows what it receives. */
function follow(name: 'alice' | 'bob', session: RTCSession): void {
	const video = element<HTMLVideoElement>(`${name}Video`);

	sessions[name] = session;

	for (const event of [
		'connecting',
		'progress',
		'accepted',
		'confirmed',
	] as const) {
		session.on(event, () => {
			log(name, event);
			updateButtons();
		});
	}

	// Show which side asked for the hold.
	for (const event of ['hold', 'unhold'] as const) {
		session.on(event, ({ originator }) => {
			log(name, event, `(${originator})`);
			updateButtons();
		});
	}

	// A mute names the kinds, not a side. Only the local side mutes.
	for (const event of ['muted', 'unmuted'] as const) {
		session.on(event, ({ audio, video: videoMuted }) => {
			log(
				name,
				event,
				`(${[audio && 'audio', videoMuted && 'video'].filter(Boolean).join(' ')})`
			);
			updateButtons();
		});
	}

	for (const event of ['ended', 'failed'] as const) {
		session.on(event, ({ cause }) => {
			log(name, event, cause);
			sessions[name] = undefined;
			handlers[name] = undefined;
			video.srcObject = null;
			updateButtons();
		});
	}

	video.addEventListener('resize', () =>
		log(name, `video ${video.videoWidth}x${video.videoHeight}`)
	);

	speaker(name);
}

/**
 * How much each side is receiving and sending, which is what hold and mute
 * are supposed to change.
 */
async function reportRates(counted: Map<string, number>): Promise<void> {
	const now = performance.now();
	// The rate is per second, whatever the sampling period is.
	const seconds = (now - sampledAt) / 1000;

	sampledAt = now;

	for (const name of ['alice', 'bob'] as const) {
		const connection = handlers[name]?.connection;

		directions(name);

		if (!connection) {
			counted.delete(`${name}Receiving`);
			counted.delete(`${name}Sending`);
			readout(name, 'Receiving', '');
			readout(name, 'Sending', '');

			continue;
		}

		let received = 0;
		let sent = 0;

		for (const report of await connection.getStats()) {
			const stat = report[1] as {
				type: string;
				bytesReceived?: number;
				bytesSent?: number;
			};

			if (stat.type === 'inbound-rtp') {
				received += stat.bytesReceived ?? 0;
			} else if (stat.type === 'outbound-rtp') {
				sent += stat.bytesSent ?? 0;
			}
		}

		for (const [which, bytes] of [
			['Receiving', received],
			['Sending', sent],
		] as const) {
			const key = `${name}${which}`;
			const previous = counted.get(key);

			counted.set(key, bytes);

			if (previous !== undefined) {
				const rate = (bytes - previous) / 1024 / seconds;

				readout(name, which, `${which.toLowerCase()} ${Math.round(rate)} kB/s`);
			}
		}
	}
}

const counted: Map<string, number> = new Map();

// How often the bytes are counted. The shorter it is, the sooner a check run
// sees that the media started or stopped.
const SAMPLE_MS = 500;

let sampledAt = performance.now();

setInterval(() => void reportRates(counted), SAMPLE_MS);

bob.on('newRTCSession', ({ session, originator }) => {
	if (originator === 'local') {
		return;
	}

	ringing = true;
	follow('bob', session);
	log('bob', 'incoming call');
	updateButtons();
});

function on(id: string, handler: () => void): void {
	element(id).addEventListener('click', handler);
}

on('start', () => {
	void navigator.mediaDevices
		.getUserMedia({ audio: true, video: checked('video') })
		.then(stream => {
			mediaStream = stream;
			Object.assign(window, { mediaStream });
			updateButtons();
		})
		.catch((error: Error) => status(`media failed: ${error.message}`));
});

on('aliceCall', () => {
	follow(
		'alice',
		alice.call({ target: BOB, mediaHandler: useMediaHandler('alice') })
	);
	updateButtons();
});

/**
 * Logs a renegotiation the peer turned down. The call carries on as it was,
 * so there is nothing else to do about it.
 */
function reported(name: 'alice' | 'bob', renegotiation?: Promise<void>): void {
	renegotiation?.catch((error: Error) => log(name, error.name, error.message));
}

// Both sides hold in the same turn, so each one answers the re-offer of the
// other with a 491. RFC 3261 section 14.1: each waits and offers again.
on('glare', () => {
	const options = { useUpdate: checked('useUpdate') };

	reported('alice', sessions.alice?.hold(options));
	reported('bob', sessions.bob?.hold(options));
	updateButtons();
});

on('bobAnswer', () => {
	ringing = false;
	sessions.bob?.answer({ mediaHandler: useMediaHandler('bob') });
	updateButtons();
});

for (const name of ['alice', 'bob'] as const) {
	element(`${name}Speaker`).addEventListener('change', () => speaker(name));

	// A re-offer is sent as a re-INVITE or as an UPDATE. They are two
	// different paths in the session.
	const reoffer = (): { useUpdate: boolean } => ({
		useUpdate: checked('useUpdate'),
	});

	on(`${name}Hold`, () => reported(name, sessions[name]?.hold(reoffer())));
	on(`${name}Unhold`, () => reported(name, sessions[name]?.unhold(reoffer())));
	on(`${name}Renegotiate`, () =>
		reported(name, sessions[name]?.renegotiate(reoffer()))
	);
	// Audio alone, as `mute()` itself defaults to. Video is a console away:
	// `sessions.alice.mute({ video: true })`.
	on(`${name}Mute`, () => sessions[name]?.mute({ audio: true }));
	on(`${name}Unmute`, () => sessions[name]?.unmute({ audio: true }));
	on(`${name}Hangup`, () => sessions[name]?.terminate());
}

updateButtons();

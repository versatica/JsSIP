import { type RTCSession, UA } from '../../src/JsSIP';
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
function rate(
	name: 'alice' | 'bob',
	which: 'Receiving' | 'Sending',
	text: string
): void {
	element<HTMLInputElement>(`${name}${which}`).value = text;
}

const [aliceSocket, bobSocket] = loopbackPair();

const alice = new UA({ uri: ALICE, sockets: aliceSocket, register: false });
const bob = new UA({ uri: BOB, sockets: bobSocket, register: false });

alice.start();
bob.start();

/** What each side is up to, as the buttons need to know it. */
const sessions: { alice?: RTCSession; bob?: RTCSession } = {};

let mediaStream: MediaStream | undefined;
let ringing = false;

// In global scope, so that a console can reach them.
Object.assign(window, { alice, bob, sessions, mediaStream });

function updateButtons(): void {
	const enable = (id: string, enabled: boolean): void => {
		element<HTMLButtonElement>(id).disabled = !enabled;
	};

	enable('start', mediaStream === undefined);
	enable('aliceCall', mediaStream !== undefined && !sessions.alice);
	enable('bobAnswer', ringing);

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
		'hold',
		'unhold',
		'muted',
		'unmuted',
	] as const) {
		session.on(event, () => {
			log(name, event);
			updateButtons();
		});
	}

	for (const event of ['ended', 'failed'] as const) {
		session.on(event, ({ cause }) => {
			log(name, event, cause);
			sessions[name] = undefined;
			video.srcObject = null;
			updateButtons();
		});
	}

	// The directions of the last SDP each way, which is what hold is about.
	session.on('sdp', ({ originator, type, sdp }) => {
		const directions = sdp
			.split(/\r?\n/)
			.filter(line => /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(line))
			.map(line => line.slice(2));

		log(name, originator, type, directions.join(' '));
	});

	const show = (peerconnection: RTCPeerConnection): void => {
		peerconnection.addEventListener('track', ({ streams }) => {
			video.srcObject = streams[0] ?? null;
		});
	};

	// An outgoing call already has its connection by the time it is followed,
	// since `call()` creates it before returning.
	if (session.connection) {
		show(session.connection);
	} else {
		session.on('peerconnection', ({ peerconnection }) => show(peerconnection));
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
	for (const name of ['alice', 'bob'] as const) {
		const connection = sessions[name]?.connection;

		if (!connection) {
			counted.delete(`${name}Receiving`);
			counted.delete(`${name}Sending`);
			rate(name, 'Receiving', '');
			rate(name, 'Sending', '');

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
				rate(
					name,
					which,
					`${which.toLowerCase()} ${Math.round((bytes - previous) / 1024)} kB/s`
				);
			}
		}
	}
}

const counted: Map<string, number> = new Map();

setInterval(() => void reportRates(counted), 1000);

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
		.getUserMedia({ audio: true, video: true })
		.then(stream => {
			mediaStream = stream;
			Object.assign(window, { mediaStream });
			updateButtons();
		})
		.catch((error: Error) => status(`media failed: ${error.message}`));
});

// NOTE: A clone of its own for each side. `track.enabled`, which is what
// mute sets, belongs to the track rather than to the sender, so sharing one
// capture between the two of them would have either side mute both.
on('aliceCall', () => {
	follow('alice', alice.call(BOB, { mediaStream: mediaStream?.clone() }));
	updateButtons();
});

on('bobAnswer', () => {
	ringing = false;
	sessions.bob?.answer({ mediaStream: mediaStream?.clone() });
	updateButtons();
});

for (const name of ['alice', 'bob'] as const) {
	element(`${name}Speaker`).addEventListener('change', () => speaker(name));
	on(`${name}Hold`, () => sessions[name]?.hold());
	on(`${name}Unhold`, () => sessions[name]?.unhold());
	// Audio alone, as `mute()` itself defaults to. Video is a console away:
	// `sessions.alice.mute({ video: true })`.
	on(`${name}Mute`, () => sessions[name]?.mute({ audio: true }));
	on(`${name}Unmute`, () => sessions[name]?.unmute({ audio: true }));
	on(`${name}Hangup`, () => sessions[name]?.terminate());
}

updateButtons();

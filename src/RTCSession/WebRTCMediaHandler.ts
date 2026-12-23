/**
 * The media of a call, over a `RTCPeerConnection`.
 *
 * All the WebRTC code is here: the connection, the transceivers and their
 * directions, the tracks, the ICE gathering and the SDP. {@link RTCSession}
 * only does SIP.
 *
 * @module RTCSession/WebRTCMediaHandler
 */

import { EnhancedEventEmitter } from '../enhancedEvents.js';
import { UnsupportedError } from '../errors.js';
import { Logger } from '../Logger.js';
import {
	type InsertDTMFOptions,
	MEDIA_KINDS,
	type MediaDirection,
	type MediaHandler,
	type MediaHandlerEvents,
	type MediaKind,
	type MediaKinds,
} from './MediaHandler.js';

const logger = new Logger('WebRTCMediaHandler');

/**
 * Options of the handler.
 */
export type WebRTCMediaHandlerOptions = {
	/** Passed to the `RTCPeerConnection` constructor. */
	pcConfig?: RTCConfiguration;
	/**
	 * Tracks to send. The application owns them, and
	 * {@link WebRTCMediaHandler.close} does not stop them.
	 *
	 * @remarks
	 * - A handler with no tracks sends nothing. Use
	 *   {@link WebRTCMediaHandler.setDirection} with `recvonly` to receive a
	 *   kind the call does not send.
	 * - A track given disabled is a track the application has muted. The
	 *   handler leaves it off, and {@link WebRTCMediaHandler.isMuted} says
	 *   so.
	 *
	 * @defaultValue None.
	 */
	tracks?: MediaStreamTrack[];
};

/**
 * A session description on its way through the handler, so that it can be
 * looked at and rewritten before it is used.
 */
export type SDPEvent = {
	/**
	 * Whether the description is an `offer` or an `answer`.
	 */
	type: 'offer' | 'answer';
	/**
	 * The description itself. What a listener leaves here is what is used.
	 */
	sdp: string;
};

/**
 * What this handler reports on top of {@link MediaHandlerEvents}. All of it
 * comes from the peer connection.
 */
export type WebRTCMediaHandlerEvents = MediaHandlerEvents & {
	/**
	 * The local SDP is about to be created. Every transceiver of the call is
	 * there already, so this is the moment to change them.
	 *
	 * @remarks
	 * - A listener runs before the SDP is created, so what it changes is in
	 *   that SDP.
	 *
	 * @example
	 * ```ts
	 * mediaHandler.on('sdp:creating', () => {
	 * 	for (const transceiver of mediaHandler.connection.getTransceivers()) {
	 * 		transceiver.setCodecPreferences(codecs);
	 * 	}
	 * });
	 * ```
	 */
	'sdp:creating': [type: 'offer' | 'answer'];
	/**
	 * The local SDP is ready, and is about to be applied to the connection and
	 * handed to {@link RTCSession} to be sent. A listener can rewrite
	 * `event.sdp`.
	 *
	 * @remarks
	 * - What a listener leaves is what the connection is given, so the SDP we
	 *   send says what our connection does. The browser turns down a
	 *   description it does not accept, and the handler then reports
	 *   `peerconnection:setlocaldescriptionfailed`.
	 * - There is no ICE candidate in it yet. They are gathered once it is
	 *   applied.
	 */
	'sdp:created': [event: SDPEvent];
	/**
	 * The SDP of the peer, before it is applied. A listener can rewrite
	 * `event.sdp` to repair what the peer sent.
	 *
	 * @remarks
	 * - What a listener leaves is what the connection is given, and it is
	 *   also what {@link RTCSession} reads the hold of the peer from.
	 */
	'sdp:received': [event: SDPEvent];
	/**
	 * A new ICE candidate, found while the SDP is being built. The
	 * application can send the SDP early. Call `ready` to stop waiting for
	 * more candidates.
	 */
	icecandidate: [
		data: {
			/** The candidate that was found. */
			candidate: RTCIceCandidate;
			/** Stops the wait and sends the SDP built so far. */
			ready: VoidFunction;
		},
	];
	/**
	 * The offer could not be created.
	 */
	'peerconnection:createofferfailed': [error: Error];
	/**
	 * The answer could not be created.
	 */
	'peerconnection:createanswerfailed': [error: Error];
	/**
	 * The local SDP could not be applied.
	 */
	'peerconnection:setlocaldescriptionfailed': [error: Error];
	/**
	 * The remote SDP could not be applied.
	 */
	'peerconnection:setremotedescriptionfailed': [error: Error];
};

/**
 * Whether the tracks of a kind are all muted. A kind with no track is not
 * muted.
 */
function isKindMuted(tracks: MediaStreamTrack[], kind: MediaKind): boolean {
	const trackGroup = tracks.filter(track => track.kind === kind);

	return trackGroup.length > 0 && trackGroup.every(track => !track.enabled);
}

/**
 * The media of a call, over a `RTCPeerConnection`.
 *
 * @example
 * ```ts
 * const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
 * const mediaHandler = new WebRTCMediaHandler({ tracks: stream.getTracks() });
 *
 * const session = ua.call({ target: 'sip:bob@example.com', mediaHandler });
 *
 * mediaHandler.connection.addEventListener('track', ({ streams }) => {
 * 	video.srcObject = streams[0];
 * });
 * ```
 */
export class WebRTCMediaHandler
	extends EnhancedEventEmitter<WebRTCMediaHandlerEvents>
	implements MediaHandler<WebRTCMediaHandlerEvents>
{
	readonly #connection: RTCPeerConnection;
	// Tracks to send, in a stream of their own. The SDP carries it in `msid`.
	readonly #localMediaStream: MediaStream;
	// True once the local tracks are on the connection.
	#attached = false;
	// True after restartIce(), until the next SDP is built.
	#iceRestarted = false;
	// True when gathering is done, even if `iceGatheringState` says otherwise.
	#iceReady = false;
	// True while we hold the call.
	#held = false;
	// A kind starts muted if the tracks given for it are disabled.
	#audioMuted: boolean;
	#videoMuted: boolean;
	// Track of each sender before the hold. `resume()` puts them back.
	readonly #heldTracks: Map<RTCRtpSender, MediaStreamTrack> = new Map();
	// MediaDirection asked for, per kind. Hold limits it, it does not replace
	// it.
	readonly #mediaDirections: Map<MediaKind, MediaDirection> = new Map();

	constructor({ pcConfig, tracks = [] }: WebRTCMediaHandlerOptions = {}) {
		super();

		// This handler needs WebRTC.
		if (typeof RTCPeerConnection === 'undefined') {
			throw new UnsupportedError('WebRTC not supported');
		}

		this.#connection = new RTCPeerConnection(pcConfig);
		this.#localMediaStream = new MediaStream(tracks);
		this.#audioMuted = isKindMuted(tracks, 'audio');
		this.#videoMuted = isKindMuted(tracks, 'video');

		this.#connection.addEventListener('iceconnectionstatechange', () => {
			if (this.#connection.iceConnectionState === 'failed') {
				this.emit('failed', 'the ICE connection failed');
			}
		});
	}

	/**
	 * The peer connection this handler runs the media over.
	 */
	get connection(): RTCPeerConnection {
		return this.#connection;
	}

	setDirection(kind: MediaKind, direction: MediaDirection): void {
		// The connection hears about it once the next SDP is built. Only then
		// do we know whether we offer or answer.
		this.#mediaDirections.set(kind, direction);
	}

	getDirection(kind: MediaKind): MediaDirection | undefined {
		return this.#mediaDirections.get(kind);
	}

	/**
	 * Start the ICE gathering again, to find a new way through.
	 *
	 * @remarks
	 * - The next offer carries the new credentials.
	 */
	restartIce(): void {
		this.#iceRestarted = true;
		this.#connection.restartIce();
	}

	createOffer(): Promise<string> {
		return this.#createLocalDescription('offer');
	}

	createAnswer(): Promise<string> {
		return this.#createLocalDescription('answer');
	}

	async setRemoteDescription(
		type: 'offer' | 'answer',
		sdp: string
	): Promise<string> {
		// The application may change the SDP here.
		const event: SDPEvent = { type, sdp };

		this.emit('sdp:received', event);

		try {
			await this.#connection.setRemoteDescription(
				new RTCSessionDescription({ type, sdp: event.sdp })
			);
		} catch (error) {
			logger.warn(
				'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
				error
			);

			this.emit('peerconnection:setremotedescriptionfailed', error as Error);

			throw error;
		}

		return event.sdp;
	}

	async rollback(): Promise<void> {
		// Only an offer of ours that is still unanswered can be dropped. If the
		// peer offered in the meantime, the connection took that offer and let
		// ours go on its own.
		if (this.#connection.signalingState !== 'have-local-offer') {
			return;
		}

		await this.#connection.setLocalDescription({ type: 'rollback' });
	}

	async hold(): Promise<void> {
		this.#held = true;

		await this.#applyHold();
	}

	async resume(): Promise<void> {
		this.#held = false;

		await this.#applyHold();
	}

	mute(kinds: MediaKinds): void {
		this.#audioMuted = kinds.audio ? true : this.#audioMuted;
		this.#videoMuted = kinds.video ? true : this.#videoMuted;

		this.#applyMute();
	}

	unmute(kinds: MediaKinds): void {
		this.#audioMuted = kinds.audio ? false : this.#audioMuted;
		this.#videoMuted = kinds.video ? false : this.#videoMuted;

		this.#applyMute();
	}

	isMuted(): Required<MediaKinds> {
		return { audio: this.#audioMuted, video: this.#videoMuted };
	}

	insertDTMF({ tones, duration, interToneGap }: InsertDTMFOptions): void {
		const sender = this.#connection
			.getSenders()
			.find(rtpSender => rtpSender.track?.kind === 'audio');

		if (!sender?.dtmf) {
			logger.warn('insertDTMF() | no local audio track to send DTMF with');

			return;
		}

		// Tones already queued go first.
		sender.dtmf.insertDTMF(
			sender.dtmf.toneBuffer + tones,
			duration,
			interToneGap
		);
	}

	/**
	 * Close the connection.
	 *
	 * @remarks
	 * - The tracks are not stopped. They belong to the application.
	 */
	close(): void {
		if (this.#connection.signalingState !== 'closed') {
			this.#connection.close();
		}
	}

	/**
	 * Put the local tracks on the connection, once. Called as the first SDP
	 * is built, not before.
	 *
	 * @remarks
	 * - If we answer, the SDP of the peer has already been applied and the
	 *   transceivers exist. We use those. If we offer, there are none yet
	 *   and we add them. mediasoup-client works the same way: it adds a
	 *   transceiver to send, and reuses the ones the remote SDP made.
	 * - A transceiver we add while answering is never used. The SDP of the
	 *   peer decides how many media lines there are.
	 */
	async #attachLocalMedia(): Promise<void> {
		if (this.#attached) {
			return;
		}

		this.#attached = true;

		const stream = this.#localMediaStream;

		for (const track of stream.getTracks()) {
			const kind = track.kind as MediaKind;

			// A direction the application asked for wins over the default.
			if (!this.#mediaDirections.has(kind)) {
				this.#mediaDirections.set(kind, 'sendrecv');
			}

			const direction = this.#mediaDirections.get(kind)!;
			// The transceiver of this kind, if the call has one already. When
			// we answer, the offer of the peer made a transceiver per media
			// line, and no track of ours is on it yet.
			const transceiver = this.#transceiver(kind);

			if (transceiver && !transceiver.sender.track) {
				await transceiver.sender.replaceTrack(track);
				// `replaceTrack()` does not set the stream of the sender.
				// Without this the SDP carries no `msid`, and the peer gets a
				// 'track' event with no stream in it.
				transceiver.sender.setStreams(stream);
				transceiver.direction = direction;
			} else {
				this.#connection.addTransceiver(track, {
					direction,
					streams: [stream],
				});
			}
		}

		// The application may have muted before there was a track.
		this.#applyMute();
	}

	/**
	 * Add a media line for a kind the application asked for and the call does
	 * not carry yet. This is how a call receives media it does not send.
	 *
	 * @remarks
	 * - Only the side that offers may do this. An answer has the media lines
	 *   of the offer and no others, so a transceiver added while answering is
	 *   never negotiated.
	 */
	#addMissingTransceivers(): void {
		for (const [kind, direction] of this.#mediaDirections) {
			if (this.#transceiver(kind)) {
				continue;
			}

			this.#connection.addTransceiver(kind, { direction });
		}
	}

	#transceiver(kind: MediaKind): RTCRtpTransceiver | undefined {
		return this.#connection
			.getTransceivers()
			.find(one => one.receiver.track.kind === kind);
	}

	/**
	 * MediaDirection for every transceiver. While we hold, we stop receiving.
	 *
	 * @remarks
	 * - Only our own hold counts. A peer that holds us already stops our
	 *   media with its own direction. If we answered `recvonly` too, we
	 *   would say that we do not want to send any more, and the call would
	 *   stay like that until the peer sent a new offer.
	 */
	#holdDirection(kind: MediaKind): MediaDirection {
		const wanted = this.#mediaDirections.get(kind) ?? 'sendrecv';

		if (!this.#held) {
			return wanted;
		}

		// Hold stops the receiving and leaves the sending as it was.
		switch (wanted) {
			case 'sendrecv': {
				return 'sendonly';
			}

			case 'recvonly': {
				return 'inactive';
			}

			default: {
				return wanted;
			}
		}
	}

	/**
	 * Apply the hold to the connection, so that the next SDP says it.
	 *
	 * A transceiver that must not send gets no track at all. A disabled
	 * track is still sent, as silence and as black frames.
	 *
	 * @remarks
	 * - We keep the tracks here. `resume()` puts back the same ones.
	 * - A track comes back as it was, muted too. Mute while held reaches no
	 *   sender, because the senders have no track then.
	 */
	async #applyHold(): Promise<void> {
		for (const transceiver of this.#connection.getTransceivers()) {
			const kind = transceiver.receiver.track.kind as MediaKind;

			if (!MEDIA_KINDS.includes(kind)) {
				continue;
			}

			const direction = this.#holdDirection(kind);
			// We send nothing while we hold, and nothing on a direction that
			// does not send. We say `sendonly` while we hold. The application
			// may also ask for `sendonly`, and then we do send.
			const sending =
				!this.#held && (direction === 'sendrecv' || direction === 'sendonly');

			transceiver.direction = direction;

			const sender = transceiver.sender;

			if (!sending && sender.track) {
				this.#heldTracks.set(sender, sender.track);

				await sender.replaceTrack(null);
			} else if (sending && this.#heldTracks.has(sender)) {
				const track = this.#heldTracks.get(sender)!;

				this.#heldTracks.delete(sender);

				await sender.replaceTrack(track);
			}
		}

		this.#applyMute();
	}

	// `#applyHold()` removes the tracks. This only mutes.
	#applyMute(): void {
		this.#toggleMute('audio', this.#audioMuted);
		this.#toggleMute('video', this.#videoMuted);
	}

	#toggleMute(kind: 'audio' | 'video', mute: boolean): void {
		const senders = this.#connection
			.getSenders()
			.filter(sender => sender.track?.kind === kind);

		for (const sender of senders) {
			sender.track!.enabled = !mute;
		}
	}

	/**
	 * Create the local offer or answer, set it on the connection, and wait
	 * for the ICE candidates.
	 *
	 * @returns The SDP.
	 */
	async #createLocalDescription(type: 'offer' | 'answer'): Promise<string> {
		logger.debug('createLocalDescription() | %s', type);

		const connection = this.#connection;

		// The tracks go on the connection here. If we are answering, the SDP
		// of the peer is already applied.
		await this.#attachLocalMedia();

		// A kind we only want to receive gets its media line here. An answer
		// may not add one.
		if (type === 'offer') {
			this.#addMissingTransceivers();
		}

		// Apply the hold first, so that the SDP below already says it.
		await this.#applyHold();

		// The transceivers are all there now. The application works on them
		// here, and the SDP below carries what it did.
		this.emit('sdp:creating', type);

		let description;

		try {
			description =
				type === 'offer'
					? await connection.createOffer()
					: await connection.createAnswer();
		} catch (error) {
			const event =
				type === 'offer'
					? 'peerconnection:createofferfailed'
					: 'peerconnection:createanswerfailed';

			logger.warn('emit "%s" [error:%o]', event, error);

			this.emit(event, error as Error);

			throw error;
		}

		// The application may change the SDP here.
		const event: SDPEvent = { type, sdp: description.sdp! };

		this.emit('sdp:created', event);

		try {
			await connection.setLocalDescription({ type, sdp: event.sdp });
		} catch (error) {
			logger.warn(
				'emit "peerconnection:setlocaldescriptionfailed" [error:%o]',
				error
			);

			this.emit('peerconnection:setlocaldescriptionfailed', error as Error);

			throw error;
		}

		await this.#waitForCandidates(this.#iceRestarted);

		this.#iceRestarted = false;

		return connection.localDescription!.sdp;
	}

	/**
	 * Wait until there are enough ICE candidates in the local description.
	 *
	 * @remarks
	 * - The application can stop the wait. Every candidate is emitted in the
	 *   'icecandidate' event with a `ready` callback.
	 */
	async #waitForCandidates(iceRestart?: boolean): Promise<void> {
		const connection = this.#connection;

		// A restart always waits, because the candidates it looks for are new
		// ones. Otherwise there is nothing to wait for: gathering is over, or
		// it runs and we have what we need already.
		if (
			!iceRestart &&
			(connection.iceGatheringState === 'complete' ||
				(connection.iceGatheringState === 'gathering' && this.#iceReady))
		) {
			return;
		}

		this.#iceReady = false;

		await new Promise<void>(resolve => {
			let finished = false;
			let iceCandidateListener: (event: Event) => void;
			let iceGatheringStateListener: () => void;

			const ready = (): void => {
				if (finished) {
					return;
				}

				connection.removeEventListener('icecandidate', iceCandidateListener);
				connection.removeEventListener(
					'icegatheringstatechange',
					iceGatheringStateListener
				);

				finished = true;
				// `iceGatheringState` still says 'gathering' here, and it would
				// block the next SDP.
				this.#iceReady = true;

				resolve();
			};

			connection.addEventListener(
				'icecandidate',
				(iceCandidateListener = event => {
					const candidate = (event as RTCPeerConnectionIceEvent).candidate;

					if (candidate) {
						this.emit('icecandidate', { candidate, ready });
					} else {
						ready();
					}
				})
			);

			connection.addEventListener(
				'icegatheringstatechange',
				(iceGatheringStateListener = () => {
					if (connection.iceGatheringState === 'complete') {
						ready();
					}
				})
			);
		});
	}
}

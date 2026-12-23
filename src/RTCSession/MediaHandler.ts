/**
 * The media of a call. There is no SIP here.
 *
 * {@link RTCSession} does the offer/answer and the dialog. It asks a
 * `MediaHandler` for the SDP, gives it the SDP of the peer, and tells it to
 * hold and to mute. SDP is passed as text, so a handler can be built on
 * anything: a peer connection, a plain RTP stack with no ICE and no DTLS, or
 * a media server that returns the SDP.
 *
 * @module RTCSession/MediaHandler
 */

import * as sdpTransform from 'sdp-transform';
import type { EnhancedEventEmitter } from '../enhancedEvents.js';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import type { WebRTCMediaHandler } from './WebRTCMediaHandler.js';

/**
 * A kind of media a call can carry.
 */
export type MediaKind = 'audio' | 'video';

/**
 * A flag per media kind.
 */
export type MediaKinds = {
	/**
	 * The audio of the call.
	 */
	audio?: boolean;
	/**
	 * The video of the call.
	 */
	video?: boolean;
};

/**
 * What a call carries for one kind, in each direction.
 */
export type MediaDirection = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive';

/**
 * What a call carries, per kind.
 */
export type MediaDirections = Partial<Record<MediaKind, MediaDirection>>;

/** The kinds a call carries. */
export const MEDIA_KINDS: MediaKind[] = ['audio', 'video'];

/**
 * What an SDP says it carries, per kind. A kind it does not mention is left
 * out.
 *
 * @remarks
 * - RFC 4566: a media line without a direction takes the one of the session,
 *   and `sendrecv` if there is none.
 */
export function readDirections(sdp: string): MediaDirections {
	const parsed = sdpTransform.parse(sdp);
	const directions: MediaDirections = {};

	for (const media of parsed.media) {
		const kind = media.type as MediaKind;

		if (!MEDIA_KINDS.includes(kind)) {
			continue;
		}

		directions[kind] = media.direction || parsed.direction || 'sendrecv';
	}

	return directions;
}

/**
 * What {@link MediaHandler.insertDTMF} is given.
 */
export type InsertDTMFOptions = {
	/**
	 * The tones to send.
	 */
	tones: string;
	/**
	 * How long (in milliseconds) each tone lasts.
	 */
	duration: number;
	/**
	 * How long (in milliseconds) to wait between two tones.
	 */
	interToneGap: number;
};

/**
 * Events of any media handler, whatever it is built on. A handler can report
 * more of its own, as {@link WebRTCMediaHandler} does.
 */
export type MediaHandlerEvents = {
	/**
	 * The media does not work and the call cannot go on. {@link RTCSession}
	 * ends the call. The handler does not end it by itself.
	 */
	failed: [reason: string];
};

/**
 * The media of one call.
 *
 * @remarks
 * - {@link RTCSession} asks one thing at a time and waits for the answer, so
 *   a handler does not have to queue anything itself.
 * - A handler may report more events of its own, as {@link WebRTCMediaHandler}
 *   does. The application listens for those on the handler it built.
 * - A handler reports through events, so it is an event emitter. One written
 *   by the application extends the `EnhancedEventEmitter` of the
 *   `jssip/enhancedEvents` module. It carries the API of the `EventEmitter`
 *   of Node, with the events of the handler typed.
 */
export interface MediaHandler<
	E extends MediaHandlerEvents = MediaHandlerEvents,
> extends EnhancedEventEmitter<E> {
	/**
	 * What the call carries for a kind. The next SDP says it.
	 *
	 * @remarks
	 * - A kind the call does not send yet is added here. `recvonly` is how
	 *   a call receives media it does not send.
	 * - Hold limits this, it does not replace it. `sendrecv` held is
	 *   `sendonly`, and `recvonly` held is `inactive`.
	 */
	setDirection(kind: MediaKind, direction: MediaDirection): void;

	/**
	 * The direction asked for a kind, or undefined if the call does not
	 * carry that kind at all.
	 */
	getDirection(kind: MediaKind): MediaDirection | undefined;

	/**
	 * Create the local offer.
	 *
	 * @remarks
	 * - There is no options argument. What the SDP says is state, set with
	 *   {@link MediaHandler.setDirection} before the offer is asked for.
	 *
	 * @returns The SDP.
	 */
	createOffer(): Promise<string>;

	/**
	 * Create the local answer to the last remote offer.
	 *
	 * @returns The SDP.
	 */
	createAnswer(): Promise<string>;

	/**
	 * Apply the SDP of the peer.
	 *
	 * @returns The SDP that was applied.
	 */
	setRemoteDescription(type: 'offer' | 'answer', sdp: string): Promise<string>;

	/**
	 * Drop an offer of ours the peer never answered, so that the media is as
	 * it was before it.
	 *
	 * @remarks
	 * - Called when a re-offer is refused. RFC 3261 section 14.1 has the call
	 *   carry on as if nothing had been offered.
	 * - A handler with nothing to undo does nothing.
	 */
	rollback(): Promise<void>;

	/**
	 * Hold the call. The next SDP says `sendonly` and we stop sending.
	 */
	hold(): Promise<void>;

	/**
	 * Resume the call. We send again what we sent before the hold.
	 */
	resume(): Promise<void>;

	/**
	 * Stop sending the given kinds. The SDP does not change and the peer is
	 * not told. This is not hold.
	 */
	mute(kinds: MediaKinds): void;

	/**
	 * Send the given kinds again.
	 */
	unmute(kinds: MediaKinds): void;

	/**
	 * Which kinds are muted.
	 */
	isMuted(): Required<MediaKinds>;

	/**
	 * Send the tones in the RTP stream, as RFC 4733 events.
	 *
	 * @remarks
	 * - The other way to send DTMF is a SIP INFO request. That is signalling
	 *   and never comes here.
	 */
	insertDTMF(options: InsertDTMFOptions): void;

	/**
	 * Close the media. The call is over.
	 */
	close(): void;
}

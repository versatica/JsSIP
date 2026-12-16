/**
 * Audio and video calls.
 *
 * @module RTCSession
 */

import * as sdp_transform from 'sdp-transform';
import * as JsSIP_C from './Constants';
import { Cause, type Direction, Method, type Originator } from './Constants';
import {
	Dialog,
	DialogId,
	type DialogRequestOptions,
	type DialogType,
	Status as DialogStatus,
} from './Dialog';
import type {
	DialogRequestSender,
	GetRequestSender,
} from './Dialog/RequestSender';
import { EnhancedEventEmitter } from './enhancedEvents';
import * as Exceptions from './Exceptions';
import { Logger } from './Logger';
import { NameAddrHeader } from './NameAddrHeader';
import { RequestSender } from './RequestSender';
import {
	DEFAULT_DURATION_MS as DTMF_DEFAULT_DURATION_MS,
	DEFAULT_INTER_TONE_GAP_MS as DTMF_DEFAULT_INTER_TONE_GAP_MS,
	DTMF as RTCSession_DTMF,
	MAX_DURATION_MS as DTMF_MAX_DURATION_MS,
	MIN_DURATION_MS as DTMF_MIN_DURATION_MS,
	MIN_INTER_TONE_GAP_MS as DTMF_MIN_INTER_TONE_GAP_MS,
} from './RTCSession/DTMF';
import { Info as RTCSession_Info } from './RTCSession/Info';
import { ReferNotifier as RTCSession_ReferNotifier } from './RTCSession/ReferNotifier';
import {
	ReferSubscriber as RTCSession_ReferSubscriber,
	type SendReferOptions,
} from './RTCSession/ReferSubscriber';
import {
	type IncomingMessage,
	type IncomingRequest,
	type IncomingResponse,
	InitialOutgoingInviteRequest,
	type OutgoingRequest,
	type OutgoingRequestParams,
} from './SIPMessage';
import * as Timers from './Timers';
import * as Transactions from './Transactions';
import type { CallOptions, RTCSessionEvent } from './UA';
import type { UACore } from './UACore';
import { URI } from './URI';
import * as Utils from './Utils';

const logger = new Logger('RTCSession');

/**
 * @internal
 */
export enum Status {
	INIT = 0,
	INVITE_SENT = 1,
	PROVISIONAL_RESPONSE_RECEIVED = 2,
	INVITE_RECEIVED = 3,
	WAITING_FOR_ANSWER = 4,
	ANSWERED = 5,
	WAITING_FOR_ACK = 6,
	CANCELED = 7,
	TERMINATED = 8,
	CONFIRMED = 9,
}

/**
 * Whether the call was placed or received.
 *
 * @remarks
 * - An alias of {@link Constants.Direction}.
 */
export type SessionDirection = Direction;

/**
 * The media kinds a session can mute and put on hold.
 */
const holdMediaTypes: string[] = ['audio', 'video'];

/**
 * A sequence of tones, the comma being a pause. The tones themselves are the
 * ones {@link RTCSession_DTMF} takes.
 */
const TONES_REGEXP = /^[0-9A-DR#*,]+$/i;

/**
 * A peer connection, plus the stream accessor some browsers still carry.
 */
export interface RTCPeerConnectionDeprecated extends RTCPeerConnection {
	/**
	 * @deprecated
	 * @see https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/getRemoteStreams
	 */
	getRemoteStreams(): MediaStream[];
}

/**
 * Whole `Name: value` header field lines added to the request.
 */
export type ExtraHeaders = {
	/**
	 * Whole `Name: value` header field lines.
	 */
	extraHeaders?: string[];
};

/**
 * Options accepted by `answer()`, and the base of the ones `UA.call()` takes.
 */
export type AnswerOptions = ExtraHeaders & {
	/**
	 * Anything the application wants to keep along with the session, which
	 * becomes its `data`.
	 */
	data?: unknown;
	/**
	 * MediaStream constraints.
	 *
	 * @defaultValue What the received offer asks for.
	 */
	mediaConstraints?: MediaStreamConstraints;
	/**
	 * Stream to send to the peer, instead of the one `getUserMedia()` would
	 * be asked for.
	 */
	mediaStream?: MediaStream;
	/**
	 * Configuration of the underlying `RTCPeerConnection`.
	 */
	pcConfig?: RTCConfiguration;
	/**
	 * Constraints of the underlying `RTCPeerConnection`.
	 */
	rtcConstraints?: object;
	/**
	 * Constraints for `RTCPeerConnection.createAnswer()`.
	 */
	rtcAnswerConstraints?: RTCOfferOptions;
	/**
	 * Constraints for `RTCPeerConnection.createOffer()`, used by a later
	 * re-INVITE that arrives without an offer of its own.
	 */
	rtcOfferConstraints?: RTCOfferOptions;
	/**
	 * How long (in seconds) the session timer interval lasts. Not to be set
	 * any lower than its default.
	 *
	 * @defaultValue `90`
	 */
	sessionTimersExpires?: number;
};

/**
 * Options accepted when turning an incoming call down.
 */
export type RejectOptions = ExtraHeaders & {
	/**
	 * Status code of the response, between 300 and 699.
	 */
	status_code?: number;
	/**
	 * Reason phrase of the response.
	 */
	reason_phrase?: string;
};

/**
 * Options accepted by `terminate()`.
 */
export type TerminateOptions = RejectOptions & {
	/**
	 * Body of the request or response, which needs a Content-Type header
	 * field line among `extraHeaders`.
	 */
	body?: string;
	/**
	 * Why the call is being ended, as the `ended` event reports it.
	 *
	 * @defaultValue {@link Constants.causes.BYE}
	 */
	cause?: Cause | string;
};

/**
 * Options accepted by `refer()`.
 */
export type ReferOptions = ExtraHeaders & {
	/**
	 * Listeners registered on the {@link RTCSession_ReferSubscriber} before
	 * the REFER is sent, so that no event is missed.
	 */
	eventHandlers?: SendReferOptions['eventHandlers'];
	/**
	 * Session the transfer is to replace, which makes it an attended one.
	 */
	replaces?: RTCSession;
};

/**
 * Which ends of the call are on hold.
 */
export type OnHoldResult = {
	/**
	 * Whether we put the peer on hold.
	 */
	local: boolean;
	/**
	 * Whether the peer put us on hold.
	 */
	remote: boolean;
};

/**
 * Options accepted by `sendDTMF()`.
 */
export type DTMFOptions = ExtraHeaders & {
	/**
	 * How long (in milliseconds) each tone lasts.
	 *
	 * @defaultValue `100`
	 */
	duration?: number;
	/**
	 * How long (in milliseconds) to wait between two tones.
	 *
	 * @defaultValue `500`
	 */
	interToneGap?: number;
	/**
	 * How the tones travel.
	 *
	 * @defaultValue {@link Constants.DTMF_TRANSPORT.INFO}
	 */
	transportType?: JsSIP_C.DTMF_TRANSPORT;
};

/**
 * Options accepted by `hold()` and `unhold()`.
 */
export type HoldOptions = ExtraHeaders & {
	/**
	 * Whether to re-offer with an UPDATE rather than a re-INVITE.
	 */
	useUpdate?: boolean;
};

/**
 * Options accepted by `renegotiate()`.
 */
export type RenegotiateOptions = HoldOptions & {
	/**
	 * Constraints for `RTCPeerConnection.createOffer()`.
	 */
	rtcOfferConstraints?: RTCOfferOptions;
};

/**
 * The media kinds an operation applies to.
 */
export type MediaStreamTypes = {
	/**
	 * Whether it applies to the audio.
	 */
	audio?: boolean;
	/**
	 * Whether it applies to the video.
	 */
	video?: boolean;
};

/**
 * Reported once the peer connection exists, before it is used.
 */
export type PeerConnectionEvent = {
	/**
	 * The peer connection the session runs its media over.
	 */
	peerconnection: RTCPeerConnectionDeprecated;
};

/**
 * Reported while the call is being set up.
 */
export type ConnectingEvent = {
	/**
	 * The INVITE the call is being set up with, incoming or outgoing.
	 */
	request: IncomingRequest | OutgoingRequest;
};

/**
 * Reported just before the initial INVITE goes out.
 */
export type SendingEvent = {
	/**
	 * The INVITE about to go out, which can still be mangled.
	 */
	request: OutgoingRequest;
};

/**
 * Reported for a provisional response, so a call that is ringing.
 *
 * @remarks
 * - An incoming call progresses on the 180 the UA sends itself, so it has no
 *   response to report. Only a call the application placed carries one.
 */
export type ProgressEvent =
	| {
			/**
			 * The call is an incoming one, which we are ringing ourselves.
			 */
			originator: 'local';
			/**
			 * Nothing to report, since the 180 is ours.
			 */
			response: null;
	  }
	| {
			/**
			 * The call is an outgoing one, which the peer is ringing.
			 */
			originator: 'remote';
			/**
			 * The provisional response, whose body can still be mangled.
			 */
			response: IncomingResponse;
	  };

/**
 * Reported when the call is answered.
 *
 * @remarks
 * - An incoming call is answered from here, so it has no response to report.
 *   Only a call the application placed carries one.
 */
export type AcceptedEvent =
	| {
			/**
			 * The call is an incoming one, which we answered.
			 */
			originator: 'local';
			/**
			 * Nothing to report, since the 2xx is ours.
			 */
			response: null;
	  }
	| {
			/**
			 * The call is an outgoing one, which the peer answered.
			 */
			originator: 'remote';
			/**
			 * The 2xx response that answered the INVITE.
			 */
			response: IncomingResponse;
	  };

/**
 * Reported once the answer is acknowledged.
 *
 * @remarks
 * - The ACK of a call the application placed is the one the UA sends itself,
 *   so it is not reported. Only the ACK that arrives for an incoming call is.
 */
export type ConfirmedEvent =
	| {
			/**
			 * The call is an outgoing one, so we are the ones acknowledging.
			 */
			originator: 'local';
			/**
			 * Nothing to report, since the ACK is ours.
			 */
			ack: null;
	  }
	| {
			/**
			 * The call is an incoming one, which the peer acknowledged.
			 */
			originator: 'remote';
			/**
			 * The ACK that confirmed the call.
			 */
			ack: IncomingRequest;
	  };

/**
 * Reported when the call is over, whether it was ever established.
 */
export type EndEvent = {
	/**
	 * Which side the call ended from.
	 */
	originator: Originator;
	/**
	 * The message that ended the call, `null` when nothing on the wire did.
	 */
	message: IncomingRequest | IncomingResponse | null;
	/**
	 * Why the call ended or failed.
	 */
	cause: Cause | string;
};

/**
 * Reported for a tone sent or received within the call.
 */
export type DTMFEvent = {
	/**
	 * Which side sent the tone.
	 */
	originator: Originator;
	/**
	 * The tone itself.
	 */
	dtmf: RTCSession_DTMF;
	/**
	 * The INFO request carrying the tone.
	 */
	request: IncomingRequest | OutgoingRequest | null;
};

/**
 * Reported for an INFO sent or received within the call.
 */
export type InfoEvent = {
	/**
	 * Which side sent the INFO.
	 */
	originator: Originator;
	/**
	 * The INFO itself.
	 */
	info: RTCSession_Info;
	/**
	 * The INFO request.
	 */
	request: IncomingRequest | OutgoingRequest | undefined;
};

/**
 * Reported when either end puts the call on hold, or takes it off.
 */
export type HoldEvent = {
	/**
	 * Which side put the other on hold, or took it off.
	 */
	originator: Originator;
};

/**
 * Reported for a re-INVITE or an UPDATE the peer sent. Answering it can be
 * held back by keeping `callback`, or refused through `reject`.
 */
export type ReInviteEvent = {
	/**
	 * The re-INVITE or UPDATE that arrived.
	 */
	request: IncomingRequest;
	/**
	 * Called once the request has been answered, if the application sets it.
	 */
	callback?: VoidFunction;
	/**
	 * Turns the request down, with a 403 unless told otherwise.
	 */
	reject: (options?: RejectOptions) => void;
};

/**
 * Reported when the peer asks for the call to be transferred.
 */
export type ReferEvent = {
	/**
	 * The REFER that arrived, whose `refer_to` holds the target.
	 */
	request: IncomingRequest;
	/**
	 * Takes the transfer on, which places a call to the target.
	 */
	accept: (initCallback?: InitCallback, options?: AnswerOptions) => void;
	/**
	 * Turns the transfer down.
	 */
	reject: VoidFunction;
};

/**
 * Reported when a call arrives asking to take this one over.
 */
export type ReplacesEvent = {
	/**
	 * The INVITE that arrived asking to take this call over.
	 */
	request: IncomingRequest;
	/**
	 * Takes the replacing call on, which ends this one once the new call is
	 * confirmed.
	 */
	accept: (initCallback?: InitCallback) => void;
	/**
	 * Turns the replacing call down.
	 */
	reject: VoidFunction;
};

/**
 * Reported for each session description the call produces or takes in, so
 * that it can be looked at and mangled before it is used.
 */
export type SDPEvent = {
	/**
	 * Which side the description comes from.
	 */
	originator: Originator;
	/**
	 * Whether the description is an `offer` or an `answer`.
	 */
	type: string;
	/**
	 * The description itself. Mangling it here is what gets used.
	 */
	sdp: string;
};

/**
 * Reported for each ICE candidate gathered. Calling `ready` stops the
 * gathering and sends the description built so far.
 */
export type IceCandidateEvent = {
	/**
	 * The candidate that was gathered.
	 */
	candidate: RTCIceCandidate;
	/**
	 * Stops the gathering and sends the description built so far.
	 */
	ready: VoidFunction;
};

/**
 * Called with the session as soon as it exists, before anything is sent.
 */
export type InitCallback = (session: RTCSession) => void;

// What the two re-offer helpers take. The methods built on them are the
// public surface; this is only how they talk to each other.
type ReofferOptions = {
	extraHeaders?: string[] | null;
	onSucceeded?: (response?: IncomingResponse) => void;
	onFailed?: (response?: IncomingResponse) => void;
	rtcOfferConstraints?: RTCOfferOptions | null;
	/**
	 * Whether the UPDATE carries an offer of its own. Only `#sendUpdate()`
	 * looks at it.
	 */
	sdpOffer?: boolean;
};

/**
 * The events a {@link RTCSession} emits.
 */
export type RTCSessionEventMap = {
	/**
	 * The peer connection was created, and is there to be set up before it is
	 * used.
	 */
	peerconnection: [event: PeerConnectionEvent];
	/**
	 * The local media is in and the ICE gathering is about to start, so just
	 * before the initial INVITE or its 2xx goes out.
	 */
	connecting: [event: ConnectingEvent];
	/**
	 * The initial INVITE of an outgoing call is about to go out, and can
	 * still be mangled.
	 */
	sending: [event: SendingEvent];
	/**
	 * A provisional response was received or sent, so the call is ringing.
	 */
	progress: [event: ProgressEvent];
	/**
	 * The call was answered, so a 2xx was received or sent.
	 */
	accepted: [event: AcceptedEvent];
	/**
	 * The answer was acknowledged, so the call is established.
	 */
	confirmed: [event: ConfirmedEvent];
	/**
	 * An established call ended.
	 */
	ended: [event: EndEvent];
	/**
	 * The call never got established.
	 */
	failed: [event: EndEvent];
	/**
	 * A tone was received or sent.
	 */
	newDTMF: [event: DTMFEvent];
	/**
	 * An INFO was received or sent.
	 */
	newInfo: [event: InfoEvent];
	/**
	 * Either side put the other on hold.
	 */
	hold: [event: HoldEvent];
	/**
	 * Either side took the other off hold.
	 */
	unhold: [event: HoldEvent];
	/**
	 * The local media was muted.
	 */
	muted: [event: MediaStreamTypes];
	/**
	 * The local media was unmuted.
	 */
	unmuted: [event: MediaStreamTypes];
	/**
	 * A re-INVITE arrived.
	 */
	reinvite: [event: ReInviteEvent];
	/**
	 * An UPDATE arrived.
	 */
	update: [event: ReInviteEvent];
	/**
	 * The peer asked for the call to be transferred, which taking on places
	 * a call to the target.
	 */
	refer: [event: ReferEvent];
	/**
	 * A call arrived asking to take this one over, which taking on ends this
	 * call once the new one is established.
	 */
	replaces: [event: ReplacesEvent];
	/**
	 * A session description is about to be used, and can still be mangled.
	 */
	sdp: [event: SDPEvent];
	/**
	 * A local ICE candidate was gathered.
	 */
	icecandidate: [event: IceCandidateEvent];
	/**
	 * `getUserMedia()` failed, and the call is given up.
	 */
	getusermediafailed: [error: unknown];
	/**
	 * `RTCPeerConnection.createOffer()` failed.
	 */
	'peerconnection:createofferfailed': [error: unknown];
	/**
	 * `RTCPeerConnection.createAnswer()` failed.
	 */
	'peerconnection:createanswerfailed': [error: unknown];
	/**
	 * `RTCPeerConnection.setLocalDescription()` failed.
	 */
	'peerconnection:setlocaldescriptionfailed': [error: unknown];
	/**
	 * `RTCPeerConnection.setRemoteDescription()` failed.
	 */
	'peerconnection:setremotedescriptionfailed': [error: unknown];
	// Private events.
	/**
	 * @internal
	 */
	'@new': [event: RTCSessionEvent];
	/**
	 * A session this one spawned: the call a REFER asked for, or the call a
	 * replacing INVITE brings. Reported so that the UA takes it over too.
	 *
	 * @internal
	 */
	'@newsession': [session: RTCSession];
	/**
	 * @internal
	 */
	'@closed': [];
	/**
	 * Emitted just before `failed`, so that the transfer machinery can
	 * report the outcome before the application is told.
	 *
	 * @internal
	 */
	'@failed': [event: EndEvent];
};

/**
 * The listeners the application registers through the `eventHandlers` option
 * of `UA.call()`.
 */
export type RTCSessionEventHandlers = {
	[K in keyof RTCSessionEventMap]: (...args: RTCSessionEventMap[K]) => void;
};

/**
 * An audio and/or video call.
 *
 * @remarks
 * - Applications get one from `UA.call()`, and from the UA's `newRTCSession`
 *   event when the peer is the one calling.
 *
 * @example
 * ```ts
 * const session = ua.call('sip:bob@example.com', {
 *   mediaConstraints: { audio: true, video: false },
 * });
 *
 * session.on('confirmed', () => console.log('call established'));
 * session.on('ended', ({ cause }) => console.log('call ended', cause));
 * ```
 */
export class RTCSession extends EnhancedEventEmitter<RTCSessionEventMap> {
	#ua: UACore;
	#id?: string;
	#status = Status.INIT;
	#dialog?: Dialog;
	// Whether `terminate()` is holding the BYE back until the ACK of a 2xx
	// arrives, which is the only time the dialog outlives the session.
	// RFC 3261 section 15.
	#byeDeferred = false;
	#earlyDialogs: Record<string, Dialog> = {};
	#contact?: string;
	#fromTag?: string;
	#toTag?: string;
	// The RTCPeerConnection instance.
	#connection?: RTCPeerConnectionDeprecated;
	// Prevent races on serial PeerConnction operations.
	#connectionPromiseQueue: Promise<unknown> = Promise.resolve();
	// Incoming/Outgoing request being currently processed.
	#request?: IncomingRequest | OutgoingRequest;
	// Cancel state for initial outgoing request.
	#isCanceled = false;
	#cancelReason = '';
	// RTCSession confirmation flag.
	#isConfirmed = false;
	// Is late SDP being negotiated.
	#lateSdp = false;
	// Default rtcOfferConstraints and rtcAnswerConstrainsts (passed in connect() or answer()).
	#rtcOfferConstraints?: RTCOfferOptions;
	#rtcAnswerConstraints?: RTCOfferOptions;
	// Local MediaStream.
	#localMediaStream?: MediaStream;
	#localMediaStreamLocallyGenerated = false;
	// Flag to indicate PeerConnection ready for new actions.
	#rtcReady = true;
	// Flag to indicate ICE candidate gathering is finished even if iceGatheringState is not yet 'complete'.
	#iceReady = false;
	// SIP Timers.
	#timers: {
		ackTimer: ReturnType<typeof setTimeout> | undefined;
		expiresTimer: ReturnType<typeof setTimeout> | undefined;
		invite2xxTimer: ReturnType<typeof setTimeout> | undefined;
		userNoAnswerTimer: ReturnType<typeof setTimeout> | undefined;
	} = {
		ackTimer: undefined,
		expiresTimer: undefined,
		invite2xxTimer: undefined,
		userNoAnswerTimer: undefined,
	};
	// Session info.
	#direction?: SessionDirection;
	#localIdentity?: NameAddrHeader;
	#remoteIdentity?: NameAddrHeader;
	#startTime?: Date;
	#endTime?: Date;
	#tones?: string;
	// Mute/Hold state.
	#audioMuted = false;
	#videoMuted = false;
	#localHold = false;
	#remoteHold = false;
	// Session timers (RFC 4028), which the constructor fills in from the UA
	// configuration.
	#sessionTimers: {
		enabled: boolean;
		refreshMethod: string;
		defaultExpires: number;
		currentExpires: number | null;
		running: boolean;
		refresher: boolean;
		timer: ReturnType<typeof setTimeout> | undefined;
	};
	// Map of ReferSubscriber instances indexed by the REFER's CSeq number.
	#referSubscribers: Record<number, RTCSession_ReferSubscriber> = {};
	// Custom session empty object for high level use.
	#data: unknown = {};

	/**
	 * @param ua - The UA the call belongs to.
	 *
	 * @internal
	 */
	constructor(ua: UACore) {
		logger.debug('new');

		super();

		this.#ua = ua;

		this.#sessionTimers = {
			enabled: this.#ua.configuration.sessionTimers,
			refreshMethod: this.#ua.configuration.sessionTimersRefreshMethod,
			defaultExpires: JsSIP_C.SESSION_EXPIRES_SEC,
			currentExpires: null,
			running: false,
			refresher: false,
			timer: undefined, // A setTimeout.
		};
	}

	/**
	 * User API
	 */

	// Expose session failed/ended causes as a property of the RTCSession instance.
	//
	// NOTE: Typed with the public name rather than `Cause`, so that it
	// reads the same way in the declarations as in the documentation.
	get causes(): typeof JsSIP_C.causes {
		return JsSIP_C.causes;
	}

	/**
	 * Identifier of the call, which is its Call-ID and its local tag.
	 */
	get id(): string | null {
		return this.#id ?? null;
	}

	/**
	 * The peer connection the call runs its media over, there to be set up
	 * and read.
	 *
	 * @remarks
	 * - It exists from `UA.call()` on an outgoing call, and from
	 *   {@link RTCSession.answer} on an incoming one.
	 */
	get connection(): RTCPeerConnectionDeprecated | null {
		return this.#connection ?? null;
	}

	/**
	 * The address we put in the Contact header field of the call's requests.
	 */
	get contact(): string | null {
		return this.#contact ?? null;
	}

	/**
	 * Which side placed the call.
	 */
	get direction(): SessionDirection | null {
		return this.#direction ?? null;
	}

	/**
	 * Our own identity, so the From of an outgoing call and the To of an
	 * incoming one.
	 */
	get local_identity(): NameAddrHeader | null {
		return this.#localIdentity ?? null;
	}

	/**
	 * The peer's identity, so the To of an outgoing call and the From of an
	 * incoming one.
	 */
	get remote_identity(): NameAddrHeader | null {
		return this.#remoteIdentity ?? null;
	}

	/**
	 * When the call was answered, taken at the `accepted` event.
	 */
	get start_time(): Date | null {
		return this.#startTime ?? null;
	}

	/**
	 * When the call ended, taken at the `ended` event.
	 */
	get end_time(): Date | null {
		return this.#endTime ?? null;
	}

	/**
	 * Anything the application wants to keep along with the call.
	 */
	get data(): unknown {
		return this.#data;
	}

	/**
	 * Anything the application wants to keep along with the call.
	 */
	set data(data: unknown) {
		this.#data = data;
	}

	/**
	 * @internal
	 */
	get status(): Status {
		return this.#status;
	}

	/**
	 * Whether the session is in progress, so neither established nor ended.
	 */
	isInProgress(): boolean {
		switch (this.#status) {
			case Status.INIT:
			case Status.INVITE_SENT:
			case Status.PROVISIONAL_RESPONSE_RECEIVED:
			case Status.INVITE_RECEIVED:
			case Status.WAITING_FOR_ANSWER: {
				return true;
			}

			default: {
				return false;
			}
		}
	}

	/**
	 * Whether the session is established.
	 */
	isEstablished(): boolean {
		switch (this.#status) {
			case Status.ANSWERED:
			case Status.WAITING_FOR_ACK:
			case Status.CONFIRMED: {
				return true;
			}

			default: {
				return false;
			}
		}
	}

	/**
	 * Whether the session is ended.
	 */
	isEnded(): boolean {
		switch (this.#status) {
			case Status.CANCELED:
			case Status.TERMINATED: {
				return true;
			}

			default: {
				return false;
			}
		}
	}

	/**
	 * Whether the local audio and video are muted.
	 */
	isMuted(): MediaStreamTypes {
		return {
			audio: this.#audioMuted,
			video: this.#videoMuted,
		};
	}

	/**
	 * Whether each side of the session is on hold.
	 */
	isOnHold(): OnHoldResult {
		return {
			local: this.#localHold,
			remote: this.#remoteHold,
		};
	}

	/**
	 * Place the call, which is what `UA.call()` does.
	 *
	 * @internal
	 */
	connect(
		target: string | URI,
		options: CallOptions = {},
		initCallback?: InitCallback
	): void {
		logger.debug('connect()');

		// Check target.
		if (target === undefined) {
			throw new TypeError('Not enough arguments');
		}

		// Check Session Status.
		if (this.#status !== Status.INIT) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

		const originalTarget = target;
		const eventHandlers = Utils.cloneObject(options.eventHandlers);
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const mediaConstraints = Utils.cloneObject(options.mediaConstraints, {
			audio: true,
			video: true,
		});
		const mediaStream = options.mediaStream || null;
		const pcConfig = Utils.cloneObject(options.pcConfig, { iceServers: [] });
		const rtcConstraints = options.rtcConstraints || null;
		const rtcOfferConstraints = options.rtcOfferConstraints;

		this.#rtcOfferConstraints = rtcOfferConstraints;
		this.#rtcAnswerConstraints = options.rtcAnswerConstraints ?? undefined;

		this.#data = options.data || this.#data;

		// Check WebRTC support.

		if (!window.RTCPeerConnection) {
			throw new Exceptions.NotSupportedError('WebRTC not supported');
		}

		// Check target validity.
		const targetUri = Utils.normalizeTarget(target, this.#ua.hostPortParams);

		if (!targetUri) {
			throw new TypeError(`Invalid target: ${originalTarget}`);
		}

		// Session Timers.
		if (this.#sessionTimers.enabled) {
			if (Utils.isDecimal(options.sessionTimersExpires)) {
				if (options.sessionTimersExpires! >= JsSIP_C.MIN_SESSION_EXPIRES_SEC) {
					this.#sessionTimers.defaultExpires = options.sessionTimersExpires!;
				} else {
					this.#sessionTimers.defaultExpires = JsSIP_C.SESSION_EXPIRES_SEC;
				}
			}
		}

		// Set event handlers. The map pairs each name with the listener of
		// that event, which the loop cannot express on its own.
		const emitter = this as unknown as EnhancedEventEmitter;

		for (const [event, handler] of Object.entries(eventHandlers)) {
			emitter.on(event, handler as unknown as (...args: unknown[]) => void);
		}

		// Session parameter initialization.
		this.#fromTag = Utils.newTag();

		// Set anonymous property.
		const anonymous = options.anonymous || false;

		const requestParams: OutgoingRequestParams = {
			from_tag: this.#fromTag,
		};

		this.#contact = this.#ua.contact.toString({
			anonymous,
			outbound: true,
		});

		if (anonymous) {
			requestParams.from_display_name = 'Anonymous';
			requestParams.from_uri = new URI('sip', 'anonymous', 'anonymous.invalid');

			extraHeaders.push(
				`P-Preferred-Identity: ${this.#ua.configuration.uri.toString()}`
			);
			extraHeaders.push('Privacy: id');
		} else if (options.fromUserName) {
			requestParams.from_uri = new URI(
				'sip',
				options.fromUserName,
				this.#ua.configuration.uri.host
			);

			extraHeaders.push(
				`P-Preferred-Identity: ${this.#ua.configuration.uri.toString()}`
			);
		}

		if (options.fromDisplayName) {
			requestParams.from_display_name = options.fromDisplayName;
		}

		extraHeaders.push(`Contact: ${this.#contact}`);
		extraHeaders.push('Content-Type: application/sdp');

		if (this.#sessionTimers.enabled) {
			extraHeaders.push(
				`Session-Expires: ${this.#sessionTimers.defaultExpires}${this.#ua.configuration.sessionTimersForceRefresher ? ';refresher=uac' : ''}`
			);
		}

		this.#request = new InitialOutgoingInviteRequest(
			targetUri,
			this.#ua,
			requestParams,
			extraHeaders
		);

		this.#id = `${this.#request.call_id}${this.#fromTag}`;

		// Create a new RTCPeerConnection instance.
		this.#createRTCConnection(pcConfig, rtcConstraints);

		// Set internal properties.
		this.#direction = 'outgoing';
		this.#localIdentity = this.#request.from;
		this.#remoteIdentity = this.#request.to;

		// User explicitly provided a newRTCSession callback for this session.
		if (initCallback) {
			initCallback(this);
		}

		this.#newRTCSession('local', this.#request);

		this.#sendInitialRequest(
			mediaConstraints,
			rtcOfferConstraints,
			mediaStream
		);
	}

	/**
	 * Take on an incoming call, which is what the UA does with an INVITE
	 * that starts one.
	 *
	 * @internal
	 */
	init_incoming(request: IncomingRequest, initCallback?: InitCallback): void {
		logger.debug('init_incoming()');

		let expires;
		const contentType = request.hasHeader('Content-Type')
			? request.getHeader('Content-Type')!.toLowerCase()
			: undefined;

		// Check body and content type.
		if (request.body && contentType !== 'application/sdp') {
			request.reply(415);

			return;
		}

		// The From tag is mandatory to create a dialog.
		if (!request.from_tag) {
			logger.debug('invalid INVITE, no From tag');

			request.reply(400, 'Missing From tag');

			return;
		}

		// Session parameter initialization.
		this.#status = Status.INVITE_RECEIVED;
		this.#fromTag = request.from_tag;
		this.#id = `${request.call_id}${request.from_tag}`;
		this.#request = request;
		this.#contact = this.#ua.contact.toString();

		// Get the Expires header value if exists.
		if (request.hasHeader('expires')) {
			expires = Number(request.getHeader('expires')) * 1000;
		}

		// Set the to_tag before
		// replying a response code that will create a dialog.
		request.to_tag = Utils.newTag();

		/**
		 * A dialog creation error can only be caused by the received request,
		 * since the To tag is set above.
		 *
		 * NOTE: `_createDialog()` reports it through the 'failed' event.
		 */
		if (!this.#createDialog(request, 'UAS', true)) {
			request.reply(400, 'Error creating dialog');

			return;
		}

		if (request.body) {
			this.#lateSdp = false;
		} else {
			this.#lateSdp = true;
		}

		this.#status = Status.WAITING_FOR_ANSWER;

		// Set userNoAnswerTimer.
		this.#timers.userNoAnswerTimer = setTimeout(() => {
			request.reply(408);
			this.#failed('local', null, Cause.NO_ANSWER);
		}, this.#ua.configuration.noAnswerTimeout * 1000);

		// Set expiresTimer
		// RFC3261 13.3.1
		if (expires) {
			this.#timers.expiresTimer = setTimeout(() => {
				if (this.#status === Status.WAITING_FOR_ANSWER) {
					request.reply(487);
					this.#failed('system', null, Cause.EXPIRES);
				}
			}, expires);
		}

		// Set internal properties.
		this.#direction = 'incoming';
		this.#localIdentity = request.to;
		this.#remoteIdentity = request.from;

		// A init callback was specifically defined.
		if (initCallback) {
			initCallback(this);
		}

		// Fire 'newRTCSession' event.
		this.#newRTCSession('remote', request);

		// The user may have rejected the call in the 'newRTCSession' event.
		if ((this.#status as Status) === Status.TERMINATED) {
			return;
		}

		// Reply 180.
		request.reply(180, null, [`Contact: ${this.#contact}`]);

		// Fire 'progress' event.
		this.#progress('local');
	}

	/**
	 * Answer the call.
	 */
	answer(options: AnswerOptions = {}): void {
		logger.debug('answer()');

		// Check Session Direction and Status.
		if (this.#direction !== 'incoming') {
			throw new Exceptions.NotSupportedError(
				'"answer" not supported for outgoing RTCSession'
			);
		}

		// Check Session status.
		if (this.#status !== Status.WAITING_FOR_ANSWER) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

		const request = this.#incoming;
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const mediaConstraints = Utils.cloneObject(options.mediaConstraints);
		const mediaStream = options.mediaStream || null;
		const pcConfig = Utils.cloneObject(options.pcConfig, { iceServers: [] });
		const rtcConstraints = options.rtcConstraints || null;
		const rtcAnswerConstraints = options.rtcAnswerConstraints;
		const rtcOfferConstraints = Utils.cloneObject(options.rtcOfferConstraints);

		let tracks;
		let peerHasAudioLine = false;
		let peerHasVideoLine = false;
		let peerOffersFullAudio = false;
		let peerOffersFullVideo = false;

		this.#rtcAnswerConstraints = rtcAnswerConstraints;
		this.#rtcOfferConstraints = options.rtcOfferConstraints ?? undefined;

		this.#data = options.data || this.#data;

		// Session Timers.
		if (this.#sessionTimers.enabled) {
			if (Utils.isDecimal(options.sessionTimersExpires)) {
				if (options.sessionTimersExpires! >= JsSIP_C.MIN_SESSION_EXPIRES_SEC) {
					this.#sessionTimers.defaultExpires = options.sessionTimersExpires!;
				} else {
					this.#sessionTimers.defaultExpires = JsSIP_C.SESSION_EXPIRES_SEC;
				}
			}
		}

		this.#status = Status.ANSWERED;

		/**
		 * A dialog creation error can only be caused by the received request,
		 * since the To tag is set above.
		 *
		 * NOTE: `_createDialog()` reports it through the 'failed' event.
		 */
		if (!this.#createDialog(request, 'UAS')) {
			request.reply(400, 'Error creating dialog');

			return;
		}

		clearTimeout(this.#timers.userNoAnswerTimer);

		extraHeaders.unshift(`Contact: ${this.#contact}`);

		// Determine incoming media from incoming SDP offer (if any).
		const sdp = request.parseSDP();

		// Make sure sdp.media is an array, not the case if there is only one media.
		if (!Array.isArray(sdp.media)) {
			sdp.media = [sdp.media];
		}

		// Go through all medias in SDP to find offered capabilities to answer with.
		for (const m of sdp.media) {
			if (m.type === 'audio') {
				peerHasAudioLine = true;

				if (!m.direction || m.direction === 'sendrecv') {
					peerOffersFullAudio = true;
				}
			}

			if (m.type === 'video') {
				peerHasVideoLine = true;

				if (!m.direction || m.direction === 'sendrecv') {
					peerOffersFullVideo = true;
				}
			}
		}

		// Remove audio from mediaStream if suggested by mediaConstraints.
		if (mediaStream && mediaConstraints.audio === false) {
			tracks = mediaStream.getAudioTracks();

			for (const track of tracks) {
				mediaStream.removeTrack(track);
			}
		}

		// Remove video from mediaStream if suggested by mediaConstraints.
		if (mediaStream && mediaConstraints.video === false) {
			tracks = mediaStream.getVideoTracks();

			for (const track of tracks) {
				mediaStream.removeTrack(track);
			}
		}

		// Set audio constraints based on incoming stream if not supplied.
		if (!mediaStream && mediaConstraints.audio === undefined) {
			mediaConstraints.audio = peerOffersFullAudio;
		}

		// Set video constraints based on incoming stream if not supplied.
		if (!mediaStream && mediaConstraints.video === undefined) {
			mediaConstraints.video = peerOffersFullVideo;
		}

		// Don't ask for audio if the incoming offer has no audio section.
		if (
			!mediaStream &&
			!peerHasAudioLine &&
			!rtcOfferConstraints.offerToReceiveAudio
		) {
			mediaConstraints.audio = false;
		}

		// Don't ask for video if the incoming offer has no video section.
		if (
			!mediaStream &&
			!peerHasVideoLine &&
			!rtcOfferConstraints.offerToReceiveVideo
		) {
			mediaConstraints.video = false;
		}

		// Create a new RTCPeerConnection instance.
		// TODO: This may throw an error, should react.
		this.#createRTCConnection(pcConfig, rtcConstraints);

		Promise.resolve()
			// Handle local MediaStream.
			.then(() => {
				// A local MediaStream is given, use it.
				if (mediaStream) {
					return mediaStream;
				}

				// Audio and/or video requested, prompt getUserMedia.
				else if (mediaConstraints.audio || mediaConstraints.video) {
					this.#localMediaStreamLocallyGenerated = true;

					return navigator.mediaDevices
						.getUserMedia(mediaConstraints)
						.catch(error => {
							if (this.#status === Status.TERMINATED) {
								throw new Error('terminated');
							}

							request.reply(480);
							this.#failed('local', null, Cause.USER_DENIED_MEDIA_ACCESS);

							logger.warn('emit "getusermediafailed" [error:%o]', error);

							this.emit('getusermediafailed', error);

							throw new Error('getUserMedia() failed');
						});
				}

				// No media was asked for and none was given.
				return undefined;
			})
			// Attach MediaStream to RTCPeerconnection.
			.then(stream => {
				if (this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				this.#localMediaStream = stream ?? undefined;

				if (stream) {
					stream.getTracks().forEach(track => {
						this.#connection!.addTrack(track, stream);
					});
				}
			})
			// Set remote description.
			.then(() => {
				if (this.#lateSdp) {
					return;
				}

				const e: SDPEvent = {
					originator: 'remote',
					type: 'offer',
					sdp: request.body,
				};

				this.emit('sdp', e);

				const offer = new RTCSessionDescription({ type: 'offer', sdp: e.sdp });

				this.#connectionPromiseQueue = this.#connectionPromiseQueue
					.then(() => this.#connection!.setRemoteDescription(offer))
					.catch(error => {
						request.reply(488);

						this.#failed('system', null, Cause.WEBRTC_ERROR);

						logger.warn(
							'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
							error
						);

						this.emit('peerconnection:setremotedescriptionfailed', error);

						throw new Error('peerconnection.setRemoteDescription() failed');
					});

				return this.#connectionPromiseQueue;
			})
			// Create local description.
			.then(() => {
				if (this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				// TODO: Is this event already useful?
				this.#connecting(request);

				if (!this.#lateSdp) {
					return this.#createLocalDescription(
						'answer',
						rtcAnswerConstraints
					).catch(() => {
						request.reply(500);

						throw new Error('_createLocalDescription() failed');
					});
				} else {
					return this.#createLocalDescription(
						'offer',
						this.#rtcOfferConstraints
					).catch(() => {
						request.reply(500);

						throw new Error('_createLocalDescription() failed');
					});
				}
			})
			// Send reply.
			.then(desc => {
				if (this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				this.#handleSessionTimersInIncomingRequest(request, extraHeaders);

				request.reply(
					200,
					null,
					extraHeaders,
					desc,
					() => {
						this.#status = Status.WAITING_FOR_ACK;

						this.#setInvite2xxTimer(request, desc);
						this.#setACKTimer();
						this.#accepted('local');
					},
					() => {
						this.#failed('system', null, Cause.CONNECTION_ERROR);
					}
				);
			})
			.catch(error => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				logger.warn(`answer() failed: ${error.message}`);

				this.#failed('system', error.message, Cause.INTERNAL_ERROR);
			});
	}

	/**
	 * Terminate the call.
	 */
	terminate(options: TerminateOptions = {}): void {
		logger.debug('terminate()');

		// Check Session Status.
		if (this.#status === Status.TERMINATED) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

		const cause = options.cause || Cause.BYE;
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const body = options.body;

		let cancelReason;
		let statusCode = options.status_code;
		let reasonPhrase = options.reason_phrase;

		switch (this.#status) {
			// - UAC -
			case Status.INIT:
			case Status.INVITE_SENT:
			case Status.PROVISIONAL_RESPONSE_RECEIVED: {
				logger.debug('canceling session');

				if (statusCode && (statusCode < 200 || statusCode >= 700)) {
					throw new TypeError(`Invalid status_code: ${statusCode}`);
				} else if (statusCode) {
					reasonPhrase =
						reasonPhrase || JsSIP_C.REASON_PHRASE[statusCode] || '';
					cancelReason = `SIP ;cause=${statusCode} ;text="${reasonPhrase}"`;
				}

				// Check Session Status.
				if (
					this.#status === Status.INIT ||
					this.#status === Status.INVITE_SENT
				) {
					this.#isCanceled = true;
					this.#cancelReason = cancelReason ?? '';
				} else if (this.#status === Status.PROVISIONAL_RESPONSE_RECEIVED) {
					this.#outgoing.cancel(cancelReason);
				}

				this.#status = Status.CANCELED;

				this.#failed('local', null, Cause.CANCELED);

				break;
			}

			// - UAS -
			case Status.WAITING_FOR_ANSWER:
			case Status.ANSWERED: {
				logger.debug('rejecting session');

				statusCode = statusCode || 480;

				if (statusCode < 300 || statusCode >= 700) {
					throw new TypeError(`Invalid status_code: ${statusCode}`);
				}

				this.#incoming.reply(statusCode, reasonPhrase, extraHeaders, body);
				this.#failed('local', null, Cause.REJECTED);

				break;
			}

			case Status.WAITING_FOR_ACK:
			case Status.CONFIRMED: {
				logger.debug('terminating session');

				reasonPhrase =
					options.reason_phrase || JsSIP_C.REASON_PHRASE[statusCode!] || '';

				if (statusCode && (statusCode < 200 || statusCode >= 700)) {
					throw new TypeError(`Invalid status_code: ${statusCode}`);
				} else if (statusCode) {
					extraHeaders.push(
						`Reason: SIP ;cause=${statusCode}; text="${reasonPhrase}"`
					);
				}

				// RFC 3261 section 15 (Terminating a session):
				//
				// "...the callee's UA MUST NOT send a BYE on a confirmed dialog
				// until it has received an ACK for its 2xx response or until the server
				// transaction times out."
				if (
					this.#status === Status.WAITING_FOR_ACK &&
					this.#direction === 'incoming' &&
					this.#incoming.server_transaction!.state !==
						Transactions.Status.TERMINATED
				) {
					// The teardown below leaves the dialog alive: the ACK comes in
					// through it, and the BYE goes out within it.
					this.#byeDeferred = true;

					const sendBye = (): void => {
						// Whichever of the two happens first sends it.
						if (!this.#byeDeferred) {
							return;
						}

						this.#byeDeferred = false;

						this.sendRequest(Method.BYE, {
							extraHeaders,
							body,
						});

						this.#dialog?.terminate();
						this.#dialog = undefined;
					};

					// Send the BYE as soon as the ACK is received...
					this.receiveRequest = ({ method }) => {
						if (method === Method.ACK) {
							sendBye();
						}
					};

					// .., or when the INVITE transaction times out
					this.#incoming.server_transaction!.on('@statechanged', () => {
						if (
							this.#incoming.server_transaction!.state ===
							Transactions.Status.TERMINATED
						) {
							sendBye();
						}
					});

					this.#ended('local', null, cause);
				} else {
					this.sendRequest(Method.BYE, {
						extraHeaders,
						body,
					});

					this.#ended('local', null, cause);
				}
			}
		}
	}

	/**
	 * Send one or more DTMF tones within the call.
	 *
	 * @param tones - One or more of `0` to `9`, `A` to `D`, `R`, `#` and `*`.
	 *
	 * @throws
	 * - `TypeError` if a tone is not one of the accepted ones, or `duration`
	 *   or `interToneGap` is not a number.
	 * - {@link Exceptions.InvalidStateError} if the call is neither
	 *   established, waiting for the ACK, nor ringing.
	 */
	sendDTMF(tones: string | number, options: DTMFOptions = {}): void {
		logger.debug('sendDTMF() | tones: %s', tones);

		let duration = options.duration || null;
		let interToneGap = options.interToneGap || null;
		const transportType = options.transportType || JsSIP_C.DTMF_TRANSPORT.INFO;

		if (tones === undefined) {
			throw new TypeError('Not enough arguments');
		}

		// Check Session Status.
		if (
			this.#status !== Status.CONFIRMED &&
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.PROVISIONAL_RESPONSE_RECEIVED
		) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

		// Check Transport type.
		if (
			transportType !== JsSIP_C.DTMF_TRANSPORT.INFO &&
			transportType !== JsSIP_C.DTMF_TRANSPORT.RFC2833
		) {
			throw new TypeError(`invalid transportType: ${transportType}`);
		}

		// Convert to string.
		if (typeof tones === 'number') {
			tones = tones.toString();
		}

		// Check tones.
		if (typeof tones !== 'string' || !TONES_REGEXP.test(tones)) {
			throw new TypeError(`Invalid tones: ${tones}`);
		}

		// Check duration.
		if (duration && !Utils.isDecimal(duration)) {
			throw new TypeError(`Invalid tone duration: ${duration}`);
		} else if (!duration) {
			duration = DTMF_DEFAULT_DURATION_MS;
		} else if (duration < DTMF_MIN_DURATION_MS) {
			logger.debug(
				`"duration" value is lower than the minimum allowed, setting it to ${DTMF_MIN_DURATION_MS} milliseconds`
			);
			duration = DTMF_MIN_DURATION_MS;
		} else if (duration > DTMF_MAX_DURATION_MS) {
			logger.debug(
				`"duration" value is greater than the maximum allowed, setting it to ${DTMF_MAX_DURATION_MS} milliseconds`
			);
			duration = DTMF_MAX_DURATION_MS;
		} else {
			duration = Math.abs(duration);
		}

		options.duration = duration;

		// Check interToneGap.
		if (interToneGap && !Utils.isDecimal(interToneGap)) {
			throw new TypeError(`Invalid interToneGap: ${interToneGap}`);
		} else if (!interToneGap) {
			interToneGap = DTMF_DEFAULT_INTER_TONE_GAP_MS;
		} else if (interToneGap < DTMF_MIN_INTER_TONE_GAP_MS) {
			logger.debug(
				`"interToneGap" value is lower than the minimum allowed, setting it to ${DTMF_MIN_INTER_TONE_GAP_MS} milliseconds`
			);
			interToneGap = DTMF_MIN_INTER_TONE_GAP_MS;
		} else {
			interToneGap = Math.abs(interToneGap);
		}

		// RFC2833. Let RTCDTMFSender enqueue the DTMFs.
		if (transportType === JsSIP_C.DTMF_TRANSPORT.RFC2833) {
			// Send DTMF in current audio RTP stream.
			const sender = this.#getDTMFRTPSender();

			if (sender) {
				// Add remaining buffered tones.
				tones = sender.toneBuffer + tones;
				// Insert tones.
				sender.insertDTMF(tones, duration, interToneGap);
			}

			return;
		}

		if (this.#tones) {
			// Tones are already queued, just add to the queue.
			this.#tones += tones;

			return;
		}

		this.#tones = tones;

		// Send the first tone.
		_sendDTMF.call(this);

		function _sendDTMF(this: RTCSession): void {
			let timeout;

			// The state is checked per tone, since the string is sent over as
			// many requests spread over as much time.
			if (
				!this.#tones ||
				(this.#status !== Status.CONFIRMED &&
					this.#status !== Status.WAITING_FOR_ACK &&
					this.#status !== Status.PROVISIONAL_RESPONSE_RECEIVED)
			) {
				// Stop sending DTMF.
				this.#tones = undefined;

				return;
			}

			// Retrieve the next tone.
			const tone = this.#tones[0];

			// Remove the tone from this.#tones.
			this.#tones = this.#tones.substring(1);

			if (tone === ',') {
				timeout = 2000;
			} else {
				// Send DTMF via SIP INFO messages.
				const dtmf = this.#createDTMF();

				// A tone that fails stops the ones still queued.
				dtmf.on('failed', () => {
					this.#tones = undefined;
				});

				dtmf.send(tone!, options);
				timeout = duration! + interToneGap!;
			}

			// Set timeout for the next tone.
			setTimeout(_sendDTMF.bind(this), timeout);
		}
	}

	/**
	 * Send an INFO request within the call.
	 *
	 * @param contentType - Value of the Content-Type header field.
	 * @param body - Body of the request.
	 *
	 * @throws
	 * - {@link Exceptions.InvalidStateError} if the call is neither
	 *   established, waiting for the ACK, nor ringing.
	 */
	sendInfo(
		contentType: string,
		body?: string,
		options: ExtraHeaders = {}
	): void {
		logger.debug('sendInfo()');

		// Check Session Status.
		if (
			this.#status !== Status.CONFIRMED &&
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.PROVISIONAL_RESPONSE_RECEIVED
		) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

		this.#createInfo().send(contentType, body, options);
	}

	/**
	 * Answer the senders the given child asks for, which is how anything the
	 * call owns gets a request out.
	 */
	#serveRequestSenders(child: {
		on(
			eventName: '@getrequestsender',
			listener: (...args: GetRequestSender) => void
		): unknown;
	}): void {
		child.on('@getrequestsender', (method, options, callback) => {
			const requestSender = this.createRequestSender(method, options);

			// Without a dialog there is nothing to send within, which leaves the
			// child waiting for a sender that never comes.
			if (requestSender) {
				callback(requestSender);
			}
		});
	}

	/**
	 * Build a DTMF handler, listening for what it reports.
	 */
	#createDTMF(): RTCSession_DTMF {
		const dtmf = new RTCSession_DTMF();

		this.#serveRequestSenders(dtmf);

		dtmf.on('@newdtmf', (originator, request) => {
			this.emit('newDTMF', { originator, dtmf, request });
		});

		dtmf.on('@transporterror', () => {
			this.onTransportError();
		});

		dtmf.on('@requesttimeout', () => {
			this.onRequestTimeout();
		});

		dtmf.on('@dialogerror', () => {
			this.onDialogError();
		});

		return dtmf;
	}

	/**
	 * Build an INFO handler, listening for what it reports.
	 */
	#createInfo(): RTCSession_Info {
		const info = new RTCSession_Info();

		this.#serveRequestSenders(info);

		info.on('@newinfo', (originator, request) => {
			this.emit('newInfo', { originator, info, request });
		});

		info.on('@transporterror', () => {
			this.onTransportError();
		});

		info.on('@requesttimeout', () => {
			this.onRequestTimeout();
		});

		info.on('@dialogerror', () => {
			this.onDialogError();
		});

		return info;
	}

	/**
	 * Mute the local audio and/or video.
	 */
	mute(options: MediaStreamTypes = { audio: true, video: false }): void {
		logger.debug('mute()');

		let audioMuted = false,
			videoMuted = false;

		if (this.#audioMuted === false && options.audio) {
			audioMuted = true;
			this.#audioMuted = true;
			this.#toggleMuteAudio(true);
		}

		if (this.#videoMuted === false && options.video) {
			videoMuted = true;
			this.#videoMuted = true;
			this.#toggleMuteVideo(true);
		}

		if (audioMuted === true || videoMuted === true) {
			this.#onmute({
				audio: audioMuted,
				video: videoMuted,
			});
		}
	}

	/**
	 * Unmute the local audio and/or video.
	 */
	unmute(options: MediaStreamTypes = { audio: true, video: true }): void {
		logger.debug('unmute()');

		let audioUnMuted = false,
			videoUnMuted = false;

		if (this.#audioMuted === true && options.audio) {
			audioUnMuted = true;
			this.#audioMuted = false;

			if (this.#localHold === false) {
				this.#toggleMuteAudio(false);
			}
		}

		if (this.#videoMuted === true && options.video) {
			videoUnMuted = true;
			this.#videoMuted = false;

			if (this.#localHold === false) {
				this.#toggleMuteVideo(false);
			}
		}

		if (audioUnMuted === true || videoUnMuted === true) {
			this.#onunmute({
				audio: audioUnMuted,
				video: videoUnMuted,
			});
		}
	}

	/**
	 * Put the call on hold, by sending a re-INVITE or an UPDATE.
	 *
	 * @param done - Called once the renegotiation has succeeded.
	 *
	 * @returns `false` if the call is not in a state to be renegotiated, or
	 *   is already on hold.
	 */
	hold(options: HoldOptions = {}, done?: VoidFunction): boolean {
		logger.debug('hold()');

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			return false;
		}

		if (this.#localHold === true) {
			return false;
		}

		if (!this.isReadyToReOffer()) {
			return false;
		}

		this.#localHold = true;
		this.#onhold('local');

		const onSucceeded = (): void => {
			if (done) {
				done();
			}
		};

		const onFailed = (): void => {
			this.terminate({
				cause: Cause.WEBRTC_ERROR,
				status_code: 500,
				reason_phrase: 'Hold Failed',
			});
		};

		if (options.useUpdate) {
			this.#sendUpdate({
				sdpOffer: true,
				onSucceeded,
				onFailed,
				extraHeaders: options.extraHeaders,
			});
		} else {
			this.#sendReinvite({
				onSucceeded,
				onFailed,
				extraHeaders: options.extraHeaders,
			});
		}

		return true;
	}

	/**
	 * Resume the call from hold, by sending a re-INVITE or an UPDATE.
	 *
	 * @param done - Called once the renegotiation has succeeded.
	 *
	 * @returns `false` if the call is not in a state to be renegotiated, or
	 *   is not on hold.
	 */
	unhold(options: HoldOptions = {}, done?: VoidFunction): boolean {
		logger.debug('unhold()');

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			return false;
		}

		if (this.#localHold === false) {
			return false;
		}

		if (!this.isReadyToReOffer()) {
			return false;
		}

		this.#localHold = false;
		this.#onunhold('local');

		const onSucceeded = (): void => {
			if (done) {
				done();
			}
		};

		const onFailed = (): void => {
			this.terminate({
				cause: Cause.WEBRTC_ERROR,
				status_code: 500,
				reason_phrase: 'Unhold Failed',
			});
		};

		if (options.useUpdate) {
			this.#sendUpdate({
				sdpOffer: true,
				onSucceeded,
				onFailed,
				extraHeaders: options.extraHeaders,
			});
		} else {
			this.#sendReinvite({
				onSucceeded,
				onFailed,
				extraHeaders: options.extraHeaders,
			});
		}

		return true;
	}

	/**
	 * Renegotiate the media, by sending a re-INVITE or an UPDATE. Useful
	 * after changing the tracks of the underlying {@link RTCSession.connection}.
	 *
	 * @param done - Called once the renegotiation has succeeded.
	 *
	 * @returns `false` if the call is not in a state to be renegotiated.
	 */
	renegotiate(options: RenegotiateOptions = {}, done?: VoidFunction): boolean {
		logger.debug('renegotiate()');

		const rtcOfferConstraints = options.rtcOfferConstraints;

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			return false;
		}

		if (!this.isReadyToReOffer()) {
			return false;
		}

		const onSucceeded = (): void => {
			if (done) {
				done();
			}
		};

		const onFailed = (): void => {
			this.terminate({
				cause: Cause.WEBRTC_ERROR,
				status_code: 500,
				reason_phrase: 'Media Renegotiation Failed',
			});
		};

		this.#setLocalMediaStatus();

		if (options.useUpdate) {
			this.#sendUpdate({
				sdpOffer: true,
				onSucceeded,
				onFailed,
				rtcOfferConstraints,
				extraHeaders: options.extraHeaders,
			});
		} else {
			this.#sendReinvite({
				onSucceeded,
				onFailed,
				rtcOfferConstraints,
				extraHeaders: options.extraHeaders,
			});
		}

		return true;
	}

	/**
	 * Ask the peer to transfer the call, by sending a REFER with the given
	 * target as its Refer-To resource.
	 *
	 * @throws
	 * - `TypeError` if the target is not a valid one.
	 *
	 * @returns The subscription to the state of the transfer, which the NOTIFY
	 *   requests the peer sends back are reported through. `false` if the call
	 *   is not established.
	 */
	refer(
		target: string | URI,
		options?: ReferOptions
	): RTCSession_ReferSubscriber | false {
		logger.debug('refer()');

		const originalTarget = target;

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			return false;
		}

		// Check target validity.
		const targetUri = Utils.normalizeTarget(target, this.#ua.hostPortParams);

		if (!targetUri) {
			throw new TypeError(`Invalid target: ${originalTarget}`);
		}

		const referSubscriber = new RTCSession_ReferSubscriber(
			this.#ua.configuration.uri,
			this.#contact ?? null
		);

		this.#serveRequestSenders(referSubscriber);

		referSubscriber.sendRefer(targetUri, options);

		// Store in the map.
		let id = referSubscriber.id;

		this.#referSubscribers[id!] = referSubscriber;

		// Listen for ending events so we can remove it from the map.
		referSubscriber.on('requestFailed', () => {
			delete this.#referSubscribers[id!];
		});
		referSubscriber.on('accepted', () => {
			delete this.#referSubscribers[id!];
		});
		referSubscriber.on('failed', () => {
			delete this.#referSubscribers[id!];
		});
		referSubscriber.on('authenticated', () => {
			// Refer request authentication casues CSEQ and hence ID update.
			delete this.#referSubscribers[id!];

			id = referSubscriber.id;

			this.#referSubscribers[id!] = referSubscriber;
		});

		return referSubscriber;
	}

	/**
	 * Send a request of the given method within the dialog.
	 *
	 * @returns `undefined` if there is no dialog to send it within.
	 */
	sendRequest(
		method: string,
		options?: DialogRequestOptions
	): OutgoingRequest | undefined {
		logger.debug('sendRequest()');

		return this.#getCurrentDialog()?.sendRequest(method, options);
	}

	/**
	 * Build the sender of a request within the dialog, so that its events can
	 * be listened for before anything is sent.
	 *
	 * @returns `undefined` if there is no dialog to send it within.
	 *
	 * @internal
	 */
	createRequestSender(
		method: string,
		options?: DialogRequestOptions
	): DialogRequestSender | undefined {
		logger.debug('createRequestSender()');

		return this.#getCurrentDialog()?.createRequestSender(method, options);
	}

	/**
	 * The confirmed dialog, or any early one while there is none.
	 */
	#getCurrentDialog(): Dialog | undefined {
		if (this.#dialog) {
			return this.#dialog;
		}

		const earlyDialog = Object.values(this.#earlyDialogs)[0];

		if (!earlyDialog) {
			logger.warn('no valid early dialog found');
		}

		return earlyDialog;
	}

	/**
	 * @internal
	 */
	receiveRequest(request: IncomingRequest): void {
		logger.debug('receiveRequest()');

		if (request.method === Method.CANCEL) {
			// RFC3261 15 States that a UAS may have accepted an invitation while a CANCEL
			// was in progress and that the UAC MAY continue with the session established by
			// any 2xx response, or MAY terminate with BYE. JsSIP does continue with the
			// established session. So the CANCEL is processed only if the session is not yet
			// established.

			// Terminate the whole session in case the user didn't accept (or yet send the answer)
			// nor reject the request opening the session.
			if (
				this.#status === Status.WAITING_FOR_ANSWER ||
				this.#status === Status.ANSWERED
			) {
				this.#status = Status.CANCELED;
				this.#incoming.reply(487);
				this.#failed('remote', request, Cause.CANCELED);
			}
		} else {
			// Requests arriving here are in-dialog requests.
			switch (request.method) {
				case Method.ACK: {
					if (this.#status !== Status.WAITING_FOR_ACK) {
						return;
					}

					// Update signaling status.
					this.#status = Status.CONFIRMED;

					clearTimeout(this.#timers.ackTimer);
					clearTimeout(this.#timers.invite2xxTimer);

					if (this.#lateSdp) {
						if (!request.body) {
							this.terminate({
								cause: Cause.MISSING_SDP,
								status_code: 400,
							});

							break;
						}

						const e: SDPEvent = {
							originator: 'remote',
							type: 'answer',
							sdp: request.body,
						};

						this.emit('sdp', e);

						const answer = new RTCSessionDescription({
							type: 'answer',
							sdp: e.sdp,
						});

						this.#connectionPromiseQueue = this.#connectionPromiseQueue
							.then(() => this.#connection!.setRemoteDescription(answer))
							.then(() => {
								if (!this.#isConfirmed) {
									this.#confirmed('remote', request);
								}
							})
							.catch(error => {
								this.terminate({
									cause: Cause.BAD_MEDIA_DESCRIPTION,
									status_code: 488,
								});

								logger.warn(
									'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
									error
								);
								this.emit('peerconnection:setremotedescriptionfailed', error);
							});
					} else if (!this.#isConfirmed) {
						this.#confirmed('remote', request);
					}

					break;
				}

				case Method.BYE: {
					if (
						this.#status === Status.CONFIRMED ||
						this.#status === Status.WAITING_FOR_ACK
					) {
						request.reply(200);
						this.#ended('remote', request, Cause.BYE);
					} else if (
						this.#status === Status.INVITE_RECEIVED ||
						this.#status === Status.WAITING_FOR_ANSWER
					) {
						request.reply(200);
						this.#incoming.reply(487, 'BYE Received');
						this.#ended('remote', request, Cause.BYE);
					} else {
						request.reply(403, 'Wrong Status');
					}

					break;
				}

				case Method.INVITE: {
					if (this.#status === Status.CONFIRMED) {
						this.#receiveReinvite(request);
					} else {
						request.reply(403, 'Wrong Status');
					}

					break;
				}

				case Method.INFO: {
					if (
						this.#status === Status.PROVISIONAL_RESPONSE_RECEIVED ||
						this.#status === Status.WAITING_FOR_ANSWER ||
						this.#status === Status.ANSWERED ||
						this.#status === Status.WAITING_FOR_ACK ||
						this.#status === Status.CONFIRMED
					) {
						const contentType = request.hasHeader('Content-Type')
							? request.getHeader('Content-Type')!.toLowerCase()
							: undefined;

						if (contentType?.match(/^application\/dtmf-relay/i)) {
							this.#createDTMF().init_incoming(request);
						} else if (contentType !== undefined) {
							this.#createInfo().init_incoming(request);
						} else {
							request.reply(415);
						}
					} else {
						request.reply(403, 'Wrong Status');
					}

					break;
				}

				case Method.UPDATE: {
					if (this.#status === Status.CONFIRMED) {
						this.#receiveUpdate(request);
					} else {
						request.reply(403, 'Wrong Status');
					}

					break;
				}

				case Method.REFER: {
					if (this.#status === Status.CONFIRMED) {
						this.#receiveRefer(request);
					} else {
						request.reply(403, 'Wrong Status');
					}

					break;
				}

				case Method.NOTIFY: {
					if (this.#status === Status.CONFIRMED) {
						this.#receiveNotify(request);
					} else {
						request.reply(403, 'Wrong Status');
					}

					break;
				}

				default: {
					request.reply(501);
				}
			}
		}
	}

	/**
	 * @internal
	 */
	onTransportError(): void {
		logger.warn('onTransportError()');

		if (this.#status !== Status.TERMINATED) {
			this.terminate({
				status_code: 500,
				reason_phrase: Cause.CONNECTION_ERROR,
				cause: Cause.CONNECTION_ERROR,
			});
		}
	}

	/**
	 * @internal
	 */
	onRequestTimeout(): void {
		logger.warn('onRequestTimeout()');

		if (this.#status !== Status.TERMINATED) {
			this.terminate({
				status_code: 408,
				reason_phrase: Cause.REQUEST_TIMEOUT,
				cause: Cause.REQUEST_TIMEOUT,
			});
		}
	}

	/**
	 * @internal
	 */
	onDialogError(): void {
		logger.warn('onDialogError()');

		if (this.#status !== Status.TERMINATED) {
			this.terminate({
				status_code: 500,
				reason_phrase: Cause.DIALOG_ERROR,
				cause: Cause.DIALOG_ERROR,
			});
		}
	}

	/**
	 * Check if RTCSession is ready for an outgoing re-INVITE or UPDATE with SDP.
	 */
	isReadyToReOffer(): boolean {
		if (!this.#rtcReady) {
			logger.debug('isReadyToReOffer() | internal WebRTC status not ready');

			return false;
		}

		// No established yet.
		if (!this.#dialog) {
			logger.debug('isReadyToReOffer() | session not established yet');

			return false;
		}

		// Another INVITE transaction is in progress.
		if (
			this.#dialog.uac_pending_reply === true ||
			this.#dialog.uas_pending_reply === true
		) {
			logger.debug(
				'isReadyToReOffer() | there is another INVITE/UPDATE transaction in progress'
			);

			return false;
		}

		return true;
	}

	/**
	 * The dialog the call runs in, `null` until it is established.
	 *
	 * @internal
	 */
	get dialog(): Dialog | null {
		return this.#dialog ?? null;
	}

	/**
	 * The INVITE that set the call up, whichever way it went.
	 *
	 * @internal
	 */
	get request(): IncomingRequest | OutgoingRequest | null {
		return this.#request ?? null;
	}

	/**
	 * Tag of the From header field of that INVITE.
	 *
	 * @internal
	 */
	get from_tag(): string | null {
		return this.#fromTag ?? null;
	}

	/**
	 * Tag of its To header field.
	 *
	 * @internal
	 */
	get to_tag(): string | null {
		return this.#toTag ?? null;
	}

	/**
	 * The initial request seen as the incoming INVITE it is. Only the paths
	 * that run on a call this UA received reach it.
	 */
	get #incoming(): IncomingRequest {
		return this.#request as IncomingRequest;
	}

	/**
	 * The initial request seen as the INVITE this UA sent. Only the paths
	 * that run on an outgoing call reach it.
	 */
	get #outgoing(): InitialOutgoingInviteRequest {
		return this.#request as InitialOutgoingInviteRequest;
	}

	#close(): void {
		logger.debug('close()');

		// Close local MediaStream if it was not given by the user.
		if (this.#localMediaStream && this.#localMediaStreamLocallyGenerated) {
			logger.debug('close() | closing local MediaStream');

			Utils.closeMediaStream(this.#localMediaStream);
		}

		if (this.#status === Status.TERMINATED) {
			return;
		}

		this.#status = Status.TERMINATED;

		// Terminate RTC.
		if (this.#connection) {
			try {
				this.#connection.close();
			} catch (error) {
				logger.warn('close() | error closing the RTCPeerConnection: %o', error);
			}
		}

		// Terminate signaling.

		// Clear SIP timers.
		for (const timer of Object.values(this.#timers)) {
			clearTimeout(timer);
		}

		// Clear Session Timers.
		clearTimeout(this.#sessionTimers.timer);

		// Terminate confirmed dialog, unless the BYE is being held back:
		// `terminate()` sends it once the ACK arrives, and gives the dialog up
		// then.
		if (this.#dialog && !this.#byeDeferred) {
			this.#dialog.terminate();
			this.#dialog = undefined;
		}

		// Terminate early dialogs.
		for (const dialog in this.#earlyDialogs) {
			if (Object.prototype.hasOwnProperty.call(this.#earlyDialogs, dialog)) {
				this.#earlyDialogs[dialog]!.terminate();
				delete this.#earlyDialogs[dialog];
			}
		}

		// Terminate REFER subscribers.
		for (const subscriber in this.#referSubscribers) {
			if (
				Object.prototype.hasOwnProperty.call(this.#referSubscribers, subscriber)
			) {
				delete this.#referSubscribers[subscriber];
			}
		}

		this.emit('@closed');
	}

	/**
	 * Private API.
	 */

	/**
	 * RFC3261 13.3.1.4
	 * Response retransmissions cannot be accomplished by transaction layer
	 *  since it is destroyed when receiving the first 2xx answer
	 */
	#setInvite2xxTimer(request: IncomingRequest, body?: string): void {
		let timeout = Timers.T1;

		function invite2xxRetransmission(this: RTCSession): void {
			if (this.#status !== Status.WAITING_FOR_ACK) {
				return;
			}

			request.reply(200, null, [`Contact: ${this.#contact}`], body);

			if (timeout < Timers.T2) {
				timeout = timeout * 2;

				if (timeout > Timers.T2) {
					timeout = Timers.T2;
				}
			}

			this.#timers.invite2xxTimer = setTimeout(
				invite2xxRetransmission.bind(this),
				timeout
			);
		}

		this.#timers.invite2xxTimer = setTimeout(
			invite2xxRetransmission.bind(this),
			timeout
		);
	}

	/**
	 * RFC3261 14.2
	 * If a UAS generates a 2xx response and never receives an ACK,
	 *  it SHOULD generate a BYE to terminate the dialog.
	 */
	#setACKTimer(): void {
		this.#timers.ackTimer = setTimeout(() => {
			if (this.#status === Status.WAITING_FOR_ACK) {
				logger.debug('no ACK received, terminating the session');

				clearTimeout(this.#timers.invite2xxTimer);
				this.sendRequest(Method.BYE);
				this.#ended('remote', null, Cause.NO_ACK);
			}
		}, Timers.TIMER_H);
	}

	#createRTCConnection(
		pcConfig: RTCConfiguration,
		rtcConstraints: object | null
	): void {
		// The second argument is the legacy constraints form, which the
		// current typings no longer carry.
		this.#connection = new (
			RTCPeerConnection as unknown as new (
				config?: RTCConfiguration,
				constraints?: object | null
			) => RTCPeerConnectionDeprecated
		)(pcConfig, rtcConstraints);

		this.#connection.addEventListener('iceconnectionstatechange', () => {
			const state = this.#connection!.iceConnectionState;

			// TODO: Do more with different states.
			if (state === 'failed') {
				this.terminate({
					cause: Cause.RTP_TIMEOUT,
					status_code: 408,
					reason_phrase: Cause.RTP_TIMEOUT,
				});
			}
		});

		this.emit('peerconnection', {
			peerconnection: this.#connection,
		});
	}

	#createLocalDescription(
		type: 'offer' | 'answer',
		constraints: RTCOfferOptions | undefined
	): Promise<string> {
		logger.debug('createLocalDescription()');

		if (type !== 'offer' && type !== 'answer') {
			throw new Error(`createLocalDescription() | invalid type "${type}"`);
		}

		const connection = this.#connection!;

		this.#rtcReady = false;

		return (
			Promise.resolve()
				// Create Offer or Answer.
				.then(() => {
					if (type === 'offer') {
						return connection
							.createOffer(constraints ?? undefined)
							.catch(error => {
								logger.warn(
									'emit "peerconnection:createofferfailed" [error:%o]',
									error
								);

								this.emit('peerconnection:createofferfailed', error);

								return Promise.reject(error as Error);
							});
					} else {
						return connection
							.createAnswer(constraints ?? undefined)
							.catch(error => {
								logger.warn(
									'emit "peerconnection:createanswerfailed" [error:%o]',
									error
								);

								this.emit('peerconnection:createanswerfailed', error);

								return Promise.reject(error as Error);
							});
					}
				})
				// Set local description.
				.then(desc => {
					return connection.setLocalDescription(desc).catch(error => {
						this.#rtcReady = true;

						logger.warn(
							'emit "peerconnection:setlocaldescriptionfailed" [error:%o]',
							error
						);

						this.emit('peerconnection:setlocaldescriptionfailed', error);

						return Promise.reject(error as Error);
					});
				})
				.then(() => {
					// Resolve right away if 'pc.iceGatheringState' is 'complete'.
					/**
					 * Resolve right away if:
					 * - 'connection.iceGatheringState' is 'complete' and no 'iceRestart' constraint is set.
					 * - 'connection.iceGatheringState' is 'gathering' and 'iceReady' is true.
					 */
					const iceRestart = constraints?.iceRestart;

					if (
						(connection.iceGatheringState === 'complete' && !iceRestart) ||
						(connection.iceGatheringState === 'gathering' && this.#iceReady)
					) {
						this.#rtcReady = true;

						const e: SDPEvent = {
							originator: 'local',
							type: type,
							sdp: connection.localDescription!.sdp,
						};

						this.emit('sdp', e);

						return Promise.resolve(e.sdp);
					}

					// Add 'pc.onicencandidate' event handler to resolve on last candidate.
					return new Promise(resolve => {
						let finished = false;
						let iceCandidateListener: (event: Event) => void;
						let iceGatheringStateListener: () => void;

						this.#iceReady = false;

						const ready = (): void => {
							if (finished) {
								return;
							}

							connection.removeEventListener(
								'icecandidate',
								iceCandidateListener
							);
							connection.removeEventListener(
								'icegatheringstatechange',
								iceGatheringStateListener
							);

							finished = true;
							this.#rtcReady = true;

							// connection.iceGatheringState will still indicate 'gathering' and thus be blocking.
							this.#iceReady = true;

							const e: SDPEvent = {
								originator: 'local',
								type: type,
								sdp: connection.localDescription!.sdp,
							};

							this.emit('sdp', e);

							resolve(e.sdp);
						};

						connection.addEventListener(
							'icecandidate',
							(iceCandidateListener = event => {
								const candidate = (event as RTCPeerConnectionIceEvent)
									.candidate;

								if (candidate) {
									this.emit('icecandidate', {
										candidate,
										ready,
									});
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
				})
		);
	}

	#createDialog(
		message: IncomingMessage,
		type: DialogType,
		early?: boolean
	): boolean {
		const localTag = type === 'UAS' ? message.to_tag : message.from_tag;
		const remoteTag = type === 'UAS' ? message.from_tag : message.to_tag;
		// `String()` because the three come off a message and may be missing, in
		// which case the key names no stored dialog, as it always has.
		const id = new DialogId(
			String(message.call_id),
			String(localTag),
			String(remoteTag)
		).toString();

		let earlyDialog = this.#earlyDialogs[id];

		// Early Dialog.
		if (early) {
			if (earlyDialog) {
				return true;
			} else {
				try {
					earlyDialog = this.#ua.createDialog(
						message,
						type,
						DialogStatus.EARLY
					);
				} catch {
					this.#failed(
						'remote',
						message as IncomingRequest | IncomingResponse,
						Cause.INTERNAL_ERROR
					);

					return false;
				}

				// Dialog has been successfully created.
				earlyDialog.on('@request', request => {
					this.receiveRequest(request);
				});

				earlyDialog.on('@replaces', request => {
					this.#receiveReplaces(request);
				});

				this.#earlyDialogs[id] = earlyDialog;

				return true;
			}
		}

		// Confirmed Dialog.
		else {
			this.#fromTag = message.from_tag ?? undefined;
			this.#toTag = message.to_tag ?? undefined;

			// In case the dialog is in _early_ state, update it.
			if (earlyDialog) {
				earlyDialog.update(message, type);
				this.#dialog = earlyDialog;
				delete this.#earlyDialogs[id];

				return true;
			}

			// Otherwise, create a _confirmed_ dialog.
			let dialog;

			try {
				dialog = this.#ua.createDialog(message, type);
			} catch {
				this.#failed(
					'remote',
					message as IncomingRequest | IncomingResponse,
					Cause.INTERNAL_ERROR
				);

				return false;
			}

			dialog.on('@request', request => {
				this.receiveRequest(request);
			});

			dialog.on('@replaces', request => {
				this.#receiveReplaces(request);
			});

			this.#dialog = dialog;

			return true;
		}
	}

	/**
	 * In dialog INVITE Reception
	 */

	#receiveReinvite(request: IncomingRequest): void {
		logger.debug('receiveReinvite()');

		const contentType = request.hasHeader('Content-Type')
			? request.getHeader('Content-Type')!.toLowerCase()
			: undefined;
		const data: ReInviteEvent = {
			request,
			callback: undefined,
			reject: reject.bind(this),
		};

		let rejected = false;

		function reject(
			this: RTCSession,
			options: RejectOptions = {}
		): false | void {
			rejected = true;

			const statusCode = options.status_code || 403;
			const reasonPhrase = options.reason_phrase || '';
			const extraHeaders = Utils.cloneArray(options.extraHeaders);

			if (this.#status !== Status.CONFIRMED) {
				return false;
			}

			if (statusCode < 300 || statusCode >= 700) {
				throw new TypeError(`Invalid status_code: ${statusCode}`);
			}

			request.reply(statusCode, reasonPhrase, extraHeaders);
		}

		// Emit 'reinvite'.
		this.emit('reinvite', data);

		if (rejected) {
			return;
		}

		this.#lateSdp = false;

		// Request without SDP.
		if (!request.body) {
			this.#lateSdp = true;

			if (this.#remoteHold) {
				this.#remoteHold = false;
				this.#onunhold('remote');
			}

			this.#connectionPromiseQueue = this.#connectionPromiseQueue
				.then(() =>
					this.#createLocalDescription('offer', this.#rtcOfferConstraints)
				)
				.then(sdp => {
					sendAnswer.call(this, sdp);
				})
				.catch(() => {
					request.reply(500);
				});

			return;
		}

		// Request with SDP.
		if (contentType !== 'application/sdp') {
			logger.debug('invalid Content-Type');
			request.reply(415);

			return;
		}

		this.#processInDialogSdpOffer(request)
			// Send answer.
			.then(desc => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				sendAnswer.call(this, desc as string);
			})
			.catch(error => {
				logger.warn(error);
			});

		function sendAnswer(this: RTCSession, desc: string): void {
			const extraHeaders = [`Contact: ${this.#contact}`];

			this.#handleSessionTimersInIncomingRequest(request, extraHeaders);

			if (this.#lateSdp) {
				desc = this.#mangleOffer(desc);
			}

			request.reply(200, null, extraHeaders, desc, () => {
				this.#status = Status.WAITING_FOR_ACK;
				this.#setInvite2xxTimer(request, desc);
				this.#setACKTimer();
			});

			// If callback is given execute it.
			if (typeof data.callback === 'function') {
				data.callback();
			}
		}
	}

	#receiveUpdate(request: IncomingRequest): void {
		logger.debug('receiveUpdate()');

		const contentType = request.hasHeader('Content-Type')
			? request.getHeader('Content-Type')!.toLowerCase()
			: undefined;
		const data: ReInviteEvent = {
			request,
			callback: undefined,
			reject: reject.bind(this),
		};

		let rejected = false;

		function reject(
			this: RTCSession,
			options: RejectOptions = {}
		): false | void {
			rejected = true;

			const statusCode = options.status_code || 403;
			const reasonPhrase = options.reason_phrase || '';
			const extraHeaders = Utils.cloneArray(options.extraHeaders);

			if (this.#status !== Status.CONFIRMED) {
				return false;
			}

			if (statusCode < 300 || statusCode >= 700) {
				throw new TypeError(`Invalid status_code: ${statusCode}`);
			}

			request.reply(statusCode, reasonPhrase, extraHeaders);
		}

		// Emit 'update'.
		this.emit('update', data);

		if (rejected) {
			return;
		}

		if (!request.body) {
			sendAnswer.call(this, null as unknown as string);

			return;
		}

		if (contentType !== 'application/sdp') {
			logger.debug('invalid Content-Type');

			request.reply(415);

			return;
		}

		this.#processInDialogSdpOffer(request)
			// Send answer.
			.then(desc => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				sendAnswer.call(this, desc as string);
			})
			.catch(error => {
				logger.warn(error);
			});

		function sendAnswer(this: RTCSession, desc: string): void {
			const extraHeaders = [`Contact: ${this.#contact}`];

			this.#handleSessionTimersInIncomingRequest(request, extraHeaders);

			request.reply(200, null, extraHeaders, desc);

			// If callback is given execute it.
			if (typeof data.callback === 'function') {
				data.callback();
			}
		}
	}

	#processInDialogSdpOffer(request: IncomingRequest): Promise<unknown> {
		logger.debug('_processInDialogSdpOffer()');

		const sdp = request.parseSDP();

		let hold = false;

		for (const m of sdp.media) {
			if (!holdMediaTypes.includes(m.type)) {
				continue;
			}

			const direction = m.direction || sdp.direction || 'sendrecv';

			if (direction === 'sendonly' || direction === 'inactive') {
				hold = true;
			}
			// If at least one of the streams is active don't emit 'hold'.
			else {
				hold = false;

				break;
			}
		}

		const e: SDPEvent = {
			originator: 'remote',
			type: 'offer',
			sdp: request.body,
		};

		this.emit('sdp', e);

		const offer = new RTCSessionDescription({ type: 'offer', sdp: e.sdp });

		this.#connectionPromiseQueue = this.#connectionPromiseQueue
			// Set remote description.
			.then(() => {
				if (this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				return this.#connection!.setRemoteDescription(offer).catch(error => {
					request.reply(488);
					logger.warn(
						'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
						error
					);

					this.emit('peerconnection:setremotedescriptionfailed', error);

					throw error;
				});
			})
			.then(() => {
				if (this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				if (this.#remoteHold === true && hold === false) {
					this.#remoteHold = false;
					this.#onunhold('remote');
				} else if (this.#remoteHold === false && hold === true) {
					this.#remoteHold = true;
					this.#onhold('remote');
				}
			})
			// Create local description.
			.then(() => {
				if (this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				return this.#createLocalDescription(
					'answer',
					this.#rtcAnswerConstraints
				).catch(error => {
					request.reply(500);
					logger.warn(
						'emit "peerconnection:createtelocaldescriptionfailed" [error:%o]',
						error
					);

					throw error;
				});
			})
			.catch(error => {
				logger.warn('_processInDialogSdpOffer() failed [error: %o]', error);
			});

		return this.#connectionPromiseQueue;
	}

	#receiveRefer(request: IncomingRequest): void {
		logger.debug('receiveRefer()');

		if (!request.refer_to) {
			logger.debug('no Refer-To header field present in REFER');
			request.reply(400);

			return;
		}

		if (request.refer_to.uri.scheme !== JsSIP_C.SIP) {
			logger.debug('Refer-To header field points to a non-SIP URI scheme');
			request.reply(416);

			return;
		}

		let replaces: string | undefined;

		if (request.refer_to.uri.hasHeader('replaces')) {
			replaces = Utils.validateReplaces(request.refer_to.uri);

			if (replaces === undefined) {
				logger.debug('Refer-To header field carries an unusable Replaces');
				request.reply(400, 'Invalid Replaces in Refer-To');

				return;
			}
		}

		// Reply before the transaction timer expires.
		request.reply(202);

		const notifier = new RTCSession_ReferNotifier(request.cseq!);

		this.#serveRequestSenders(notifier);

		// The subscription starts with a 100, which the notifier only sends
		// once it has somewhere to send it.
		notifier.notify(100);

		// Emit 'refer'.
		this.emit('refer', {
			request,
			accept: (initCallback, options) => {
				accept.call(this, initCallback, options);
			},
			reject: () => {
				reject.call(this);
			},
		});

		function accept(
			this: RTCSession,
			initCallback?: InitCallback,
			options: AnswerOptions = {}
		): false | void {
			initCallback =
				typeof initCallback === 'function' ? initCallback : undefined;

			if (
				this.#status !== Status.WAITING_FOR_ACK &&
				this.#status !== Status.CONFIRMED
			) {
				return false;
			}

			const session = new RTCSession(this.#ua);

			this.emit('@newsession', session);

			// This is an outgoing call, originator of 'progress' is always 'remote'.
			session.on('progress', event => {
				if (event.originator === 'remote') {
					notifier.notify(
						event.response.status_code,
						event.response.reason_phrase
					);
				}
			});

			// This is an outgoing call, originator of 'accepted' is always 'remote'.
			session.on('accepted', event => {
				if (event.originator === 'remote') {
					notifier.notify(
						event.response.status_code,
						event.response.reason_phrase
					);
				}
			});

			session.on('@failed', ({ message, cause }) => {
				if (message) {
					notifier.notify(
						(message as IncomingResponse).status_code,
						(message as IncomingResponse).reason_phrase
					);
				} else {
					notifier.notify(487, cause);
				}
			});

			// Consider the Replaces header present in the Refer-To URI.
			if (replaces !== undefined) {
				options.extraHeaders = Utils.cloneArray(options.extraHeaders);
				options.extraHeaders.push(`Replaces: ${replaces}`);
			}

			const targetUri = request.refer_to!.uri.clone();

			targetUri.clearHeaders();
			session.connect(targetUri, options, initCallback);
		}

		function reject(this: RTCSession): void {
			notifier.notify(603);
		}
	}

	#receiveNotify(request: IncomingRequest): void {
		logger.debug('receiveNotify()');

		if (!request.event) {
			request.reply(400, 'Missing Event Header');

			return;
		}

		switch (request.event.event) {
			case 'refer': {
				let id;
				let referSubscriber;

				if (request.event.params?.get('id')) {
					id = Number(request.event.params.get('id'));
					referSubscriber = this.#referSubscribers[id];
				} else if (Object.keys(this.#referSubscribers).length === 1) {
					referSubscriber =
						this.#referSubscribers[
							Number(Object.keys(this.#referSubscribers)[0])
						];
				} else {
					request.reply(400, 'Missing event id parameter');

					return;
				}

				if (!referSubscriber) {
					request.reply(481, 'Subscription does not exist');

					return;
				}

				referSubscriber.receiveNotify(request);
				request.reply(200);

				break;
			}

			default: {
				request.reply(489);
			}
		}
	}

	/**
	 * Answer an out of dialog INVITE that names a dialog of this call in its
	 * Replaces header field.
	 *
	 * @remarks
	 * - Kept out of `receiveRequest()`, which is for requests that arrive
	 *   within the dialog.
	 */
	#receiveReplaces(request: IncomingRequest): void {
		logger.debug('receiveReplaces()');

		// RFC 3891 section 3: a dialog that has already terminated is declined,
		// so that the replacement fails along with the call it names.
		if (this.isEnded()) {
			request.reply(603);

			return;
		}

		if (this.#status !== Status.CONFIRMED) {
			request.reply(403, 'Wrong Status');

			return;
		}

		function accept(
			this: RTCSession,
			initCallback?: InitCallback
		): false | void {
			if (
				this.#status !== Status.WAITING_FOR_ACK &&
				this.#status !== Status.CONFIRMED
			) {
				return false;
			}

			const session = new RTCSession(this.#ua);

			this.emit('@newsession', session);

			// Terminate the current session when the new one is confirmed.
			session.on('confirmed', () => {
				this.terminate();
			});

			session.init_incoming(request, initCallback);
		}

		function reject(this: RTCSession): void {
			logger.debug('Replaced INVITE rejected by the user');
			request.reply(486);
		}

		// Emit 'replace'.
		this.emit('replaces', {
			request,
			accept: initCallback => {
				accept.call(this, initCallback);
			},
			reject: () => {
				reject.call(this);
			},
		});
	}

	#sendInitialRequest(
		mediaConstraints: MediaStreamConstraints,
		rtcOfferConstraints: RTCOfferOptions | undefined,
		mediaStream: MediaStream | null
	): void {
		const requestSender = new RequestSender(this.#ua, this.#outgoing);

		requestSender.on('@requesttimeout', () => {
			this.onRequestTimeout();
		});

		requestSender.on('@transporterror', () => {
			this.onTransportError();
		});

		// Update the request on authentication.
		requestSender.on('@authenticated', request => {
			this.#request = request;
		});

		requestSender.on('@receiveresponse', response => {
			this.#receiveInviteResponse(response);
		});

		// This Promise is resolved within the next iteration, so the app has now
		// a chance to set events such as 'peerconnection' and 'connecting'.
		Promise.resolve()
			// Get a stream if required.
			.then(() => {
				// A stream is given, let the app set events such as 'peerconnection' and 'connecting'.
				if (mediaStream) {
					return mediaStream;
				}
				// Request for user media access.
				else if (mediaConstraints.audio || mediaConstraints.video) {
					this.#localMediaStreamLocallyGenerated = true;

					return navigator.mediaDevices
						.getUserMedia(mediaConstraints)
						.catch(error => {
							if (this.#status === Status.TERMINATED) {
								throw new Error('terminated');
							}

							this.#failed('local', null, Cause.USER_DENIED_MEDIA_ACCESS);

							logger.warn('emit "getusermediafailed" [error:%o]', error);

							this.emit('getusermediafailed', error);

							throw error;
						});
				}

				// No media was asked for and none was given.
				return undefined;
			})
			.then(stream => {
				if (this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				this.#localMediaStream = stream ?? undefined;

				if (stream) {
					stream.getTracks().forEach(track => {
						this.#connection!.addTrack(track, stream);
					});
				}

				// TODO: should this be triggered here?
				this.#connecting(this.#request!);

				return this.#createLocalDescription('offer', rtcOfferConstraints).catch(
					error => {
						this.#failed('local', null, Cause.WEBRTC_ERROR);

						throw error;
					}
				);
			})
			.then(desc => {
				if (this.#isCanceled || this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				this.#request!.body = desc;
				this.#status = Status.INVITE_SENT;

				// Emit 'sending' so the app can mangle the body before the request is sent.
				this.emit('sending', {
					request: this.#outgoing,
				});

				requestSender.send();
			})
			.catch(error => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				logger.warn(error);
			});
	}

	#getDTMFRTPSender(): RTCDTMFSender | undefined {
		const sender = this.#connection!.getSenders().find(rtpSender => {
			return rtpSender.track?.kind === 'audio';
		});

		if (!sender?.dtmf) {
			logger.warn('sendDTMF() | no local audio track to send DTMF with');

			return;
		}

		return sender.dtmf;
	}

	#receiveInviteResponse(response: IncomingResponse): void {
		logger.debug('receiveInviteResponse()');

		// Handle 2XX retransmissions and responses from forked requests.
		if (
			this.#dialog &&
			response.status_code >= 200 &&
			response.status_code <= 299
		) {
			// If it is a retransmission from the endpoint that established
			// the dialog, send an ACK
			if (
				this.#dialog.id.call_id === response.call_id &&
				this.#dialog.id.local_tag === response.from_tag &&
				this.#dialog.id.remote_tag === response.to_tag
			) {
				this.sendRequest(Method.ACK);

				return;
			}

			// If not, send an ACK  and terminate.
			else {
				// The dialog of the fork, which the ACK and the BYE below travel
				// within.
				try {
					const forked = this.#ua.createDialog(response, 'UAC');

					forked.on('@request', request => {
						this.receiveRequest(request);
					});

					forked.on('@replaces', request => {
						this.#receiveReplaces(request);
					});
				} catch {
					return;
				}

				this.sendRequest(Method.ACK);
				this.sendRequest(Method.BYE);

				return;
			}
		}

		// Proceed to cancellation if the user requested.
		if (this.#isCanceled) {
			if (response.status_code >= 100 && response.status_code < 200) {
				this.#outgoing.cancel(this.#cancelReason);
			} else if (response.status_code >= 200 && response.status_code < 299) {
				this.#acceptAndTerminate(response);
			}

			return;
		}

		if (
			this.#status !== Status.INVITE_SENT &&
			this.#status !== Status.PROVISIONAL_RESPONSE_RECEIVED
		) {
			return;
		}

		switch (true) {
			case /^100$/.test(String(response.status_code)): {
				this.#status = Status.PROVISIONAL_RESPONSE_RECEIVED;

				break;
			}

			case /^1[0-9]{2}$/.test(String(response.status_code)): {
				// Do nothing with 1xx responses without To tag.
				if (!response.to_tag) {
					logger.debug('1xx response received without to tag');

					break;
				}

				// Create Early Dialog if 1XX comes with contact.
				if (response.hasHeader('contact')) {
					// An error on dialog creation will fire 'failed' event.
					if (!this.#createDialog(response, 'UAC', true)) {
						break;
					}
				}

				this.#status = Status.PROVISIONAL_RESPONSE_RECEIVED;

				if (!response.body) {
					this.#progress('remote', response);

					break;
				}

				const e: SDPEvent = {
					originator: 'remote',
					type: 'answer',
					sdp: response.body,
				};

				this.emit('sdp', e);

				const answer = new RTCSessionDescription({
					type: 'answer',
					sdp: e.sdp,
				});

				this.#connectionPromiseQueue = this.#connectionPromiseQueue
					.then(() => this.#connection!.setRemoteDescription(answer))
					.then(() => this.#progress('remote', response))
					.catch(error => {
						logger.warn(
							'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
							error
						);

						this.emit('peerconnection:setremotedescriptionfailed', error);
					});

				break;
			}

			case /^2[0-9]{2}$/.test(String(response.status_code)): {
				this.#status = Status.CONFIRMED;

				if (!response.body) {
					this.#acceptAndTerminate(response, 400, Cause.MISSING_SDP);
					this.#failed('remote', response, Cause.BAD_MEDIA_DESCRIPTION);

					break;
				}

				// An error on dialog creation will fire 'failed' event.
				if (!this.#createDialog(response, 'UAC')) {
					break;
				}

				const e: SDPEvent = {
					originator: 'remote',
					type: 'answer',
					sdp: response.body,
				};

				this.emit('sdp', e);

				const answer = new RTCSessionDescription({
					type: 'answer',
					sdp: e.sdp,
				});

				this.#connectionPromiseQueue = this.#connectionPromiseQueue
					.then(() => {
						// Be ready for 200 with SDP after a 180/183 with SDP.
						// We created a SDP 'answer' for it, so check the current signaling state.
						if (this.#connection!.signalingState === 'stable') {
							return this.#connection!.createOffer(
								this.#rtcOfferConstraints ?? undefined
							)
								.then(offer => this.#connection!.setLocalDescription(offer))
								.catch(error => {
									this.#acceptAndTerminate(response, 500, error.toString());
									this.#failed('local', response, Cause.WEBRTC_ERROR);
								});
						}

						return undefined;
					})
					.then(() => {
						this.#connection!.setRemoteDescription(answer)
							.then(() => {
								// Handle Session Timers.
								this.#handleSessionTimersInIncomingResponse(response);

								this.#accepted('remote', response);
								this.sendRequest(Method.ACK);
								this.#confirmed('local');
							})
							.catch(error => {
								this.#acceptAndTerminate(response, 488, 'Not Acceptable Here');
								this.#failed('remote', response, Cause.BAD_MEDIA_DESCRIPTION);

								logger.warn(
									'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
									error
								);

								this.emit('peerconnection:setremotedescriptionfailed', error);
							});
					});

				break;
			}

			default: {
				const cause = Utils.sipErrorCause(response.status_code);

				this.#failed('remote', response, cause);
			}
		}
	}

	#sendReinvite(options: ReofferOptions = {}): void {
		logger.debug('sendReinvite()');

		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const rtcOfferConstraints =
			options.rtcOfferConstraints ?? this.#rtcOfferConstraints;

		let succeeded = false;

		extraHeaders.push(`Contact: ${this.#contact}`);
		extraHeaders.push('Content-Type: application/sdp');

		// Session Timers.
		if (this.#sessionTimers.running) {
			extraHeaders.push(
				`Session-Expires: ${this.#sessionTimers.currentExpires};refresher=${this.#sessionTimers.refresher ? 'uac' : 'uas'}`
			);
		}

		this.#connectionPromiseQueue = this.#connectionPromiseQueue
			.then(() => this.#createLocalDescription('offer', rtcOfferConstraints))
			.then(sdp => {
				sdp = this.#mangleOffer(sdp);

				const e: SDPEvent = { originator: 'local', type: 'offer', sdp };

				this.emit('sdp', e);

				const requestSender = this.createRequestSender(Method.INVITE, {
					extraHeaders,
					body: sdp,
				});

				if (!requestSender) {
					return;
				}

				requestSender.on('@successresponse', response => {
					onSucceeded.call(this, response);
					succeeded = true;
				});

				requestSender.on('@errorresponse', response => {
					onFailed.call(this, response);
				});

				// The three below do nothing, because the session ends.
				requestSender.on('@transporterror', () => {
					this.onTransportError();
				});

				requestSender.on('@requesttimeout', () => {
					this.onRequestTimeout();
				});

				requestSender.on('@dialogerror', () => {
					this.onDialogError();
				});

				requestSender.send();
			})
			.catch(() => {
				onFailed.call(this);
			});

		function onSucceeded(this: RTCSession, response: IncomingResponse): void {
			if (this.#status === Status.TERMINATED) {
				return;
			}

			this.sendRequest(Method.ACK);

			// If it is a 2XX retransmission exit now.
			if (succeeded) {
				return;
			}

			// Handle Session Timers.
			this.#handleSessionTimersInIncomingResponse(response);

			// Must have SDP answer.
			if (!response.body) {
				onFailed.call(this);

				return;
			} else if (
				!response.hasHeader('Content-Type') ||
				response.getHeader('Content-Type')!.toLowerCase() !== 'application/sdp'
			) {
				onFailed.call(this);

				return;
			}

			const e: SDPEvent = {
				originator: 'remote',
				type: 'answer',
				sdp: response.body,
			};

			this.emit('sdp', e);

			const answer = new RTCSessionDescription({ type: 'answer', sdp: e.sdp });

			this.#connectionPromiseQueue = this.#connectionPromiseQueue
				.then(() => this.#connection!.setRemoteDescription(answer))
				.then(() => {
					options.onSucceeded?.(response);
				})
				.catch(error => {
					onFailed.call(this);

					logger.warn(
						'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
						error
					);

					this.emit('peerconnection:setremotedescriptionfailed', error);
				});
		}

		function onFailed(this: RTCSession, response?: IncomingResponse): void {
			options.onFailed?.(response);
		}
	}

	#sendUpdate(options: ReofferOptions = {}): void {
		logger.debug('sendUpdate()');

		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const rtcOfferConstraints =
			options.rtcOfferConstraints ?? this.#rtcOfferConstraints;
		const sdpOffer = options.sdpOffer || false;

		let succeeded = false;

		extraHeaders.push(`Contact: ${this.#contact}`);

		// Session Timers.
		if (this.#sessionTimers.running) {
			extraHeaders.push(
				`Session-Expires: ${this.#sessionTimers.currentExpires};refresher=${this.#sessionTimers.refresher ? 'uac' : 'uas'}`
			);
		}

		if (sdpOffer) {
			extraHeaders.push('Content-Type: application/sdp');

			this.#connectionPromiseQueue = this.#connectionPromiseQueue
				.then(() => this.#createLocalDescription('offer', rtcOfferConstraints))
				.then(sdp => {
					sdp = this.#mangleOffer(sdp);

					const e: SDPEvent = { originator: 'local', type: 'offer', sdp };

					this.emit('sdp', e);

					const requestSender = this.createRequestSender(Method.UPDATE, {
						extraHeaders,
						body: sdp,
					});

					if (!requestSender) {
						return;
					}

					requestSender.on('@successresponse', response => {
						onSucceeded.call(this, response);
						succeeded = true;
					});

					requestSender.on('@errorresponse', response => {
						onFailed.call(this, response);
					});

					// The three below do nothing, because the session ends.
					requestSender.on('@transporterror', () => {
						this.onTransportError();
					});

					requestSender.on('@requesttimeout', () => {
						this.onRequestTimeout();
					});

					requestSender.on('@dialogerror', () => {
						this.onDialogError();
					});

					requestSender.send();
				})
				.catch(() => {
					onFailed.call(this);
				});
		}

		// No SDP.
		else {
			const requestSender = this.createRequestSender(Method.UPDATE, {
				extraHeaders,
			});

			if (!requestSender) {
				return;
			}

			requestSender.on('@successresponse', response => {
				onSucceeded.call(this, response);
			});

			requestSender.on('@errorresponse', response => {
				onFailed.call(this, response);
			});

			// The three below do nothing, because the session ends.
			requestSender.on('@transporterror', () => {
				this.onTransportError();
			});

			requestSender.on('@requesttimeout', () => {
				this.onRequestTimeout();
			});

			requestSender.on('@dialogerror', () => {
				this.onDialogError();
			});

			requestSender.send();
		}

		function onSucceeded(this: RTCSession, response: IncomingResponse): void {
			if (this.#status === Status.TERMINATED) {
				return;
			}

			// If it is a 2XX retransmission exit now.
			if (succeeded) {
				return;
			}

			// Handle Session Timers.
			this.#handleSessionTimersInIncomingResponse(response);

			// Must have SDP answer.
			if (sdpOffer) {
				if (!response.body) {
					onFailed.call(this);

					return;
				} else if (
					!response.hasHeader('Content-Type') ||
					response.getHeader('Content-Type')!.toLowerCase() !==
						'application/sdp'
				) {
					onFailed.call(this);

					return;
				}

				const e: SDPEvent = {
					originator: 'remote',
					type: 'answer',
					sdp: response.body,
				};

				this.emit('sdp', e);

				const answer = new RTCSessionDescription({
					type: 'answer',
					sdp: e.sdp,
				});

				this.#connectionPromiseQueue = this.#connectionPromiseQueue
					.then(() => this.#connection!.setRemoteDescription(answer))
					.then(() => {
						options.onSucceeded?.(response);
					})
					.catch(error => {
						onFailed.call(this);

						logger.warn(
							'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
							error
						);

						this.emit('peerconnection:setremotedescriptionfailed', error);
					});
			}
			// No SDP answer.
			else {
				options.onSucceeded?.(response);
			}
		}

		function onFailed(this: RTCSession, response?: IncomingResponse): void {
			options.onFailed?.(response);
		}
	}

	#acceptAndTerminate(
		response: IncomingResponse,
		status_code?: number,
		reason_phrase?: string
	): void {
		logger.debug('acceptAndTerminate()');

		const extraHeaders = [];

		if (status_code) {
			reason_phrase = reason_phrase || JsSIP_C.REASON_PHRASE[status_code] || '';
			extraHeaders.push(
				`Reason: SIP ;cause=${status_code}; text="${reason_phrase}"`
			);
		}

		// An error on dialog creation will fire 'failed' event.
		if (this.#dialog || this.#createDialog(response, 'UAC')) {
			this.sendRequest(Method.ACK);
			this.sendRequest(Method.BYE, {
				extraHeaders,
			});
		}

		// Update session status.
		this.#status = Status.TERMINATED;
	}

	/**
	 * Correctly set the SDP direction attributes if the call is on local hold
	 */
	#mangleOffer(sdp: string): string {
		if (!this.#localHold && !this.#remoteHold) {
			return sdp;
		}

		const parsed = sdp_transform.parse(sdp);

		// Local hold.
		if (this.#localHold && !this.#remoteHold) {
			logger.debug('mangleOffer() | me on hold, mangling offer');

			for (const m of parsed.media) {
				if (!holdMediaTypes.includes(m.type)) {
					continue;
				}

				if (!m.direction) {
					m.direction = 'sendonly';
				} else if (m.direction === 'sendrecv') {
					m.direction = 'sendonly';
				} else if (m.direction === 'recvonly') {
					m.direction = 'inactive';
				}
			}
		}
		// Local and remote hold.
		else if (this.#localHold && this.#remoteHold) {
			logger.debug('mangleOffer() | both on hold, mangling offer');

			for (const m of parsed.media) {
				if (!holdMediaTypes.includes(m.type)) {
					continue;
				}

				m.direction = 'inactive';
			}
		}
		// Remote hold.
		else if (this.#remoteHold) {
			logger.debug('mangleOffer() | remote on hold, mangling offer');

			for (const m of parsed.media) {
				if (!holdMediaTypes.includes(m.type)) {
					continue;
				}

				if (!m.direction) {
					m.direction = 'recvonly';
				} else if (m.direction === 'sendrecv') {
					m.direction = 'recvonly';
				} else if (m.direction === 'recvonly') {
					m.direction = 'inactive';
				}
			}
		}

		return sdp_transform.write(parsed);
	}

	#setLocalMediaStatus(): void {
		let enableAudio = true,
			enableVideo = true;

		if (this.#localHold || this.#remoteHold) {
			enableAudio = false;
			enableVideo = false;
		}

		if (this.#audioMuted) {
			enableAudio = false;
		}

		if (this.#videoMuted) {
			enableVideo = false;
		}

		this.#toggleMuteAudio(!enableAudio);
		this.#toggleMuteVideo(!enableVideo);
	}

	/**
	 * Handle SessionTimers for an incoming INVITE or UPDATE.
	 * @param  {IncomingRequest} request
	 * @param  {Array} responseExtraHeaders  Extra headers for the 200 response.
	 */
	#handleSessionTimersInIncomingRequest(
		request: IncomingRequest,
		responseExtraHeaders: string[]
	): void {
		if (!this.#sessionTimers.enabled) {
			return;
		}

		let sessionExpiresRefresher;

		if (
			request.session_expires &&
			request.session_expires >= JsSIP_C.MIN_SESSION_EXPIRES_SEC
		) {
			this.#sessionTimers.currentExpires = request.session_expires;
			sessionExpiresRefresher = request.session_expires_refresher || 'uas';
		} else {
			this.#sessionTimers.currentExpires = this.#sessionTimers.defaultExpires;
			sessionExpiresRefresher = 'uas';
		}

		responseExtraHeaders.push(
			`Session-Expires: ${this.#sessionTimers.currentExpires};refresher=${sessionExpiresRefresher}`
		);

		this.#sessionTimers.refresher = sessionExpiresRefresher === 'uas';
		this.#runSessionTimer();
	}

	/**
	 * Handle SessionTimers for an incoming response to INVITE or UPDATE.
	 * @param  {IncomingResponse} response
	 */
	#handleSessionTimersInIncomingResponse(response: IncomingResponse): void {
		if (!this.#sessionTimers.enabled) {
			return;
		}

		let sessionExpiresRefresher;

		if (
			response.session_expires &&
			response.session_expires >= JsSIP_C.MIN_SESSION_EXPIRES_SEC
		) {
			this.#sessionTimers.currentExpires = response.session_expires;
			sessionExpiresRefresher = response.session_expires_refresher || 'uac';
		} else {
			this.#sessionTimers.currentExpires = this.#sessionTimers.defaultExpires;
			sessionExpiresRefresher = 'uac';
		}

		this.#sessionTimers.refresher = sessionExpiresRefresher === 'uac';
		this.#runSessionTimer();
	}

	#runSessionTimer(): void {
		const expires = this.#sessionTimers.currentExpires;

		this.#sessionTimers.running = true;

		clearTimeout(this.#sessionTimers.timer);

		// I'm the refresher.
		if (this.#sessionTimers.refresher) {
			this.#sessionTimers.timer = setTimeout(() => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				if (!this.isReadyToReOffer()) {
					return;
				}

				logger.debug('runSessionTimer() | sending session refresh request');

				if (this.#sessionTimers.refreshMethod === Method.UPDATE) {
					this.#sendUpdate();
				} else {
					this.#sendReinvite();
				}
			}, expires! * 500); // Half the given interval (as the RFC states).
		}

		// I'm not the refresher.
		else {
			this.#sessionTimers.timer = setTimeout(() => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				logger.warn(
					'runSessionTimer() | timer expired, terminating the session'
				);

				this.terminate({
					cause: Cause.REQUEST_TIMEOUT,
					status_code: 408,
					reason_phrase: 'Session Timer Expired',
				});
			}, expires! * 1100);
		}
	}

	#toggleMuteAudio(mute: boolean): void {
		const senders = this.#connection!.getSenders().filter(sender => {
			return sender.track?.kind === 'audio';
		});

		for (const sender of senders) {
			sender.track!.enabled = !mute;
		}
	}

	#toggleMuteVideo(mute: boolean): void {
		const senders = this.#connection!.getSenders().filter(sender => {
			return sender.track?.kind === 'video';
		});

		for (const sender of senders) {
			sender.track!.enabled = !mute;
		}
	}

	#newRTCSession(
		originator: Originator,
		request: IncomingRequest | OutgoingRequest
	): void {
		logger.debug('newRTCSession()');

		this.emit('@new', {
			originator,
			session: this,
			request,
		} as RTCSessionEvent);
	}

	#connecting(request: IncomingRequest | OutgoingRequest): void {
		logger.debug('session connecting');

		this.emit('connecting', {
			request,
		});
	}

	#progress(originator: 'local'): void;

	#progress(originator: 'remote', response: IncomingResponse): void;

	#progress(originator: 'local' | 'remote', response?: IncomingResponse): void {
		logger.debug('session progress');

		this.emit('progress', {
			originator,
			response: response ?? null,
		} as ProgressEvent);
	}

	#accepted(originator: 'local'): void;

	#accepted(originator: 'remote', response: IncomingResponse): void;

	#accepted(originator: 'local' | 'remote', response?: IncomingResponse): void {
		logger.debug('session accepted');

		this.#startTime = new Date();

		this.emit('accepted', {
			originator,
			response: response ?? null,
		} as AcceptedEvent);
	}

	#confirmed(originator: 'local'): void;

	#confirmed(originator: 'remote', ack: IncomingRequest): void;

	#confirmed(originator: 'local' | 'remote', ack?: IncomingRequest): void {
		logger.debug('session confirmed');

		this.#isConfirmed = true;

		this.emit('confirmed', {
			originator,
			ack: ack ?? null,
		} as ConfirmedEvent);
	}

	#ended(
		originator: Originator,
		message: IncomingRequest | IncomingResponse | null,
		cause: Cause | string
	): void {
		logger.debug('session ended');

		this.#endTime = new Date();

		this.#close();

		this.emit('ended', {
			originator,
			message: message || null,
			cause,
		});
	}

	#failed(
		originator: Originator,
		message: IncomingRequest | IncomingResponse | null,
		cause: Cause | string
	): void {
		logger.debug('session failed');

		// Emit private '@failed' event first.

		this.emit('@failed', {
			originator,
			message: message || null,
			cause,
		});

		this.#close();

		this.emit('failed', {
			originator,
			message: message || null,
			cause,
		});
	}

	#onhold(originator: Originator): void {
		logger.debug('session onhold');

		this.#setLocalMediaStatus();

		this.emit('hold', {
			originator,
		});
	}

	#onunhold(originator: Originator): void {
		logger.debug('session onunhold');

		this.#setLocalMediaStatus();

		this.emit('unhold', {
			originator,
		});
	}

	#onmute({ audio, video }: MediaStreamTypes): void {
		logger.debug('session onmute');

		this.#setLocalMediaStatus();

		this.emit('muted', {
			audio,
			video,
		});
	}

	#onunmute({ audio, video }: MediaStreamTypes): void {
		logger.debug('session onunmute');

		this.#setLocalMediaStatus();

		this.emit('unmuted', {
			audio,
			video,
		});
	}
}

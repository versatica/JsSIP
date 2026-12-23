/**
 * Audio and video calls.
 *
 * @module RTCSession
 */

import { AwaitQueue } from 'awaitqueue';
import { Cause, type Direction, type Originator } from './common.js';
import {
	Method,
	MIN_SESSION_EXPIRES_SEC,
	REASON_PHRASE,
	SESSION_EXPIRES_SEC,
	SIP,
} from './constants.js';
import {
	Dialog,
	DialogId,
	type DialogRequestOptions,
	type DialogType,
	Status as DialogStatus,
} from './Dialog.js';
import type {
	CreateRequestSender,
	DialogRequestSender,
} from './Dialog/RequestSender.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import {
	captureStackTrace,
	InvalidStateError,
	UnsupportedError,
} from './errors.js';
import { Logger } from './Logger.js';
import { NameAddrHeader } from './NameAddrHeader.js';
import { RequestSender } from './RequestSender.js';
import {
	DEFAULT_DURATION_MS as DTMF_DEFAULT_DURATION_MS,
	DEFAULT_INTER_TONE_GAP_MS as DTMF_DEFAULT_INTER_TONE_GAP_MS,
	DTMF as RTCSession_DTMF,
	MAX_DURATION_MS as DTMF_MAX_DURATION_MS,
	MIN_DURATION_MS as DTMF_MIN_DURATION_MS,
	MIN_INTER_TONE_GAP_MS as DTMF_MIN_INTER_TONE_GAP_MS,
} from './RTCSession/DTMF.js';
import {
	Info as RTCSession_Info,
	type SendInfoOptions,
} from './RTCSession/Info.js';
import {
	type MediaDirection,
	type MediaDirections,
	type MediaHandler,
	type MediaKind,
	type MediaKinds,
	readDirections,
} from './RTCSession/MediaHandler.js';
import { ReferNotifier as RTCSession_ReferNotifier } from './RTCSession/ReferNotifier.js';
import {
	ReferSubscriber as RTCSession_ReferSubscriber,
	type SendReferOptions,
} from './RTCSession/ReferSubscriber.js';
import {
	type IncomingMessage,
	type IncomingRequest,
	type IncomingResponse,
	InitialOutgoingInviteRequest,
	type OutgoingRequest,
	type OutgoingRequestParams,
} from './SIPMessage.js';
import * as timers from './timers.js';
import { Status as TransactionStatus } from './Transactions.js';
import type {
	CallOptions,
	OutgoingCallOptions,
	RTCSessionEvent,
} from './UA.js';
import type { UACore } from './UACore.js';
import { URI } from './URI.js';
import * as utils from './utils.js';

const logger = new Logger('RTCSession');

/**
 * @internal
 */
export enum Status {
	INIT = 'init',
	INVITE_SENT = 'invite_sent',
	PROVISIONAL_RESPONSE_RECEIVED = 'provisional_response_received',
	INVITE_RECEIVED = 'invite_received',
	WAITING_FOR_ANSWER = 'waiting_for_answer',
	ANSWERED = 'answered',
	WAITING_FOR_ACK = 'waiting_for_ack',
	CANCELED = 'canceled',
	TERMINATED = 'terminated',
	CONFIRMED = 'confirmed',
}

/**
 * Whether the call was placed or received.
 *
 * @remarks
 * - An alias of {@link common.Direction}.
 */
export type SessionDirection = Direction;

/**
 * The media kinds a session can mute and put on hold.
 */

/**
 * A sequence of tones, the comma being a pause. The tones themselves are the
 * ones {@link RTCSession_DTMF} takes.
 */
const TONES_REGEXP = /^[0-9A-DR#*,]+$/i;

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
	 * The media of the call.
	 */
	mediaHandler: MediaHandler;
	/**
	 * Anything the application wants to keep along with the session. It
	 * becomes its `data`.
	 */
	data?: unknown;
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
	statusCode?: number;
	/**
	 * Reason phrase of the response.
	 */
	reasonPhrase?: string;
};

/**
 * Options accepted by `terminate()`.
 */
export type TerminateOptions = RejectOptions & {
	/**
	 * Body of the request or response. It needs a Content-Type header field
	 * line among `extraHeaders`.
	 */
	body?: string;
	/**
	 * Why the call is being ended, as the `ended` event reports it.
	 *
	 * @defaultValue {@link common.Cause.TERMINATED}
	 */
	cause?: Cause | string;
};

/**
 * Options accepted by `refer()`.
 */
export type ReferOptions = ExtraHeaders & {
	/**
	 * Who to transfer the call to.
	 */
	target: string | URI;
	/**
	 * Listeners registered on the {@link RTCSession_ReferSubscriber} before
	 * the REFER is sent, so that no event is missed.
	 */
	eventHandlers?: SendReferOptions['eventHandlers'];
	/**
	 * Session the transfer is to replace. Giving one makes the transfer an
	 * attended one.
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
 * How DTMF tones are sent within a session.
 *
 * @example
 * ```ts
 * session.sendDTMF({
 *   tones: '1234',
 *   transportType: DTMF_TRANSPORT.RFC2833,
 * });
 * ```
 */
export enum DTMF_TRANSPORT {
	/**
	 * In an INFO request carrying an `application/dtmf-relay` body.
	 */
	INFO = 'INFO',
	/**
	 * In the media stream, as the RTP payload defined by
	 * [RFC 2833](https://datatracker.ietf.org/doc/html/rfc2833).
	 */
	RFC2833 = 'RFC2833',
}

/**
 * Options accepted by `sendDTMF()`.
 */
export type DTMFOptions = ExtraHeaders & {
	/**
	 * One or more of `0` to `9`, `A` to `D`, `R`, `#` and `*`.
	 */
	tones: string | number;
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
	 * @defaultValue {@link DTMF_TRANSPORT.INFO}
	 */
	transportType?: DTMF_TRANSPORT;
};

/**
 * Options accepted by `renegotiate()`, and by `hold()` and `unhold()`,
 * which renegotiate too.
 */
export type RenegotiateOptions = ExtraHeaders & {
	/**
	 * Whether to re-offer with an UPDATE instead of a re-INVITE.
	 */
	useUpdate?: boolean;
};

/**
 * Options accepted by `hold()` and `unhold()`.
 */
export type HoldOptions = RenegotiateOptions;

/**
 * The peer did not accept a renegotiation of the call.
 *
 * @remarks
 * - Thrown by {@link RTCSession.hold}, {@link RTCSession.unhold} and {@link
 *   RTCSession.renegotiate}. The call carries on as it was, unless the peer
 *   answered the offer and the answer could not be applied. Then the call
 *   ends, RFC 3261 section 14.1.
 */
export class RenegotiationError extends Error {
	/**
	 * The response that refused the offer. Not given if none arrived, so on
	 * a request timeout and on a transport error.
	 */
	readonly response?: IncomingResponse;

	constructor(response?: IncomingResponse) {
		super(
			response
				? `The peer answered ${response.statusCode} ${response.reasonPhrase}`
				: 'The offer got no answer'
		);

		this.name = 'RenegotiationError';
		this.response = response;

		captureStackTrace(this, RenegotiationError);
	}
}

export type { MediaDirection, MediaDirections, MediaKind, MediaKinds };

/**
 * Whether what the peer carries means it is holding us. It holds us by
 * sending us nothing, on every kind of the call. One kind still live is not
 * a hold.
 */
function isHold(directions: MediaDirections): boolean {
	const carried = Object.values(directions);

	return (
		carried.length > 0 &&
		carried.every(
			direction => direction === 'sendonly' || direction === 'inactive'
		)
	);
}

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
	 * The INVITE about to go out. It can still be mangled.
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
			 * The call is an incoming one, and we are ringing it ourselves.
			 */
			originator: 'local';
			/**
			 * Nothing to report, since the 180 is ours.
			 */
			response: undefined;
	  }
	| {
			/**
			 * The call is an outgoing one, and the peer is ringing it.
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
			 * The call is an incoming one, and we answered it.
			 */
			originator: 'local';
			/**
			 * Nothing to report, since the 2xx is ours.
			 */
			response: undefined;
	  }
	| {
			/**
			 * The call is an outgoing one, and the peer answered it.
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
			ack: undefined;
	  }
	| {
			/**
			 * The call is an incoming one, and the peer acknowledged it.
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
	 * Why the call ended or failed.
	 */
	cause: Cause | string;
	/**
	 * The message that ended the call, `undefined` when nothing on the wire
	 * did.
	 */
	message?: IncomingRequest | IncomingResponse;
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
	request?: IncomingRequest | OutgoingRequest;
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
	request?: IncomingRequest | OutgoingRequest;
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
	 * Turns the request down, with a 403 unless told otherwise.
	 */
	reject: (options?: RejectOptions) => void;
	/**
	 * Called once the request has been answered, if the application sets it.
	 *
	 * @remarks
	 * - This is the moment the call can be re-offered again. While the peer
	 *   waits for its answer, {@link RTCSession.hold}, {@link RTCSession.unhold}
	 *   and {@link RTCSession.renegotiate} return `false`. RFC 3261 section
	 *   14.2: a UAS with a pending INVITE does not send one of its own.
	 */
	callback?: VoidFunction;
};

/**
 * Reported when the peer asks for the call to be transferred.
 */
export type ReferEvent = {
	/**
	 * The REFER that arrived, whose `referTo` holds the target.
	 */
	request: IncomingRequest;
	/**
	 * Accept the transfer. It places a call to the target of the REFER.
	 */
	accept: (options: OutgoingCallOptions, initCallback?: InitCallback) => void;
	/**
	 * Turn the transfer down.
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
	 * Accept the replacing call. It ends this one once the new call is
	 * confirmed.
	 */
	accept: (initCallback?: InitCallback) => void;
	/**
	 * Turn the replacing call down.
	 */
	reject: VoidFunction;
};

/**
 * Called with the session as soon as it exists, before anything is sent.
 */
export type InitCallback = (session: RTCSession) => void;

// What the two re-offer helpers take. The methods built on them are the
// public surface; this is only how they talk to each other.
type ReofferOptions = {
	extraHeaders?: string[];
	/**
	 * Whether the UPDATE carries an offer of its own. Only `#sendUpdate()`
	 * looks at it.
	 */
	sdpOffer?: boolean;
	/**
	 * How many times this re-offer has been sent. A 491 sends it again.
	 */
	attempt?: number;
};

// How many times a re-offer is sent before it is given up on. RFC 3261
// section 14.1 asks for a retry on a 491 and does not say how many.
const REOFFER_ATTEMPTS = 3;

// How long to wait before offering again after a 491, in milliseconds. RFC
// 3261 section 14.1: the side that owns the Call-ID waits between 2.1 and 4
// seconds, the other side up to 2. The two waits do not overlap, so the next
// pair of offers does not collide again.
const REOFFER_OWNER_WAIT_MIN_MS = 2100;
const REOFFER_OWNER_WAIT_MAX_MS = 4000;
const REOFFER_NON_OWNER_WAIT_MAX_MS = 2000;

/**
 * The events a {@link RTCSession} emits.
 */
export type RTCSessionEvents = {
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
	muted: [event: MediaKinds];
	/**
	 * The local media was unmuted.
	 */
	unmuted: [event: MediaKinds];
	/**
	 * A re-INVITE arrived.
	 */
	reinvite: [event: ReInviteEvent];
	/**
	 * An UPDATE arrived.
	 */
	update: [event: ReInviteEvent];
	/**
	 * The peer asked for the call to be transferred. Accepting places a call
	 * to the target.
	 */
	refer: [event: ReferEvent];
	/**
	 * A call arrived asking to take this one over. Accepting ends this call
	 * once the new one is established.
	 */
	replaces: [event: ReplacesEvent];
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
	[K in keyof RTCSessionEvents]: (...args: RTCSessionEvents[K]) => void;
};

/**
 * An audio and/or video call.
 *
 * @remarks
 * - Applications get one from `UA.call()`, and from the UA's `newRTCSession`
 *   event if the peer is the one calling.
 *
 * @example
 * ```ts
 * const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
 * const mediaHandler = new WebRTCMediaHandler({ tracks: stream.getTracks() });
 * const session = ua.call({ target: 'sip:bob@example.com', mediaHandler });
 *
 * session.on('confirmed', () => console.log('call established'));
 * session.on('ended', ({ cause }) => console.log('call ended', cause));
 * ```
 */
export class RTCSession extends EnhancedEventEmitter<RTCSessionEvents> {
	readonly #ua: UACore;
	#id?: string;
	#status = Status.INIT;
	#dialog?: Dialog;
	// Whether `terminate()` is holding the BYE back until the ACK of a 2xx
	// arrives. That is the only time the dialog outlives the session.
	// RFC 3261 section 15.
	#byeDeferred = false;
	readonly #earlyDialogs: Record<string, Dialog> = {};
	#contact?: string;
	#fromTag?: string;
	#toTag?: string;
	// Media of the call. The application built it.
	#mediaHandler?: MediaHandler;
	// The media handler is asked one thing at a time. A description takes a
	// while to build, and the one before it has to be finished first.
	//
	// NOTE: Only media goes in here. A task may touch the media as often as
	// it needs, but it may never wait for the peer, or the answer that would
	// let it go would be queued behind it.
	readonly #mediaAwaitQueue = new AwaitQueue();
	// Incoming/Outgoing request being currently processed.
	#request?: IncomingRequest | OutgoingRequest;
	// Cancel state for initial outgoing request.
	#isCanceled = false;
	#cancelReason = '';
	// RTCSession confirmation flag.
	#isConfirmed = false;
	// Is late SDP being negotiated.
	#lateSdp = false;
	// Whether a session description has answered our initial offer already.
	#answered = false;
	// SIP timers.
	readonly #timers: {
		ackTimer?: ReturnType<typeof setTimeout>;
		expiresTimer?: ReturnType<typeof setTimeout>;
		invite2xxTimer?: ReturnType<typeof setTimeout>;
		userNoAnswerTimer?: ReturnType<typeof setTimeout>;
	} = {};
	// Session info.
	#direction?: SessionDirection;
	#localIdentity?: NameAddrHeader;
	#remoteIdentity?: NameAddrHeader;
	#startTime?: Date;
	#endTime?: Date;
	#tones?: string;
	// Which side holds the call. The media handler applies the hold. The
	// session only remembers who asked for it.
	#localHold = false;
	#remoteHold = false;
	// Media kinds the call starts muted on. The application asked for the
	// mute before there was any media.
	readonly #startMuted: Required<MediaKinds> = {
		audio: false,
		video: false,
	};
	// Session timers (RFC 4028). The constructor fills them in from the UA
	// configuration.
	readonly #sessionTimers: {
		enabled: boolean;
		refreshMethod: string;
		defaultExpires: number;
		currentExpires?: number;
		running: boolean;
		refresher: boolean;
		timer?: ReturnType<typeof setTimeout>;
	};
	// Map of ReferSubscriber instances indexed by the REFER's CSeq number.
	readonly #referSubscribers: Record<number, RTCSession_ReferSubscriber> = {};
	// The factory each child is built with. The sender it returns belongs to
	// the current dialog.
	readonly #createRequestSender: CreateRequestSender = (method, options) =>
		this.createRequestSender(method, options);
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
			defaultExpires: SESSION_EXPIRES_SEC,
			currentExpires: undefined,
			running: false,
			refresher: false,
			timer: undefined, // A setTimeout.
		};
	}

	/**
	 * User API
	 */

	/**
	 * Identifier of the call: its Call-ID and its local tag.
	 */
	get id(): string | undefined {
		return this.#id;
	}

	/**
	 * The address we put in the Contact header field of the call's requests.
	 */
	get contact(): string | undefined {
		return this.#contact;
	}

	/**
	 * Which side placed the call.
	 */
	get direction(): SessionDirection | undefined {
		return this.#direction;
	}

	/**
	 * Our own identity, so the From of an outgoing call and the To of an
	 * incoming one.
	 */
	get localIdentity(): NameAddrHeader | undefined {
		return this.#localIdentity;
	}

	/**
	 * The peer's identity, so the To of an outgoing call and the From of an
	 * incoming one.
	 */
	get remoteIdentity(): NameAddrHeader | undefined {
		return this.#remoteIdentity;
	}

	/**
	 * When the call was answered, taken at the `accepted` event.
	 */
	get startTime(): Date | undefined {
		return this.#startTime;
	}

	/**
	 * When the call ended, taken at the `ended` event.
	 */
	get endTime(): Date | undefined {
		return this.#endTime;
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
	isMuted(): Required<MediaKinds> {
		return this.#mediaHandler?.isMuted() ?? { ...this.#startMuted };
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
	 * Place the call. `UA.call()` calls this.
	 *
	 * @internal
	 */
	connect(options: CallOptions, initCallback?: InitCallback): void {
		logger.debug('connect()');

		const { target } = options;

		// Check target.
		if (target === undefined) {
			throw new TypeError('Not enough arguments');
		}

		// Check Session Status.
		if (this.#status !== Status.INIT) {
			throw new InvalidStateError('the call has been placed already');
		}

		const originalTarget = target;
		const eventHandlers = utils.cloneObject(options.eventHandlers);
		const extraHeaders = utils.cloneArray(options.extraHeaders);

		this.#mediaHandler = options.mediaHandler;
		this.#handleMediaHandler(options.mediaHandler);

		this.#data = options.data || this.#data;

		// Check target validity.
		const targetUri = utils.normalizeTarget(target, this.#ua.hostPortParams);

		if (!targetUri) {
			throw new TypeError(`Invalid target: ${originalTarget}`);
		}

		// Session timers.
		if (this.#sessionTimers.enabled) {
			if (utils.isDecimal(options.sessionTimersExpires)) {
				if (options.sessionTimersExpires! >= MIN_SESSION_EXPIRES_SEC) {
					this.#sessionTimers.defaultExpires = options.sessionTimersExpires!;
				} else {
					this.#sessionTimers.defaultExpires = SESSION_EXPIRES_SEC;
				}
			}
		}

		// Set event handlers. The map pairs each name with the listener of
		// that event. The loop below cannot say so on its own.
		const emitter = this as unknown as EnhancedEventEmitter;

		for (const [event, handler] of Object.entries(eventHandlers)) {
			emitter.on(event, handler);
		}

		// Session parameter initialization.
		this.#fromTag = utils.newTag();

		// Set anonymous property.
		const anonymous = options.anonymous || false;

		const requestParams: OutgoingRequestParams = {
			fromTag: this.#fromTag,
		};

		this.#contact = this.#ua.contact.toString({
			anonymous,
			outbound: true,
		});

		if (anonymous) {
			requestParams.fromDisplayName = 'Anonymous';
			requestParams.fromUri = new URI('sip', 'anonymous', 'anonymous.invalid');

			extraHeaders.push(
				`P-Preferred-Identity: ${this.#ua.configuration.uri.toString()}`
			);
			extraHeaders.push('Privacy: id');
		} else if (options.fromUserName) {
			requestParams.fromUri = new URI(
				'sip',
				options.fromUserName,
				this.#ua.configuration.uri.host
			);

			extraHeaders.push(
				`P-Preferred-Identity: ${this.#ua.configuration.uri.toString()}`
			);
		}

		if (options.fromDisplayName) {
			requestParams.fromDisplayName = options.fromDisplayName;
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

		this.#id = `${this.#request.callId}${this.#fromTag}`;

		// Set internal properties.
		this.#direction = 'outgoing';
		this.#localIdentity = this.#request.from;
		this.#remoteIdentity = this.#request.to;

		// User explicitly provided a newRTCSession callback for this session.
		if (initCallback) {
			initCallback(this);
		}

		this.#newRTCSession('local', this.#request);

		void this.#sendInitialRequest();
	}

	/**
	 * Take an incoming call. The UA calls this for an INVITE that starts
	 * one.
	 *
	 * @internal
	 */
	initIncoming(request: IncomingRequest, initCallback?: InitCallback): void {
		logger.debug('initIncoming()');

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
		if (!request.fromTag) {
			logger.debug('invalid INVITE, no From tag');

			request.reply(400, 'Missing From tag');

			return;
		}

		// Session parameter initialization.
		this.#status = Status.INVITE_RECEIVED;
		this.#fromTag = request.fromTag;
		this.#id = `${request.callId}${request.fromTag}`;
		this.#request = request;
		this.#contact = this.#ua.contact.toString();

		// Get the Expires header value if exists.
		if (request.hasHeader('expires')) {
			expires = Number(request.getHeader('expires')) * 1000;
		}

		// A reply that creates the dialog carries the To tag, so it goes on
		// before any reply is sent.
		request.toTag = utils.newTag();

		// NOTE: The request is refused and nothing is reported. The
		// application has not seen this call yet, so a 'failed' event would
		// reach nobody.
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
			this.#failed({ originator: 'local', cause: Cause.NO_ANSWER });
		}, this.#ua.configuration.noAnswerTimeout * 1000);

		// Set expiresTimer
		// RFC3261 13.3.1
		if (expires) {
			this.#timers.expiresTimer = setTimeout(() => {
				if (this.#status === Status.WAITING_FOR_ANSWER) {
					request.reply(487);
					this.#failed({ originator: 'system', cause: Cause.EXPIRES });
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
		request.reply(180, undefined, [`Contact: ${this.#contact}`]);

		// Fire 'progress' event.
		this.#progress('local');
	}

	/**
	 * Answer the call.
	 */
	answer(options: AnswerOptions): void {
		logger.debug('answer()');

		// Check Session Direction and Status.
		if (this.#direction !== 'incoming') {
			throw new UnsupportedError(
				'"answer" not supported for outgoing RTCSession'
			);
		}

		// Check Session status.
		if (this.#status !== Status.WAITING_FOR_ANSWER) {
			throw new InvalidStateError('the call is not waiting to be answered');
		}

		const request = this.#incoming;
		const extraHeaders = utils.cloneArray(options.extraHeaders);

		this.#mediaHandler = options.mediaHandler;
		this.#handleMediaHandler(options.mediaHandler);

		this.#data = options.data || this.#data;

		// Session timers.
		if (this.#sessionTimers.enabled) {
			if (utils.isDecimal(options.sessionTimersExpires)) {
				if (options.sessionTimersExpires! >= MIN_SESSION_EXPIRES_SEC) {
					this.#sessionTimers.defaultExpires = options.sessionTimersExpires!;
				} else {
					this.#sessionTimers.defaultExpires = SESSION_EXPIRES_SEC;
				}
			}
		}

		this.#status = Status.ANSWERED;

		// Only the request can be at fault here. The To tag is ours, and the
		// early dialog was created out of the same request.
		if (!this.#createDialog(request, 'UAS')) {
			request.reply(400, 'Error creating dialog');

			this.#failed({
				originator: 'remote',
				cause: Cause.INTERNAL_ERROR,
				message: request,
			});

			return;
		}

		clearTimeout(this.#timers.userNoAnswerTimer);

		extraHeaders.unshift(`Contact: ${this.#contact}`);

		// The call is answered on its own, after this returns. The
		// application gets the answer in the 'accepted' event.
		void this.#answer(request, extraHeaders);
	}

	/**
	 * Terminate the call.
	 */
	terminate(options: TerminateOptions = {}): void {
		logger.debug('terminate()');

		// Check Session Status.
		if (this.#status === Status.TERMINATED) {
			throw new InvalidStateError('the call has ended already');
		}

		const cause = options.cause || Cause.TERMINATED;
		const extraHeaders = utils.cloneArray(options.extraHeaders);
		const body = options.body;

		let cancelReason;
		let statusCode = options.statusCode;
		let reasonPhrase = options.reasonPhrase;

		switch (this.#status) {
			// - UAC -
			case Status.INIT:
			case Status.INVITE_SENT:
			case Status.PROVISIONAL_RESPONSE_RECEIVED: {
				logger.debug('canceling session');

				if (statusCode && (statusCode < 200 || statusCode >= 700)) {
					throw new TypeError(`Invalid statusCode: ${statusCode}`);
				} else if (statusCode) {
					reasonPhrase = reasonPhrase || REASON_PHRASE[statusCode] || '';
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

				this.#failed({ originator: 'local', cause: Cause.CANCELED });

				break;
			}

			// - UAS -
			case Status.WAITING_FOR_ANSWER:
			case Status.ANSWERED: {
				logger.debug('rejecting session');

				statusCode = statusCode || 480;

				if (statusCode < 300 || statusCode >= 700) {
					throw new TypeError(`Invalid statusCode: ${statusCode}`);
				}

				this.#incoming.reply(statusCode, reasonPhrase, extraHeaders, body);
				this.#failed({ originator: 'local', cause: Cause.REJECTED });

				break;
			}

			case Status.WAITING_FOR_ACK:
			case Status.CONFIRMED: {
				logger.debug('terminating session');

				reasonPhrase = options.reasonPhrase || REASON_PHRASE[statusCode!] || '';

				if (statusCode && (statusCode < 200 || statusCode >= 700)) {
					throw new TypeError(`Invalid statusCode: ${statusCode}`);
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
					this.#incoming.serverTransaction!.state !==
						TransactionStatus.TERMINATED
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

						// The session is done with the UA now. `#close()` held
						// this back so that the UA would wait for the ACK.
						this.emit('@closed');
					};

					// Send the BYE as soon as the ACK is received...
					this.receiveRequest = ({ method }) => {
						if (method === Method.ACK) {
							sendBye();
						}
					};

					// .., or when the INVITE transaction times out
					this.#incoming.serverTransaction!.on('@statechanged', () => {
						if (
							this.#incoming.serverTransaction!.state ===
							TransactionStatus.TERMINATED
						) {
							sendBye();
						}
					});

					this.#ended({ originator: 'local', cause });
				} else {
					this.sendRequest(Method.BYE, {
						extraHeaders,
						body,
					});

					this.#ended({ originator: 'local', cause });
				}
			}
		}
	}

	/**
	 * Send one or more DTMF tones within the call.
	 *
	 * @throws
	 * - `TypeError` if a tone is not one of the accepted ones, or `duration`
	 *   or `interToneGap` is not a number.
	 * - {@link InvalidStateError} if the call is neither
	 *   established, waiting for the ACK, nor ringing.
	 */
	sendDTMF(options: DTMFOptions): void {
		let tones = options.tones;

		logger.debug('sendDTMF() | tones: %s', tones);

		let duration = options.duration;
		let interToneGap = options.interToneGap;
		const transportType = options.transportType || DTMF_TRANSPORT.INFO;

		if (tones === undefined) {
			throw new TypeError('Not enough arguments');
		}

		// Check Session Status.
		if (
			this.#status !== Status.CONFIRMED &&
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.PROVISIONAL_RESPONSE_RECEIVED
		) {
			throw new InvalidStateError('the call is not up');
		}

		// Check Transport type.
		if (
			transportType !== DTMF_TRANSPORT.INFO &&
			transportType !== DTMF_TRANSPORT.RFC2833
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
		if (duration && !utils.isDecimal(duration)) {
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
		if (interToneGap && !utils.isDecimal(interToneGap)) {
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
		if (transportType === DTMF_TRANSPORT.RFC2833) {
			this.#mediaHandler!.insertDTMF({
				tones,
				duration,
				interToneGap,
			});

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

				dtmf.send({ ...options, tone: tone! });
				timeout = duration! + interToneGap!;
			}

			// Set timeout for the next tone.
			setTimeout(_sendDTMF.bind(this), timeout);
		}
	}

	/**
	 * Send an INFO request within the call.
	 *
	 * @throws
	 * - {@link InvalidStateError} if the call is neither
	 *   established, waiting for the ACK, nor ringing.
	 */
	sendInfo(options: SendInfoOptions): void {
		logger.debug('sendInfo()');

		// Check Session Status.
		if (
			this.#status !== Status.CONFIRMED &&
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.PROVISIONAL_RESPONSE_RECEIVED
		) {
			throw new InvalidStateError('the call is not up');
		}

		this.#createInfo().send(options);
	}

	/**
	 * Mute the local audio and/or video.
	 */
	mute(options: MediaKinds = { audio: true, video: false }): void {
		logger.debug('mute()');

		const wasMuted = this.isMuted();
		// Report only the kinds that were not muted already.
		const audioMuted = options.audio === true && !wasMuted.audio;
		const videoMuted = options.video === true && !wasMuted.video;

		this.#setMuted({ audio: audioMuted, video: videoMuted }, true);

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
	unmute(options: MediaKinds = { audio: true, video: true }): void {
		logger.debug('unmute()');

		const wasMuted = this.isMuted();
		const audioUnMuted = options.audio === true && wasMuted.audio;
		const videoUnMuted = options.video === true && wasMuted.video;

		this.#setMuted({ audio: audioUnMuted, video: videoUnMuted }, false);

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
	 * @returns A promise that settles once the peer has answered the offer.
	 *
	 * @throws
	 * - {@link errors!InvalidStateError} if the call is in no state to be
	 *   renegotiated, or is already on hold. Nothing is sent.
	 * - {@link RenegotiationError} if the peer refused the hold. The
	 *   call carries on, off hold, and `unhold` is emitted.
	 *
	 * @remarks
	 * - A `491` is the peer offering at the same time. The re-offer is sent
	 *   again, with a fresh SDP, after the wait RFC 3261 section 14.1 asks
	 *   for.
	 */
	async hold(options: HoldOptions = {}): Promise<void> {
		logger.debug('hold()');

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			throw new InvalidStateError('the call is not up');
		}

		if (this.#localHold === true) {
			throw new InvalidStateError('the call is on hold already');
		}

		if (!this.isReadyToReOffer()) {
			throw new InvalidStateError('a re-offer is on its way already');
		}

		this.#localHold = true;
		// The handler applies the hold. The re-offer below is built after it,
		// so its SDP says it.
		void this.#mediaAwaitQueue
			.push(() => this.#mediaHandler?.hold())
			.catch(error => {
				logger.warn('hold() | the media handler failed [error:%o]', error);
			});
		this.#onhold('local');

		try {
			await this.#sendReoffer(options);
		} catch (error) {
			// The peer refused the hold, so the call is not on hold. A call
			// that ended on the re-offer has nothing left to put back.
			if (error instanceof RenegotiationError && !this.#isTerminated()) {
				this.#localHold = false;
				this.#undoReoffer(() => this.#mediaHandler?.resume());
				this.#onunhold('local');
			}

			throw error;
		}
	}

	/**
	 * Resume the call from hold, by sending a re-INVITE or an UPDATE.
	 *
	 * @returns A promise that settles once the peer has answered the offer.
	 *
	 * @throws
	 * - {@link errors!InvalidStateError} if the call is in no state to be
	 *   renegotiated, or is not on hold. Nothing is sent.
	 * - {@link RenegotiationError} if the peer refused to take the
	 *   call back. It carries on, on hold, and `hold` is emitted.
	 *
	 * @remarks
	 * - A `491` is the peer offering at the same time. The re-offer is sent
	 *   again, with a fresh SDP, after the wait RFC 3261 section 14.1 asks
	 *   for.
	 */
	async unhold(options: HoldOptions = {}): Promise<void> {
		logger.debug('unhold()');

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			throw new InvalidStateError('the call is not up');
		}

		if (this.#localHold === false) {
			throw new InvalidStateError('the call is not on hold');
		}

		if (!this.isReadyToReOffer()) {
			throw new InvalidStateError('a re-offer is on its way already');
		}

		this.#localHold = false;
		void this.#mediaAwaitQueue
			.push(() => this.#mediaHandler?.resume())
			.catch(error => {
				logger.warn('unhold() | the media handler failed [error:%o]', error);
			});
		this.#onunhold('local');

		try {
			await this.#sendReoffer(options);
		} catch (error) {
			// The peer refused to take the call back, so it stays on hold. A
			// call that ended on the re-offer has nothing left to put back.
			if (error instanceof RenegotiationError && !this.#isTerminated()) {
				this.#localHold = true;
				this.#undoReoffer(() => this.#mediaHandler?.hold());
				this.#onhold('local');
			}

			throw error;
		}
	}

	/**
	 * Renegotiate the media, by sending a re-INVITE or an UPDATE. Useful
	 * after changing the tracks of the media handler.
	 *
	 * @returns A promise that settles once the peer has answered the offer.
	 *
	 * @throws
	 * - {@link errors!InvalidStateError} if the call is in no state to be
	 *   renegotiated. Nothing is sent.
	 * - {@link RenegotiationError} if the peer refused the new media.
	 *   The call carries on with the media it had.
	 *
	 * @remarks
	 * - A `491` is the peer offering at the same time. The re-offer is sent
	 *   again, with a fresh SDP, after the wait RFC 3261 section 14.1 asks
	 *   for.
	 */
	async renegotiate(options: RenegotiateOptions = {}): Promise<void> {
		logger.debug('renegotiate()');

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			throw new InvalidStateError('the call is not up');
		}

		if (!this.isReadyToReOffer()) {
			throw new InvalidStateError('a re-offer is on its way already');
		}

		try {
			await this.#sendReoffer(options);
		} catch (error) {
			// The peer refused the new media, so the call keeps what it had.
			// A call that ended on the re-offer has nothing left to put back.
			if (error instanceof RenegotiationError && !this.#isTerminated()) {
				this.#undoReoffer();
			}

			throw error;
		}
	}

	/**
	 * Offer the media the call carries by then, in the request the options
	 * ask for.
	 */
	#sendReoffer(options: RenegotiateOptions): Promise<void> {
		return options.useUpdate
			? this.#sendUpdate({
					sdpOffer: true,
					extraHeaders: options.extraHeaders,
				})
			: this.#sendReinvite({ extraHeaders: options.extraHeaders });
	}

	/**
	 * Ask the peer to transfer the call, by sending a REFER with the given
	 * target as its Refer-To resource.
	 *
	 * @throws
	 * - `TypeError` if the target is not a valid one.
	 *
	 * @returns The subscription to the state of the transfer. It reports the
	 *   NOTIFY requests the peer sends back. `false` if the call is not
	 *   established.
	 */
	refer(options: ReferOptions): RTCSession_ReferSubscriber | false {
		logger.debug('refer()');

		const { target } = options;
		const originalTarget = target;

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			return false;
		}

		// Check target validity.
		const targetUri = utils.normalizeTarget(target, this.#ua.hostPortParams);

		if (!targetUri) {
			throw new TypeError(`Invalid target: ${originalTarget}`);
		}

		const referSubscriber = new RTCSession_ReferSubscriber({
			localUri: this.#ua.configuration.uri,
			createRequestSender: this.#createRequestSender,
			contact: this.#contact,
		});

		referSubscriber.sendRefer({ ...options, target: targetUri });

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
				this.#failed({
					originator: 'remote',
					cause: Cause.CANCELED,
					message: request,
				});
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
								statusCode: 400,
							});

							break;
						}

						void this.#mediaAwaitQueue
							.push(() =>
								this.#mediaHandler!.setRemoteDescription('answer', request.body)
							)
							.then(() => {
								if (!this.#isConfirmed) {
									this.#confirmed('remote', request);
								}
							})
							.catch(() => {
								if (this.#isTerminated()) {
									return;
								}

								this.terminate({
									cause: Cause.BAD_MEDIA_DESCRIPTION,
									statusCode: 488,
								});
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
						this.#ended({
							originator: 'remote',
							cause: Cause.TERMINATED,
							message: request,
						});
					} else if (
						this.#status === Status.INVITE_RECEIVED ||
						this.#status === Status.WAITING_FOR_ANSWER
					) {
						request.reply(200);
						this.#incoming.reply(487, 'BYE Received');
						this.#ended({
							originator: 'remote',
							cause: Cause.TERMINATED,
							message: request,
						});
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
							this.#createDTMF().initIncoming(request);
						} else if (contentType !== undefined) {
							this.#createInfo().initIncoming(request);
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
				statusCode: 500,
				reasonPhrase: Cause.CONNECTION_ERROR,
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
				statusCode: 408,
				reasonPhrase: Cause.REQUEST_TIMEOUT,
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
				statusCode: 500,
				reasonPhrase: Cause.DIALOG_ERROR,
				cause: Cause.DIALOG_ERROR,
			});
		}
	}

	/**
	 * Whether the call can be offered again, with a re-INVITE or an UPDATE.
	 */
	isReadyToReOffer(): boolean {
		// Something is already being done with the media.
		if (this.#mediaAwaitQueue.size > 0) {
			logger.debug('isReadyToReOffer() | the media handler is busy');

			return false;
		}

		// No established yet.
		if (!this.#dialog) {
			logger.debug('isReadyToReOffer() | session not established yet');

			return false;
		}

		// Another INVITE transaction is in progress.
		if (
			this.#dialog.uacPendingReply === true ||
			this.#dialog.uasPendingReply === true
		) {
			logger.debug(
				'isReadyToReOffer() | there is another INVITE/UPDATE transaction in progress'
			);

			return false;
		}

		return true;
	}

	/**
	 * The dialog the call runs in, `undefined` until it is established.
	 *
	 * @internal
	 */
	get dialog(): Dialog | undefined {
		return this.#dialog;
	}

	/**
	 * The INVITE that set the call up, whichever way it went.
	 *
	 * @internal
	 */
	get request(): IncomingRequest | OutgoingRequest | undefined {
		return this.#request;
	}

	/**
	 * Tag of the From header field of that INVITE.
	 *
	 * @internal
	 */
	get fromTag(): string | undefined {
		return this.#fromTag;
	}

	/**
	 * Tag of its To header field.
	 *
	 * @internal
	 */
	get toTag(): string | undefined {
		return this.#toTag;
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

	/**
	 * Build a DTMF handler, listening for what it reports.
	 */
	#createDTMF(): RTCSession_DTMF {
		const dtmf = new RTCSession_DTMF({
			createRequestSender: this.#createRequestSender,
		});

		dtmf.on('@newdtmf', ({ originator, request }) => {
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
		const info = new RTCSession_Info({
			createRequestSender: this.#createRequestSender,
		});

		info.on('@newinfo', ({ originator, request }) => {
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

	#close(): void {
		logger.debug('close()');

		if (this.#status === Status.TERMINATED) {
			return;
		}

		this.#status = Status.TERMINATED;

		// Nothing more is asked of the media. A task still waiting gets an
		// `AwaitQueueStoppedError`. Whoever pushed the task logs it.
		this.#mediaAwaitQueue.stop();

		// Close the media handler. It stops the local stream too.
		if (this.#mediaHandler) {
			try {
				this.#mediaHandler.close();
			} catch (error) {
				logger.warn('close() | error closing the media handler: %o', error);
			}
		}

		// Terminate signaling.

		// Clear SIP timers.
		for (const timer of Object.values(this.#timers)) {
			clearTimeout(timer);
		}

		// Clear Session timers.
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

		// A session holding a BYE back stays registered with the UA until the
		// BYE is out. Otherwise the UA would see nothing outstanding and
		// close before the ACK arrives.
		if (!this.#byeDeferred) {
			this.emit('@closed');
		}
	}

	/**
	 * RFC3261 13.3.1.4
	 * Response retransmissions cannot be accomplished by transaction layer
	 *  since it is destroyed when receiving the first 2xx answer
	 */
	#setInvite2xxTimer(request: IncomingRequest, body?: string): void {
		let timeout = timers.T1;

		function invite2xxRetransmission(this: RTCSession): void {
			if (this.#status !== Status.WAITING_FOR_ACK) {
				return;
			}

			request.reply(200, undefined, [`Contact: ${this.#contact}`], body);

			if (timeout < timers.T2) {
				timeout = timeout * 2;

				if (timeout > timers.T2) {
					timeout = timers.T2;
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
				this.#ended({ originator: 'remote', cause: Cause.NO_ACK });
			}
		}, timers.TIMER_H);
	}

	/**
	 * Get the media, apply the offer of the peer, and reply 200 with our own
	 * SDP.
	 *
	 * @remarks
	 * - {@link RTCSession.answer} checks the call, starts this and returns.
	 *   It does not wait for any of it.
	 */
	async #answer(
		request: IncomingRequest,
		extraHeaders: string[]
	): Promise<void> {
		try {
			let sdp;
			// How to answer the peer if the media fails. The task below tells
			// which of its two steps failed.
			let failure: { status: number; cause: Cause } | undefined;

			// The offer of the peer and the answer to it are one task. Nothing
			// else touches the media between them.
			try {
				sdp = await this.#mediaAwaitQueue.push(async () => {
					// A late offer comes in the ACK and there is nothing to
					// apply yet.
					if (!this.#lateSdp) {
						try {
							await this.#mediaHandler!.setRemoteDescription(
								'offer',
								request.body
							);
						} catch (error) {
							failure = { status: 488, cause: Cause.MEDIA_ERROR };

							throw error;
						}
					}

					if (this.#isTerminated()) {
						throw new Error('terminated');
					}

					// TODO: Is this event already useful?
					this.#connecting(request);

					// A late offer makes ours the offer, not the answer.
					const type = this.#lateSdp ? 'offer' : 'answer';

					try {
						return await this.#createLocalDescription(type);
					} catch (error) {
						failure = { status: 500, cause: Cause.INTERNAL_ERROR };

						throw error;
					}
				});
			} catch {
				if (this.#isTerminated()) {
					return;
				}

				if (failure) {
					request.reply(failure.status);
					this.#failed({ originator: 'system', cause: failure.cause });
				}

				return;
			}

			if (this.#isTerminated()) {
				return;
			}

			this.#handleSessionTimersInIncomingRequest(request, extraHeaders);

			request.reply(
				200,
				undefined,
				extraHeaders,
				sdp,
				() => {
					this.#status = Status.WAITING_FOR_ACK;

					this.#setInvite2xxTimer(request, sdp);
					this.#setACKTimer();
					this.#accepted('local');
				},
				() => {
					this.#failed({ originator: 'system', cause: Cause.CONNECTION_ERROR });
				}
			);
		} catch (error) {
			if (this.#isTerminated()) {
				return;
			}

			logger.warn('answer() failed [error:%o]', error);

			this.#failed({ originator: 'system', cause: Cause.INTERNAL_ERROR });
		}
	}

	/**
	 * Listen to the media handler.
	 */
	#handleMediaHandler(handler: MediaHandler): void {
		// Apply the mute asked for before there was media.
		handler.mute(this.#startMuted);

		// The media handler failed. End the call.
		handler.on('failed', reason => {
			if (this.#isTerminated()) {
				return;
			}

			logger.warn('the media failed [reason:%s]', reason);

			this.terminate({
				cause: Cause.MEDIA_ERROR,
				statusCode: 500,
				reasonPhrase: 'Media Failed',
			});
		});
	}

	/**
	 * Ask the media handler for the local SDP.
	 */
	#createLocalDescription(type: 'offer' | 'answer'): Promise<string> {
		logger.debug('createLocalDescription()');

		const handler = this.#mediaHandler!;

		return type === 'offer' ? handler.createOffer() : handler.createAnswer();
	}

	/**
	 * Create the dialog of the call, early or confirmed.
	 *
	 * @returns False if the message cannot form a dialog. The caller says
	 *   what that means for the call: only a caller the application can hear
	 *   reports it.
	 */
	#createDialog(
		message: IncomingMessage,
		type: DialogType,
		early?: boolean
	): boolean {
		const localTag = type === 'UAS' ? message.toTag : message.fromTag;
		const remoteTag = type === 'UAS' ? message.fromTag : message.toTag;
		// `String()` because the three come off a message and may be missing.
		// The key then matches no stored dialog, as it always has.
		const id = new DialogId(
			String(message.callId),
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
			this.#fromTag = message.fromTag;
			this.#toTag = message.toTag;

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

			const statusCode = options.statusCode || 403;
			const reasonPhrase = options.reasonPhrase || '';
			const extraHeaders = utils.cloneArray(options.extraHeaders);

			if (this.#status !== Status.CONFIRMED) {
				return false;
			}

			if (statusCode < 300 || statusCode >= 700) {
				throw new TypeError(`Invalid statusCode: ${statusCode}`);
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

			void this.#mediaAwaitQueue
				.push(() => this.#createLocalDescription('offer'))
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
			.then(sdp => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				sendAnswer.call(this, sdp);
			})
			.catch(error => {
				logger.warn('processInDialogSdpOffer() failed [error:%o]', error);
			});

		function sendAnswer(this: RTCSession, sdp: string): void {
			const extraHeaders = [`Contact: ${this.#contact}`];

			this.#handleSessionTimersInIncomingRequest(request, extraHeaders);

			request.reply(200, undefined, extraHeaders, sdp, () => {
				this.#status = Status.WAITING_FOR_ACK;
				this.#setInvite2xxTimer(request, sdp);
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

			const statusCode = options.statusCode || 403;
			const reasonPhrase = options.reasonPhrase || '';
			const extraHeaders = utils.cloneArray(options.extraHeaders);

			if (this.#status !== Status.CONFIRMED) {
				return false;
			}

			if (statusCode < 300 || statusCode >= 700) {
				throw new TypeError(`Invalid statusCode: ${statusCode}`);
			}

			request.reply(statusCode, reasonPhrase, extraHeaders);
		}

		// Emit 'update'.
		this.emit('update', data);

		if (rejected) {
			return;
		}

		if (!request.body) {
			sendAnswer.call(this, undefined);

			return;
		}

		if (contentType !== 'application/sdp') {
			logger.debug('invalid Content-Type');

			request.reply(415);

			return;
		}

		this.#processInDialogSdpOffer(request)
			// Send answer.
			.then(sdp => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				sendAnswer.call(this, sdp);
			})
			.catch(error => {
				logger.warn('processInDialogSdpOffer() failed [error:%o]', error);
			});

		function sendAnswer(this: RTCSession, sdp?: string): void {
			const extraHeaders = [`Contact: ${this.#contact}`];

			this.#handleSessionTimersInIncomingRequest(request, extraHeaders);

			request.reply(200, undefined, extraHeaders, sdp);

			// If callback is given execute it.
			if (typeof data.callback === 'function') {
				data.callback();
			}
		}
	}

	// A task that waits has to look again. The session may have ended while
	// it was waiting.
	#isTerminated(): boolean {
		return this.#status === Status.TERMINATED;
	}

	#processInDialogSdpOffer(request: IncomingRequest): Promise<string> {
		logger.debug('processInDialogSdpOffer()');

		// The offer and the answer to it are one task. Nothing else may touch
		// the media between them.
		return this.#mediaAwaitQueue.push(async () => {
			if (this.#isTerminated()) {
				throw new Error('terminated');
			}

			let sdp;

			try {
				sdp = await this.#mediaHandler!.setRemoteDescription(
					'offer',
					request.body
				);
			} catch (error) {
				request.reply(488);

				throw error;
			}

			if (this.#isTerminated()) {
				throw new Error('terminated');
			}

			// The hold is read from the SDP the media handler applied, which
			// may not be the same as the one that arrived.
			this.#updateRemoteHold(sdp, { fromOffer: true });

			try {
				return await this.#createLocalDescription('answer');
			} catch (error) {
				request.reply(500);

				throw error;
			}
		});
	}

	#receiveRefer(request: IncomingRequest): void {
		logger.debug('receiveRefer()');

		if (!request.referTo) {
			logger.debug('no Refer-To header field present in REFER');
			request.reply(400);

			return;
		}

		if (request.referTo.uri.scheme !== SIP) {
			logger.debug('Refer-To header field points to a non-SIP URI scheme');
			request.reply(416);

			return;
		}

		let replaces: string | undefined;

		if (request.referTo.uri.hasHeader('replaces')) {
			replaces = utils.validateReplaces(request.referTo.uri);

			if (replaces === undefined) {
				logger.debug('Refer-To header field carries an unusable Replaces');
				request.reply(400, 'Invalid Replaces in Refer-To');

				return;
			}
		}

		// Reply before the transaction timer expires.
		request.reply(202);

		const notifier = new RTCSession_ReferNotifier({
			id: request.cseq!,
			createRequestSender: this.#createRequestSender,
		});

		// The subscription starts with a 100. The notifier only sends it once
		// it has somewhere to send it.
		notifier.notify(100);

		// Emit 'refer'.
		this.emit('refer', {
			request,
			accept: (options, initCallback) => {
				accept.call(this, options, initCallback);
			},
			reject: () => {
				reject.call(this);
			},
		});

		function accept(
			this: RTCSession,
			options: OutgoingCallOptions,
			initCallback?: InitCallback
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
						event.response.statusCode,
						event.response.reasonPhrase
					);
				}
			});

			// This is an outgoing call, originator of 'accepted' is always 'remote'.
			session.on('accepted', event => {
				if (event.originator === 'remote') {
					notifier.notify(
						event.response.statusCode,
						event.response.reasonPhrase
					);
				}
			});

			session.on('@failed', ({ message, cause }) => {
				if (message) {
					notifier.notify(
						(message as IncomingResponse).statusCode,
						(message as IncomingResponse).reasonPhrase
					);
				} else {
					notifier.notify(487, cause);
				}
			});

			// Consider the Replaces header present in the Refer-To URI.
			if (replaces !== undefined) {
				options.extraHeaders = utils.cloneArray(options.extraHeaders);
				options.extraHeaders.push(`Replaces: ${replaces}`);
			}

			const targetUri = request.referTo!.uri.clone();

			targetUri.clearHeaders();
			session.connect({ ...options, target: targetUri }, initCallback);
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
	 * Answer an out of dialog INVITE that points at a dialog of this call in
	 * its Replaces header field.
	 *
	 * @remarks
	 * - Kept out of `receiveRequest()`. That one is for requests that arrive
	 *   within the dialog.
	 */
	#receiveReplaces(request: IncomingRequest): void {
		logger.debug('receiveReplaces()');

		// RFC 3891 section 3: a dialog that has already terminated is declined.
		// The replacement fails along with the call it points at.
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

			session.initIncoming(request, initCallback);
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

	/**
	 * Send the initial INVITE, once there is an offer to put in it.
	 *
	 * @remarks
	 * - {@link RTCSession.connect} starts this and returns. It does not wait
	 *   for it. The application can still listen for 'connecting'.
	 */
	async #sendInitialRequest(): Promise<void> {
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

		if (this.#isTerminated()) {
			return;
		}

		// TODO: should this be triggered here?
		this.#connecting(this.#request!);

		let sdp;

		try {
			sdp = await this.#mediaAwaitQueue.push(() =>
				this.#createLocalDescription('offer')
			);
		} catch (error) {
			if (this.#isTerminated()) {
				return;
			}

			logger.warn('the initial offer could not be built [error:%o]', error);

			this.#failed({ originator: 'local', cause: Cause.MEDIA_ERROR });

			return;
		}

		if (this.#isCanceled || this.#isTerminated()) {
			return;
		}

		this.#request!.body = sdp;
		this.#status = Status.INVITE_SENT;

		// Emit 'sending' so the app can mangle the body before the request is
		// sent.
		this.emit('sending', {
			request: this.#outgoing,
		});

		requestSender.send();
	}

	#receiveInviteResponse(response: IncomingResponse): void {
		logger.debug('receiveInviteResponse()');

		// Handle 2XX retransmissions and responses from forked requests.
		if (
			this.#dialog &&
			response.statusCode >= 200 &&
			response.statusCode <= 299
		) {
			// If it is a retransmission from the endpoint that established
			// the dialog, send an ACK
			if (
				this.#dialog.id.callId === response.callId &&
				this.#dialog.id.localTag === response.fromTag &&
				this.#dialog.id.remoteTag === response.toTag
			) {
				this.sendRequest(Method.ACK);

				return;
			}

			// If not, send an ACK  and terminate.
			else {
				// The dialog of the fork. The ACK and the BYE below travel
				// within it.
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
			if (response.statusCode >= 100 && response.statusCode < 200) {
				this.#outgoing.cancel(this.#cancelReason);
			} else if (response.statusCode >= 200 && response.statusCode < 299) {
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
			case /^100$/.test(String(response.statusCode)): {
				this.#status = Status.PROVISIONAL_RESPONSE_RECEIVED;

				break;
			}

			case /^1[0-9]{2}$/.test(String(response.statusCode)): {
				// Do nothing with 1xx responses without To tag.
				if (!response.toTag) {
					logger.debug('1xx response received without to tag');

					break;
				}

				// Create Early Dialog if 1XX comes with contact.
				if (response.hasHeader('contact')) {
					if (!this.#createDialog(response, 'UAC', true)) {
						this.#failed({
							originator: 'remote',
							cause: Cause.INTERNAL_ERROR,
							message: response,
						});

						break;
					}
				}

				this.#status = Status.PROVISIONAL_RESPONSE_RECEIVED;

				if (!response.body) {
					this.#progress('remote', response);

					break;
				}

				this.#answered = true;

				void this.#mediaAwaitQueue
					.push(() =>
						this.#mediaHandler!.setRemoteDescription('answer', response.body)
					)
					.then(() => this.#progress('remote', response))
					.catch(() => {});

				break;
			}

			case /^2[0-9]{2}$/.test(String(response.statusCode)): {
				this.#status = Status.CONFIRMED;

				if (!response.body) {
					this.#acceptAndTerminate(response, 400, Cause.MISSING_SDP);
					this.#failed({
						originator: 'remote',
						cause: Cause.BAD_MEDIA_DESCRIPTION,
						message: response,
					});

					break;
				}

				if (!this.#createDialog(response, 'UAC')) {
					this.#failed({
						originator: 'remote',
						cause: Cause.INTERNAL_ERROR,
						message: response,
					});

					break;
				}

				// RFC 3261 section 13.2.1: the first session description that
				// arrives is the answer, and any later one is ignored. A 183
				// carries the same answer as the 200, so taking it twice would
				// disturb a negotiation that is already settled.
				if (this.#answered) {
					this.#handleSessionTimersInIncomingResponse(response);

					this.#accepted('remote', response);
					this.sendRequest(Method.ACK);
					this.#confirmed('local');

					break;
				}

				this.#answered = true;

				void this.#mediaAwaitQueue
					.push(() =>
						this.#mediaHandler!.setRemoteDescription('answer', response.body)
					)
					.then(() => {
						// Handle Session timers.
						this.#handleSessionTimersInIncomingResponse(response);

						this.#accepted('remote', response);
						this.sendRequest(Method.ACK);
						this.#confirmed('local');
					})
					.catch(() => {
						if (this.#isTerminated()) {
							return;
						}

						this.#acceptAndTerminate(response, 488, 'Not Acceptable Here');
						this.#failed({
							originator: 'remote',
							cause: Cause.BAD_MEDIA_DESCRIPTION,
							message: response,
						});
					});

				break;
			}

			default: {
				const cause = utils.sipErrorCause(response.statusCode);

				this.#failed({ originator: 'remote', cause, message: response });
			}
		}
	}

	/**
	 * Re-offer the call in a re-INVITE.
	 *
	 * @returns A promise that resolves once the peer has answered the offer
	 *   and the answer has been applied.
	 *
	 * @throws
	 * - {@link RenegotiationError} if the peer refused the offer, or
	 *   answered with something that could not be applied.
	 * - {@link errors!InvalidStateError} if the call ended while the offer
	 *   was on its way.
	 */
	#sendReinvite(options: ReofferOptions = {}): Promise<void> {
		logger.debug('sendReinvite()');

		return new Promise((resolve, reject) => {
			const extraHeaders = utils.cloneArray(options.extraHeaders);

			let succeeded = false;

			extraHeaders.push(`Contact: ${this.#contact}`);
			extraHeaders.push('Content-Type: application/sdp');

			// Session timers.
			if (this.#sessionTimers.running) {
				extraHeaders.push(
					`Session-Expires: ${this.#sessionTimers.currentExpires};refresher=${this.#sessionTimers.refresher ? 'uac' : 'uas'}`
				);
			}

			const refused = (response?: IncomingResponse): void => {
				// The call may have ended while the offer was being built or
				// answered. Then the re-offer has no one left to fail.
				if (this.#isTerminated()) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				reject(new RenegotiationError(response));
			};

			// The peer took the offer and we cannot use the answer it sent,
			// so the call cannot go on. RFC 3261 section 14.1.
			const unusableAnswer = (response: IncomingResponse): void => {
				if (this.#isTerminated()) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				this.terminate({
					cause: Cause.MEDIA_ERROR,
					statusCode: 500,
					reasonPhrase: 'Media Renegotiation Failed',
				});

				reject(new RenegotiationError(response));
			};

			const answerReceived = (response: IncomingResponse): void => {
				if (this.#status === Status.TERMINATED) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				this.sendRequest(Method.ACK);

				// If it is a 2XX retransmission exit now.
				if (succeeded) {
					return;
				}

				// Handle Session timers.
				this.#handleSessionTimersInIncomingResponse(response);

				// Must have SDP answer.
				if (!response.body) {
					unusableAnswer(response);

					return;
				} else if (
					!response.hasHeader('Content-Type') ||
					response.getHeader('Content-Type')!.toLowerCase() !==
						'application/sdp'
				) {
					unusableAnswer(response);

					return;
				}

				void this.#mediaAwaitQueue
					.push(() =>
						this.#mediaHandler!.setRemoteDescription('answer', response.body)
					)
					.then(applied => {
						// The hold is read from the SDP the media handler
						// applied, which may not be the same as the one that
						// arrived.
						this.#updateRemoteHold(applied, { fromOffer: false });

						resolve();
					})
					.catch(() => {
						unusableAnswer(response);
					});
			};

			void this.#mediaAwaitQueue
				.push(() => this.#createLocalDescription('offer'))
				.then(sdp => {
					const requestSender = this.createRequestSender(Method.INVITE, {
						extraHeaders,
						body: sdp,
					});

					if (!requestSender) {
						reject(new InvalidStateError('the call ended'));

						return;
					}

					requestSender.on('@successresponse', response => {
						answerReceived(response);
						succeeded = true;
					});

					requestSender.on('@errorresponse', response => {
						refused(response);
					});

					// A 491 is offered again once the glare is over, and this
					// one settles with whatever that attempt gets.
					requestSender.on('@requestpending', response => {
						void this.#reoffer(options, response, Method.INVITE).then(
							resolve,
							reject
						);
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
					refused();
				});
		});
	}

	/**
	 * Send a re-offer again once the glare is over.
	 *
	 * @param method - The request that carries it, the one that got the 491.
	 *
	 * @returns A promise that settles with the outcome of the new attempt.
	 *
	 * @remarks
	 * - The SDP is built anew, out of what the media is by then.
	 * - The side that owns the Call-ID waits longer, so that the next pair of
	 *   offers does not collide again. RFC 3261 section 14.1.
	 */
	#reoffer(
		options: ReofferOptions,
		response: IncomingResponse,
		method: typeof Method.INVITE | typeof Method.UPDATE
	): Promise<void> {
		const attempt = (options.attempt ?? 1) + 1;

		if (attempt > REOFFER_ATTEMPTS) {
			logger.warn('the peer keeps offering at the same time as we do');

			return Promise.reject(new RenegotiationError(response));
		}

		// We own the Call-ID if the call is ours.
		const reofferTimeout =
			this.#direction === 'outgoing'
				? REOFFER_OWNER_WAIT_MIN_MS +
					Math.random() *
						(REOFFER_OWNER_WAIT_MAX_MS - REOFFER_OWNER_WAIT_MIN_MS)
				: Math.random() * REOFFER_NON_OWNER_WAIT_MAX_MS;

		logger.debug(
			`491 received, offering again in ${Math.round(reofferTimeout)} ms`
		);

		return new Promise((resolve, reject) => {
			setTimeout(() => {
				if (this.#isTerminated() || !this.#dialog) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				const sending =
					method === Method.INVITE
						? this.#sendReinvite({ ...options, attempt })
						: this.#sendUpdate({ ...options, attempt });

				sending.then(resolve, reject);
			}, reofferTimeout);
		});
	}

	/**
	 * Put the media back as it was after a re-offer the peer refused.
	 *
	 * @param restore - What the media was doing before the re-offer, if the
	 *   re-offer changed it.
	 *
	 * @remarks
	 * - RFC 3261 section 14.1: a re-offer that is refused leaves the call as
	 *   it was, so the offer the peer never answered is dropped.
	 */
	#undoReoffer(restore?: () => Promise<void> | undefined): void {
		void this.#mediaAwaitQueue
			.push(async () => {
				await this.#mediaHandler?.rollback();
				await restore?.();
			})
			.catch(error => {
				logger.warn('the media handler failed to undo [error:%o]', error);
			});
	}

	/**
	 * Send an UPDATE, with an offer of its own if `sdpOffer` is given.
	 *
	 * @returns A promise that resolves once the peer has answered it, and
	 *   the answer, if the UPDATE carried an offer, has been applied.
	 *
	 * @throws
	 * - {@link RenegotiationError} if the peer refused the UPDATE, or
	 *   answered an offer with something that could not be applied.
	 * - {@link errors!InvalidStateError} if the call ended while the UPDATE
	 *   was on its way.
	 */
	#sendUpdate(options: ReofferOptions = {}): Promise<void> {
		logger.debug('sendUpdate()');

		return new Promise((resolve, reject) => {
			const extraHeaders = utils.cloneArray(options.extraHeaders);
			const sdpOffer = options.sdpOffer || false;

			let succeeded = false;

			extraHeaders.push(`Contact: ${this.#contact}`);

			// Session timers.
			if (this.#sessionTimers.running) {
				extraHeaders.push(
					`Session-Expires: ${this.#sessionTimers.currentExpires};refresher=${this.#sessionTimers.refresher ? 'uac' : 'uas'}`
				);
			}

			const refused = (response?: IncomingResponse): void => {
				// The call may have ended while the offer was being built or
				// answered. Then the re-offer has no one left to fail.
				if (this.#isTerminated()) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				reject(new RenegotiationError(response));
			};

			// The peer took the offer and we cannot use the answer it sent,
			// so the call cannot go on. RFC 3261 section 14.1.
			const unusableAnswer = (response: IncomingResponse): void => {
				if (this.#isTerminated()) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				this.terminate({
					cause: Cause.MEDIA_ERROR,
					statusCode: 500,
					reasonPhrase: 'Media Renegotiation Failed',
				});

				reject(new RenegotiationError(response));
			};

			const answerReceived = (response: IncomingResponse): void => {
				if (this.#status === Status.TERMINATED) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				// If it is a 2XX retransmission exit now.
				if (succeeded) {
					return;
				}

				// Handle Session timers.
				this.#handleSessionTimersInIncomingResponse(response);

				// An UPDATE with no offer of ours is answered and done with.
				if (!sdpOffer) {
					resolve();

					return;
				}

				// Must have SDP answer.
				if (!response.body) {
					unusableAnswer(response);

					return;
				} else if (
					!response.hasHeader('Content-Type') ||
					response.getHeader('Content-Type')!.toLowerCase() !==
						'application/sdp'
				) {
					unusableAnswer(response);

					return;
				}

				void this.#mediaAwaitQueue
					.push(() =>
						this.#mediaHandler!.setRemoteDescription('answer', response.body)
					)
					.then(applied => {
						// The hold is read from the SDP the media handler
						// applied, which may not be the same as the one that
						// arrived.
						this.#updateRemoteHold(applied, { fromOffer: false });

						resolve();
					})
					.catch(() => {
						unusableAnswer(response);
					});
			};

			/**
			 * Wire the sender of the UPDATE and send it.
			 */
			const send = (body?: string): void => {
				const requestSender = this.createRequestSender(Method.UPDATE, {
					extraHeaders,
					body,
				});

				if (!requestSender) {
					reject(new InvalidStateError('the call ended'));

					return;
				}

				requestSender.on('@successresponse', response => {
					answerReceived(response);
					succeeded = true;
				});

				requestSender.on('@errorresponse', response => {
					refused(response);
				});

				// A 491 is offered again once the glare is over, and this one
				// settles with whatever that attempt gets.
				requestSender.on('@requestpending', response => {
					void this.#reoffer(options, response, Method.UPDATE).then(
						resolve,
						reject
					);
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
			};

			if (!sdpOffer) {
				send();

				return;
			}

			extraHeaders.push('Content-Type: application/sdp');

			void this.#mediaAwaitQueue
				.push(() => this.#createLocalDescription('offer'))
				.then(send)
				.catch(() => {
					refused();
				});
		});
	}

	#acceptAndTerminate(
		response: IncomingResponse,
		statusCode?: number,
		reasonPhrase?: string
	): void {
		logger.debug('acceptAndTerminate()');

		const extraHeaders = [];

		if (statusCode) {
			reasonPhrase = reasonPhrase || REASON_PHRASE[statusCode] || '';
			extraHeaders.push(
				`Reason: SIP ;cause=${statusCode}; text="${reasonPhrase}"`
			);
		}

		// NOTE: Nothing is reported if the dialog cannot be created. Whoever
		// is ending the call this way reports the failure itself.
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
	 * Read the hold state from a remote SDP and report the change.
	 *
	 * @param fromOffer - True if the SDP is an offer of the peer. False if
	 *   it is the answer to an offer of ours.
	 *
	 * @remarks
	 * - An answer can only resume the call, never hold it. A peer that wants
	 *   to hold us must send an offer. A smaller direction in an answer is
	 *   the result of the negotiation, not a request of the peer.
	 */
	/**
	 * Mute or unmute the given kinds.
	 *
	 * @remarks
	 * - On an incoming call that is not answered yet there is no media. The
	 *   mute is kept and applied later, so the call starts muted.
	 */
	#setMuted(kinds: MediaKinds, muted: boolean): void {
		if (this.#mediaHandler) {
			if (muted) {
				this.#mediaHandler.mute(kinds);
			} else {
				this.#mediaHandler.unmute(kinds);
			}

			return;
		}

		if (kinds.audio) {
			this.#startMuted.audio = muted;
		}

		if (kinds.video) {
			this.#startMuted.video = muted;
		}
	}

	#updateRemoteHold(sdp: string, { fromOffer }: { fromOffer: boolean }): void {
		const holding = isHold(readDirections(sdp));

		if (holding === this.#remoteHold || (holding && !fromOffer)) {
			return;
		}

		this.#remoteHold = holding;

		if (holding) {
			this.#onhold('remote');
		} else {
			this.#onunhold('remote');
		}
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
			request.sessionExpires &&
			request.sessionExpires >= MIN_SESSION_EXPIRES_SEC
		) {
			this.#sessionTimers.currentExpires = request.sessionExpires;
			sessionExpiresRefresher = request.sessionExpiresRefresher || 'uas';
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
			response.sessionExpires &&
			response.sessionExpires >= MIN_SESSION_EXPIRES_SEC
		) {
			this.#sessionTimers.currentExpires = response.sessionExpires;
			sessionExpiresRefresher = response.sessionExpiresRefresher || 'uac';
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
					void this.#sendUpdate();
				} else {
					void this.#sendReinvite();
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
					statusCode: 408,
					reasonPhrase: 'Session Timer Expired',
				});
			}, expires! * 1100);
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

		this.emit('progress', { originator, response } as ProgressEvent);
	}

	#accepted(originator: 'local'): void;

	#accepted(originator: 'remote', response: IncomingResponse): void;

	#accepted(originator: 'local' | 'remote', response?: IncomingResponse): void {
		logger.debug('session accepted');

		this.#startTime = new Date();

		this.emit('accepted', { originator, response } as AcceptedEvent);
	}

	#confirmed(originator: 'local'): void;

	#confirmed(originator: 'remote', ack: IncomingRequest): void;

	#confirmed(originator: 'local' | 'remote', ack?: IncomingRequest): void {
		logger.debug('session confirmed');

		this.#isConfirmed = true;

		this.emit('confirmed', { originator, ack } as ConfirmedEvent);
	}

	#ended(event: EndEvent): void {
		logger.debug('session ended');

		this.#endTime = new Date();

		this.#close();

		this.emit('ended', event);
	}

	#failed(event: EndEvent): void {
		logger.debug('session failed');

		// Emit private '@failed' event first.

		this.emit('@failed', event);

		this.#close();

		this.emit('failed', event);
	}

	#onhold(originator: Originator): void {
		logger.debug('session onhold');

		this.emit('hold', {
			originator,
		});
	}

	#onunhold(originator: Originator): void {
		logger.debug('session onunhold');

		this.emit('unhold', {
			originator,
		});
	}

	#onmute({ audio, video }: MediaKinds): void {
		logger.debug('session onmute');

		this.emit('muted', {
			audio,
			video,
		});
	}

	#onunmute({ audio, video }: MediaKinds): void {
		logger.debug('session onunmute');

		this.emit('unmuted', {
			audio,
			video,
		});
	}
}

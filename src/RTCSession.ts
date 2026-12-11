import { EventEmitter } from 'events';
import * as sdp_transform from 'sdp-transform';

import * as JsSIP_C from './Constants';
import type { Direction, Originator } from './Constants';
import { Dialog, Status as DialogStatus } from './Dialog';
import type { DialogSendRequestOptions, DialogType } from './Dialog';
import * as Exceptions from './Exceptions';
import { Logger } from './Logger';
import { RequestSender } from './RequestSender';
import {
	DTMF as RTCSession_DTMF,
	C as DTMF_C,
	type SendDTMFOptions,
} from './RTCSession/DTMF';
import { Info as RTCSession_Info } from './RTCSession/Info';
import { ReferNotifier as RTCSession_ReferNotifier } from './RTCSession/ReferNotifier';
import {
	ReferSubscriber as RTCSession_ReferSubscriber,
	type SendReferOptions,
} from './RTCSession/ReferSubscriber';
import * as SIPMessage from './SIPMessage';
import type {
	IncomingRequest,
	IncomingResponse,
	OutgoingRequest,
} from './SIPMessage';
import * as Timers from './Timers';
import * as Transactions from './Transactions';
import type { CallOptions, RTCSessionEvent, UA } from './UA';
import * as Utils from './Utils';
import { NameAddrHeader } from './NameAddrHeader';
import { URI } from './URI';

const logger = new Logger('RTCSession');

/**
 * How far along a session is.
 */
export enum Status {
	NULL = 0,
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
 * The session states.
 *
 * @remarks
 * - {@link Status} holds the same values under shorter names, and is what
 *   the session itself is typed with. For internal use.
 *
 * @internal
 */
export const C = {
	// RTCSession states.
	STATUS_NULL: Status.NULL,
	STATUS_INVITE_SENT: Status.INVITE_SENT,
	STATUS_1XX_RECEIVED: Status.PROVISIONAL_RESPONSE_RECEIVED,
	STATUS_INVITE_RECEIVED: Status.INVITE_RECEIVED,
	STATUS_WAITING_FOR_ANSWER: Status.WAITING_FOR_ANSWER,
	STATUS_ANSWERED: Status.ANSWERED,
	STATUS_WAITING_FOR_ACK: Status.WAITING_FOR_ACK,
	STATUS_CANCELED: Status.CANCELED,
	STATUS_TERMINATED: Status.TERMINATED,
	STATUS_CONFIRMED: Status.CONFIRMED,
};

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
	mediaConstraints?: MediaStreamConstraints;
	mediaStream?: MediaStream;
	pcConfig?: RTCConfiguration;
	rtcConstraints?: object;
	rtcAnswerConstraints?: RTCOfferOptions;
	rtcOfferConstraints?: RTCOfferOptions;
	sessionTimersExpires?: number;
};

/**
 * Options accepted when turning an incoming call down.
 */
export type RejectOptions = ExtraHeaders & {
	status_code?: number;
	reason_phrase?: string;
};

/**
 * Options accepted by `terminate()`.
 */
export type TerminateOptions = RejectOptions & {
	body?: string;
	cause?: JsSIP_C.causes | string;
};

/**
 * Options accepted by `refer()`.
 */
export type ReferOptions = ExtraHeaders & {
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
	local: boolean;
	remote: boolean;
};

/**
 * Options accepted by `sendDTMF()`.
 */
export type DTMFOptions = ExtraHeaders & {
	duration?: number;
	interToneGap?: number;
	transportType?: JsSIP_C.DTMF_TRANSPORT;
	/**
	 * Set by `sendDTMF()` on each tone it hands over, so that a tone that
	 * fails stops the ones still queued.
	 *
	 * @internal
	 */
	eventHandlers?: SendDTMFOptions['eventHandlers'];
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
	rtcOfferConstraints?: RTCOfferOptions;
};

/**
 * The media kinds an operation applies to.
 */
export type MediaStreamTypes = {
	audio?: boolean;
	video?: boolean;
};

/**
 * Reported once the peer connection exists, before it is used.
 */
export type PeerConnectionEvent = {
	peerconnection: RTCPeerConnectionDeprecated;
};

/**
 * Reported while the call is being set up.
 */
export type ConnectingEvent = {
	request: IncomingRequest | OutgoingRequest;
};

/**
 * Reported just before the initial INVITE goes out.
 */
export type SendingEvent = {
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
			originator: 'local';
			response: null;
	  }
	| {
			originator: 'remote';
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
			originator: 'local';
			response: null;
	  }
	| {
			originator: 'remote';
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
			originator: 'local';
			ack: null;
	  }
	| {
			originator: 'remote';
			ack: IncomingRequest;
	  };

/**
 * Reported when the call is over, whether it was ever established.
 */
export type EndEvent = {
	originator: Originator;
	/**
	 * The message that ended the call, `null` when nothing on the wire did.
	 */
	message: IncomingRequest | IncomingResponse | null;
	cause: JsSIP_C.causes | string;
};

/**
 * Reported for a tone sent or received within the call.
 */
export type DTMFEvent = {
	originator: Originator;
	dtmf: RTCSession_DTMF;
	request: IncomingRequest | OutgoingRequest | null;
};

/**
 * Reported for an INFO sent or received within the call.
 */
export type InfoEvent = {
	originator: Originator;
	info: RTCSession_Info;
	request: IncomingRequest | OutgoingRequest | undefined;
};

/**
 * Reported when either end puts the call on hold, or takes it off.
 */
export type HoldEvent = {
	originator: Originator;
};

/**
 * Reported for a re-INVITE or an UPDATE the peer sent. Answering it can be
 * held back by keeping `callback`, or refused through `reject`.
 */
export type ReInviteEvent = {
	request: IncomingRequest;
	callback?: VoidFunction;
	reject: (options?: RejectOptions) => void;
};

/**
 * Reported when the peer asks for the call to be transferred.
 */
export type ReferEvent = {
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
	originator: Originator;
	type: string;
	sdp: string;
};

/**
 * Reported for each ICE candidate gathered. Calling `ready` stops the
 * gathering and sends the description built so far.
 */
export type IceCandidateEvent = {
	candidate: RTCIceCandidate;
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
	eventHandlers?: {
		succeeded?: (response?: IncomingResponse) => void;
		failed?: (response?: IncomingResponse) => void;
	} | null;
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
	peerconnection: [event: PeerConnectionEvent];
	connecting: [event: ConnectingEvent];
	sending: [event: SendingEvent];
	progress: [event: ProgressEvent];
	accepted: [event: AcceptedEvent];
	confirmed: [event: ConfirmedEvent];
	ended: [event: EndEvent];
	failed: [event: EndEvent];
	newDTMF: [event: DTMFEvent];
	newInfo: [event: InfoEvent];
	hold: [event: HoldEvent];
	unhold: [event: HoldEvent];
	muted: [event: MediaStreamTypes];
	unmuted: [event: MediaStreamTypes];
	reinvite: [event: ReInviteEvent];
	update: [event: ReInviteEvent];
	refer: [event: ReferEvent];
	replaces: [event: ReplacesEvent];
	sdp: [event: SDPEvent];
	icecandidate: [event: IceCandidateEvent];
	getusermediafailed: [error: unknown];
	'peerconnection:createofferfailed': [error: unknown];
	'peerconnection:createanswerfailed': [error: unknown];
	'peerconnection:setlocaldescriptionfailed': [error: unknown];
	'peerconnection:setremotedescriptionfailed': [error: unknown];
	/**
	 * Emitted just before `failed`, so that the transfer machinery can
	 * report the outcome before the application is told.
	 *
	 * @internal
	 */
	_failed: [event: EndEvent];
};

/**
 * The listeners the application registers through the `eventHandlers` option
 * of `UA.call()`.
 */
export type RTCSessionEventHandlers = {
	[K in keyof RTCSessionEventMap]: (...args: RTCSessionEventMap[K]) => void;
};

export class RTCSession extends EventEmitter<RTCSessionEventMap> {
	/**
	 * {@link C}, reachable without the instance.
	 *
	 * @internal
	 */
	static get C(): typeof C {
		return C;
	}

	/**
	 * The UA the session belongs to.
	 *
	 * @internal
	 */
	readonly ua: UA;

	#id: string | null;
	#status: Status;
	#dialog: Dialog | null;
	#earlyDialogs: Record<string, Dialog>;
	#contact: string | null;
	#from_tag: string | null;
	#to_tag: string | null;
	#connection: RTCPeerConnectionDeprecated | null;
	#connectionPromiseQueue: Promise<unknown>;
	#request: IncomingRequest | OutgoingRequest | null;
	#is_canceled: boolean;
	#cancel_reason: string;
	#is_confirmed: boolean;
	#late_sdp: boolean;
	#rtcOfferConstraints: RTCOfferOptions | null;
	#rtcAnswerConstraints: RTCOfferOptions | null;
	#localMediaStream: MediaStream | null;
	#localMediaStreamLocallyGenerated: boolean;
	#rtcReady: boolean;
	#iceReady: boolean;

	#timers: {
		ackTimer: ReturnType<typeof setTimeout> | null;
		expiresTimer: ReturnType<typeof setTimeout> | null;
		invite2xxTimer: ReturnType<typeof setTimeout> | null;
		userNoAnswerTimer: ReturnType<typeof setTimeout> | null;
	};

	#direction: SessionDirection | null;
	#local_identity: NameAddrHeader | null;
	#remote_identity: NameAddrHeader | null;
	#start_time: Date | null;
	#end_time: Date | null;
	#tones: string | null;

	#audioMuted: boolean;
	#videoMuted: boolean;
	#localHold: boolean;
	#remoteHold: boolean;

	#sessionTimers: {
		enabled: boolean;
		refreshMethod: string;
		defaultExpires: number;
		currentExpires: number | null;
		running: boolean;
		refresher: boolean;
		timer: ReturnType<typeof setTimeout> | null;
	};

	#referSubscribers: Record<number, RTCSession_ReferSubscriber>;
	#data: unknown;

	constructor(ua: UA) {
		logger.debug('new');

		super();

		this.#id = null;
		this.ua = ua;
		this.#status = Status.NULL;
		this.#dialog = null;
		this.#earlyDialogs = {};
		this.#contact = null;
		this.#from_tag = null;
		this.#to_tag = null;

		// The RTCPeerConnection instance (public attribute).
		this.#connection = null;

		// Prevent races on serial PeerConnction operations.
		this.#connectionPromiseQueue = Promise.resolve();

		// Incoming/Outgoing request being currently processed.
		this.#request = null;

		// Cancel state for initial outgoing request.
		this.#is_canceled = false;
		this.#cancel_reason = '';

		// RTCSession confirmation flag.
		this.#is_confirmed = false;

		// Is late SDP being negotiated.
		this.#late_sdp = false;

		// Default rtcOfferConstraints and rtcAnswerConstrainsts (passed in connect() or answer()).
		this.#rtcOfferConstraints = null;
		this.#rtcAnswerConstraints = null;

		// Local MediaStream.
		this.#localMediaStream = null;
		this.#localMediaStreamLocallyGenerated = false;

		// Flag to indicate PeerConnection ready for new actions.
		this.#rtcReady = true;

		// Flag to indicate ICE candidate gathering is finished even if iceGatheringState is not yet 'complete'.
		this.#iceReady = false;

		// SIP Timers.
		this.#timers = {
			ackTimer: null,
			expiresTimer: null,
			invite2xxTimer: null,
			userNoAnswerTimer: null,
		};

		// Session info.
		this.#direction = null;
		this.#local_identity = null;
		this.#remote_identity = null;
		this.#start_time = null;
		this.#end_time = null;
		this.#tones = null;

		// Mute/Hold state.
		this.#audioMuted = false;
		this.#videoMuted = false;
		this.#localHold = false;
		this.#remoteHold = false;

		// Session Timers (RFC 4028).
		this.#sessionTimers = {
			enabled: this.ua.configuration.session_timers,
			refreshMethod: this.ua.configuration.session_timers_refresh_method,
			defaultExpires: JsSIP_C.SESSION_EXPIRES,
			currentExpires: null,
			running: false,
			refresher: false,
			timer: null, // A setTimeout.
		};

		// Map of ReferSubscriber instances indexed by the REFER's CSeq number.
		this.#referSubscribers = {};

		// Custom session empty object for high level use.
		this.#data = {};
	}

	/**
	 * User API
	 */

	/**
	 * {@link C}.
	 *
	 * @internal
	 */
	get C(): typeof C {
		return C;
	}

	// Expose session failed/ended causes as a property of the RTCSession instance.
	get causes(): typeof JsSIP_C.causes {
		return JsSIP_C.causes;
	}

	get id(): string | null {
		return this.#id;
	}

	get connection(): RTCPeerConnectionDeprecated | null {
		return this.#connection;
	}

	get contact(): string | null {
		return this.#contact;
	}

	get direction(): SessionDirection | null {
		return this.#direction;
	}

	get local_identity(): NameAddrHeader | null {
		return this.#local_identity;
	}

	get remote_identity(): NameAddrHeader | null {
		return this.#remote_identity;
	}

	get start_time(): Date | null {
		return this.#start_time;
	}

	get end_time(): Date | null {
		return this.#end_time;
	}

	get data(): unknown {
		return this.#data;
	}

	set data(data: unknown) {
		this.#data = data;
	}

	get status(): Status {
		return this.#status;
	}

	isInProgress(): boolean {
		switch (this.#status) {
			case Status.NULL:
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

	isMuted(): MediaStreamTypes {
		return {
			audio: this.#audioMuted,
			video: this.#videoMuted,
		};
	}

	isOnHold(): OnHoldResult {
		return {
			local: this.#localHold,
			remote: this.#remoteHold,
		};
	}

	connect(
		target: string | URI,
		options: CallOptions = {},
		initCallback?: InitCallback
	): void {
		logger.debug('connect()');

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
		const rtcOfferConstraints = options.rtcOfferConstraints || null;

		this.#rtcOfferConstraints = rtcOfferConstraints;
		this.#rtcAnswerConstraints = options.rtcAnswerConstraints || null;

		this.#data = options.data || this.#data;

		// Check target.
		if (target === undefined) {
			throw new TypeError('Not enough arguments');
		}

		// Check Session Status.
		if (this.#status !== Status.NULL) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

		// Check WebRTC support.

		if (!window.RTCPeerConnection) {
			throw new Exceptions.NotSupportedError('WebRTC not supported');
		}

		// Check target validity.
		const target_uri = this.ua.normalizeTarget(target);

		if (!target_uri) {
			throw new TypeError(`Invalid target: ${originalTarget}`);
		}

		// Session Timers.
		if (this.#sessionTimers.enabled) {
			if (Utils.isDecimal(options.sessionTimersExpires)) {
				if (options.sessionTimersExpires! >= JsSIP_C.MIN_SESSION_EXPIRES) {
					this.#sessionTimers.defaultExpires = options.sessionTimersExpires!;
				} else {
					this.#sessionTimers.defaultExpires = JsSIP_C.SESSION_EXPIRES;
				}
			}
		}

		// Set event handlers. The map pairs each name with the listener of
		// that event, which the loop cannot express on its own.
		const emitter = this as unknown as EventEmitter;

		for (const [event, handler] of Object.entries(eventHandlers)) {
			emitter.on(event, handler as unknown as (...args: unknown[]) => void);
		}

		// Session parameter initialization.
		this.#from_tag = Utils.newTag();

		// Set anonymous property.
		const anonymous = options.anonymous || false;

		const requestParams: SIPMessage.OutgoingRequestParams = {
			from_tag: this.#from_tag,
		};

		this.#contact = this.ua.contact.toString({
			anonymous,
			outbound: true,
		});

		if (anonymous) {
			requestParams.from_display_name = 'Anonymous';
			requestParams.from_uri = new URI('sip', 'anonymous', 'anonymous.invalid');

			extraHeaders.push(
				`P-Preferred-Identity: ${this.ua.configuration.uri.toString()}`
			);
			extraHeaders.push('Privacy: id');
		} else if (options.fromUserName) {
			requestParams.from_uri = new URI(
				'sip',
				options.fromUserName,
				this.ua.configuration.uri.host
			);

			extraHeaders.push(
				`P-Preferred-Identity: ${this.ua.configuration.uri.toString()}`
			);
		}

		if (options.fromDisplayName) {
			requestParams.from_display_name = options.fromDisplayName;
		}

		extraHeaders.push(`Contact: ${this.#contact}`);
		extraHeaders.push('Content-Type: application/sdp');
		if (this.#sessionTimers.enabled) {
			extraHeaders.push(
				`Session-Expires: ${this.#sessionTimers.defaultExpires}${this.ua.configuration.session_timers_force_refresher ? ';refresher=uac' : ''}`
			);
		}

		this.#request = new SIPMessage.InitialOutgoingInviteRequest(
			target_uri,
			this.ua,
			requestParams,
			extraHeaders
		);

		this.#id = `${this.#request.call_id}${this.#from_tag}`;

		// Create a new RTCPeerConnection instance.
		this.#createRTCConnection(pcConfig, rtcConstraints);

		// Set internal properties.
		this.#direction = 'outgoing';
		this.#local_identity = this.#request.from;
		this.#remote_identity = this.#request.to;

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

		// Session parameter initialization.
		this.#status = Status.INVITE_RECEIVED;
		this.#from_tag = request.from_tag ?? null;
		this.#id = `${request.call_id}${this.#from_tag}`;
		this.#request = request;
		this.#contact = this.ua.contact.toString();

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
			this.#late_sdp = false;
		} else {
			this.#late_sdp = true;
		}

		this.#status = Status.WAITING_FOR_ANSWER;

		// Set userNoAnswerTimer.
		this.#timers.userNoAnswerTimer = setTimeout(() => {
			request.reply(408);
			this.#failed('local', null, JsSIP_C.causes.NO_ANSWER);
		}, this.ua.configuration.no_answer_timeout);

		// Set expiresTimer
		// RFC3261 13.3.1
		if (expires) {
			this.#timers.expiresTimer = setTimeout(() => {
				if (this.#status === Status.WAITING_FOR_ANSWER) {
					request.reply(487);
					this.#failed('system', null, JsSIP_C.causes.EXPIRES);
				}
			}, expires);
		}

		// Set internal properties.
		this.#direction = 'incoming';
		this.#local_identity = request.to;
		this.#remote_identity = request.from;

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

		const request = this.#incoming;
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const mediaConstraints = Utils.cloneObject(options.mediaConstraints);
		const mediaStream = options.mediaStream || null;
		const pcConfig = Utils.cloneObject(options.pcConfig, { iceServers: [] });
		const rtcConstraints = options.rtcConstraints || null;
		const rtcAnswerConstraints = options.rtcAnswerConstraints || null;
		const rtcOfferConstraints = Utils.cloneObject(options.rtcOfferConstraints);

		let tracks;
		let peerHasAudioLine = false;
		let peerHasVideoLine = false;
		let peerOffersFullAudio = false;
		let peerOffersFullVideo = false;

		this.#rtcAnswerConstraints = rtcAnswerConstraints;
		this.#rtcOfferConstraints = options.rtcOfferConstraints || null;

		this.#data = options.data || this.#data;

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

		// Session Timers.
		if (this.#sessionTimers.enabled) {
			if (Utils.isDecimal(options.sessionTimersExpires)) {
				if (options.sessionTimersExpires! >= JsSIP_C.MIN_SESSION_EXPIRES) {
					this.#sessionTimers.defaultExpires = options.sessionTimersExpires!;
				} else {
					this.#sessionTimers.defaultExpires = JsSIP_C.SESSION_EXPIRES;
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

		clearTimeout(this.#timers.userNoAnswerTimer ?? undefined);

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
							this.#failed(
								'local',
								null,
								JsSIP_C.causes.USER_DENIED_MEDIA_ACCESS
							);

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

				this.#localMediaStream = stream ?? null;
				if (stream) {
					stream.getTracks().forEach(track => {
						this.#connection!.addTrack(track, stream);
					});
				}
			})
			// Set remote description.
			.then(() => {
				if (this.#late_sdp) {
					return;
				}

				const e: SDPEvent = {
					originator: 'remote',
					type: 'offer',
					sdp: request.body,
				};

				logger.debug('emit "sdp"');
				this.emit('sdp', e);

				const offer = new RTCSessionDescription({ type: 'offer', sdp: e.sdp });

				this.#connectionPromiseQueue = this.#connectionPromiseQueue
					.then(() => this.#connection!.setRemoteDescription(offer))
					.catch(error => {
						request.reply(488);

						this.#failed('system', null, JsSIP_C.causes.WEBRTC_ERROR);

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

				if (!this.#late_sdp) {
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
						this.#failed('system', null, JsSIP_C.causes.CONNECTION_ERROR);
					}
				);
			})
			.catch(error => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				logger.warn(`answer() failed: ${error.message}`);

				this.#failed('system', error.message, JsSIP_C.causes.INTERNAL_ERROR);
			});
	}

	/**
	 * Terminate the call.
	 */
	terminate(options: TerminateOptions = {}): void {
		logger.debug('terminate()');

		const cause = options.cause || JsSIP_C.causes.BYE;
		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const body = options.body;

		let cancel_reason;
		let status_code = options.status_code;
		let reason_phrase = options.reason_phrase;

		// Check Session Status.
		if (this.#status === Status.TERMINATED) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

		switch (this.#status) {
			// - UAC -
			case Status.NULL:
			case Status.INVITE_SENT:
			case Status.PROVISIONAL_RESPONSE_RECEIVED: {
				logger.debug('canceling session');

				if (status_code && (status_code < 200 || status_code >= 700)) {
					throw new TypeError(`Invalid status_code: ${status_code}`);
				} else if (status_code) {
					reason_phrase =
						reason_phrase || JsSIP_C.REASON_PHRASE[status_code] || '';
					cancel_reason = `SIP ;cause=${status_code} ;text="${reason_phrase}"`;
				}

				// Check Session Status.
				if (
					this.#status === Status.NULL ||
					this.#status === Status.INVITE_SENT
				) {
					this.#is_canceled = true;
					this.#cancel_reason = cancel_reason ?? '';
				} else if (this.#status === Status.PROVISIONAL_RESPONSE_RECEIVED) {
					this.#outgoing.cancel(cancel_reason);
				}

				this.#status = Status.CANCELED;

				this.#failed('local', null, JsSIP_C.causes.CANCELED);
				break;
			}

			// - UAS -
			case Status.WAITING_FOR_ANSWER:
			case Status.ANSWERED: {
				logger.debug('rejecting session');

				status_code = status_code || 480;

				if (status_code < 300 || status_code >= 700) {
					throw new TypeError(`Invalid status_code: ${status_code}`);
				}

				this.#incoming.reply(status_code, reason_phrase, extraHeaders, body);
				this.#failed('local', null, JsSIP_C.causes.REJECTED);
				break;
			}

			case Status.WAITING_FOR_ACK:
			case Status.CONFIRMED: {
				logger.debug('terminating session');

				reason_phrase =
					options.reason_phrase || JsSIP_C.REASON_PHRASE[status_code!] || '';

				if (status_code && (status_code < 200 || status_code >= 700)) {
					throw new TypeError(`Invalid status_code: ${status_code}`);
				} else if (status_code) {
					extraHeaders.push(
						`Reason: SIP ;cause=${status_code}; text="${reason_phrase}"`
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
					// Save the dialog for later restoration.
					const dialog = this.#dialog!;

					// Send the BYE as soon as the ACK is received...
					this.receiveRequest = ({ method }) => {
						if (method === JsSIP_C.ACK) {
							this.sendRequest(JsSIP_C.BYE, {
								extraHeaders,
								body,
							});
							dialog.terminate();
						}
					};

					// .., or when the INVITE transaction times out
					this.#incoming.server_transaction!.on('stateChanged', () => {
						if (
							this.#incoming.server_transaction!.state ===
							Transactions.Status.TERMINATED
						) {
							this.sendRequest(JsSIP_C.BYE, {
								extraHeaders,
								body,
							});
							dialog.terminate();
						}
					});

					this.#ended('local', null, cause);

					// Restore the dialog into 'this' in order to be able to send the in-dialog BYE :-).
					this.#dialog = dialog;

					// Restore the dialog into 'ua' so the ACK can reach 'this' session.
					this.ua.newDialog(dialog);
				} else {
					this.sendRequest(JsSIP_C.BYE, {
						extraHeaders,
						body,
					});

					this.#ended('local', null, cause);
				}
			}
		}
	}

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
		if (
			!tones ||
			typeof tones !== 'string' ||
			!tones.match(/^[0-9A-DR#*,]+$/i)
		) {
			throw new TypeError(`Invalid tones: ${tones}`);
		}

		// Check duration.
		if (duration && !Utils.isDecimal(duration)) {
			throw new TypeError(`Invalid tone duration: ${duration}`);
		} else if (!duration) {
			duration = DTMF_C.DEFAULT_DURATION;
		} else if (duration < DTMF_C.MIN_DURATION) {
			logger.debug(
				`"duration" value is lower than the minimum allowed, setting it to ${DTMF_C.MIN_DURATION} milliseconds`
			);
			duration = DTMF_C.MIN_DURATION;
		} else if (duration > DTMF_C.MAX_DURATION) {
			logger.debug(
				`"duration" value is greater than the maximum allowed, setting it to ${DTMF_C.MAX_DURATION} milliseconds`
			);
			duration = DTMF_C.MAX_DURATION;
		} else {
			duration = Math.abs(duration);
		}
		options.duration = duration;

		// Check interToneGap.
		if (interToneGap && !Utils.isDecimal(interToneGap)) {
			throw new TypeError(`Invalid interToneGap: ${interToneGap}`);
		} else if (!interToneGap) {
			interToneGap = DTMF_C.DEFAULT_INTER_TONE_GAP;
		} else if (interToneGap < DTMF_C.MIN_INTER_TONE_GAP) {
			logger.debug(
				`"interToneGap" value is lower than the minimum allowed, setting it to ${DTMF_C.MIN_INTER_TONE_GAP} milliseconds`
			);
			interToneGap = DTMF_C.MIN_INTER_TONE_GAP;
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

			if (this.#status === Status.TERMINATED || !this.#tones) {
				// Stop sending DTMF.
				this.#tones = null;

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
				const dtmf = new RTCSession_DTMF(this);

				options.eventHandlers = {
					onFailed: () => {
						this.#tones = null;
					},
				};
				dtmf.send(tone!, options);
				timeout = duration! + interToneGap!;
			}

			// Set timeout for the next tone.
			setTimeout(_sendDTMF.bind(this), timeout);
		}
	}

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

		const info = new RTCSession_Info(this);

		info.send(contentType, body, options);
	}

	/**
	 * Mute local audio and/or video.
	 *
	 * @throws
	 * - {@link Exceptions.InvalidStateError} if the peer connection does not
	 *   exist yet (for example, on an incoming call before `answer()`).
	 *   `isMuted()` is left unchanged.
	 */
	mute(options: MediaStreamTypes = { audio: true, video: false }): void {
		logger.debug('mute()');

		if ((options.audio || options.video) && !this.#connection) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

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
	 * Unmute local audio and/or video.
	 *
	 * @throws
	 * - {@link Exceptions.InvalidStateError} if the peer connection does not
	 *   exist yet (for example, on an incoming call before `answer()`).
	 *   `isMuted()` is left unchanged.
	 */
	unmute(options: MediaStreamTypes = { audio: true, video: true }): void {
		logger.debug('unmute()');

		if ((options.audio || options.video) && !this.#connection) {
			throw new Exceptions.InvalidStateError(this.#status);
		}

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
	 * Put the call on local hold.
	 *
	 * @returns `false` without changing `isOnHold()` if the session is not
	 *   answered yet (not in `WAITING_FOR_ACK` or `CONFIRMED`), is already on
	 *   local hold, or is not ready to re-offer.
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

		const eventHandlers = {
			succeeded: () => {
				if (done) {
					done();
				}
			},
			failed: () => {
				this.terminate({
					cause: JsSIP_C.causes.WEBRTC_ERROR,
					status_code: 500,
					reason_phrase: 'Hold Failed',
				});
			},
		};

		if (options.useUpdate) {
			this.#sendUpdate({
				sdpOffer: true,
				eventHandlers,
				extraHeaders: options.extraHeaders,
			});
		} else {
			this.#sendReinvite({
				eventHandlers,
				extraHeaders: options.extraHeaders,
			});
		}

		return true;
	}

	/**
	 * Take the call off local hold.
	 *
	 * @returns `false` without changing `isOnHold()` if the session is not
	 *   answered yet (not in `WAITING_FOR_ACK` or `CONFIRMED`), is not on local
	 *   hold, or is not ready to re-offer.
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

		const eventHandlers = {
			succeeded: () => {
				if (done) {
					done();
				}
			},
			failed: () => {
				this.terminate({
					cause: JsSIP_C.causes.WEBRTC_ERROR,
					status_code: 500,
					reason_phrase: 'Unhold Failed',
				});
			},
		};

		if (options.useUpdate) {
			this.#sendUpdate({
				sdpOffer: true,
				eventHandlers,
				extraHeaders: options.extraHeaders,
			});
		} else {
			this.#sendReinvite({
				eventHandlers,
				extraHeaders: options.extraHeaders,
			});
		}

		return true;
	}

	renegotiate(options: RenegotiateOptions = {}, done?: VoidFunction): boolean {
		logger.debug('renegotiate()');

		const rtcOfferConstraints = options.rtcOfferConstraints || null;

		if (
			this.#status !== Status.WAITING_FOR_ACK &&
			this.#status !== Status.CONFIRMED
		) {
			return false;
		}

		if (!this.isReadyToReOffer()) {
			return false;
		}

		const eventHandlers = {
			succeeded: () => {
				if (done) {
					done();
				}
			},
			failed: () => {
				this.terminate({
					cause: JsSIP_C.causes.WEBRTC_ERROR,
					status_code: 500,
					reason_phrase: 'Media Renegotiation Failed',
				});
			},
		};

		this.#setLocalMediaStatus();

		if (options.useUpdate) {
			this.#sendUpdate({
				sdpOffer: true,
				eventHandlers,
				rtcOfferConstraints,
				extraHeaders: options.extraHeaders,
			});
		} else {
			this.#sendReinvite({
				eventHandlers,
				rtcOfferConstraints,
				extraHeaders: options.extraHeaders,
			});
		}

		return true;
	}

	/**
	 * Refer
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
		const target_uri = this.ua.normalizeTarget(target);

		if (!target_uri) {
			throw new TypeError(`Invalid target: ${originalTarget}`);
		}

		const referSubscriber = new RTCSession_ReferSubscriber(this);

		referSubscriber.sendRefer(target_uri, options);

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
	 * Send a generic in-dialog Request
	 */
	sendRequest(
		method: string,
		options?: DialogSendRequestOptions
	): OutgoingRequest | undefined {
		logger.debug('sendRequest()');

		if (this.#dialog) {
			return this.#dialog.sendRequest(method, options);
		} else {
			const dialogsArray = Object.values(this.#earlyDialogs);

			if (dialogsArray.length > 0) {
				return dialogsArray[0]!.sendRequest(method, options);
			}

			logger.warn('sendRequest() | no valid early dialog found');

			return;
		}
	}

	/**
	 * In dialog Request Reception
	 */
	receiveRequest(request: IncomingRequest): void {
		logger.debug('receiveRequest()');

		if (request.method === JsSIP_C.CANCEL) {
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
				this.#failed('remote', request, JsSIP_C.causes.CANCELED);
			}
		} else {
			// Requests arriving here are in-dialog requests.
			switch (request.method) {
				case JsSIP_C.ACK: {
					if (this.#status !== Status.WAITING_FOR_ACK) {
						return;
					}

					// Update signaling status.
					this.#status = Status.CONFIRMED;

					clearTimeout(this.#timers.ackTimer ?? undefined);
					clearTimeout(this.#timers.invite2xxTimer ?? undefined);

					if (this.#late_sdp) {
						if (!request.body) {
							this.terminate({
								cause: JsSIP_C.causes.MISSING_SDP,
								status_code: 400,
							});
							break;
						}

						const e: SDPEvent = {
							originator: 'remote',
							type: 'answer',
							sdp: request.body,
						};

						logger.debug('emit "sdp"');
						this.emit('sdp', e);

						const answer = new RTCSessionDescription({
							type: 'answer',
							sdp: e.sdp,
						});

						this.#connectionPromiseQueue = this.#connectionPromiseQueue
							.then(() => this.#connection!.setRemoteDescription(answer))
							.then(() => {
								if (!this.#is_confirmed) {
									this.#confirmed('remote', request);
								}
							})
							.catch(error => {
								this.terminate({
									cause: JsSIP_C.causes.BAD_MEDIA_DESCRIPTION,
									status_code: 488,
								});

								logger.warn(
									'emit "peerconnection:setremotedescriptionfailed" [error:%o]',
									error
								);
								this.emit('peerconnection:setremotedescriptionfailed', error);
							});
					} else if (!this.#is_confirmed) {
						this.#confirmed('remote', request);
					}

					break;
				}
				case JsSIP_C.BYE: {
					if (
						this.#status === Status.CONFIRMED ||
						this.#status === Status.WAITING_FOR_ACK
					) {
						request.reply(200);
						this.#ended('remote', request, JsSIP_C.causes.BYE);
					} else if (
						this.#status === Status.INVITE_RECEIVED ||
						this.#status === Status.WAITING_FOR_ANSWER
					) {
						request.reply(200);
						this.#incoming.reply(487, 'BYE Received');
						this.#ended('remote', request, JsSIP_C.causes.BYE);
					} else {
						request.reply(403, 'Wrong Status');
					}
					break;
				}
				case JsSIP_C.INVITE: {
					if (this.#status === Status.CONFIRMED) {
						if (request.hasHeader('replaces')) {
							this.#receiveReplaces(request);
						} else {
							this.#receiveReinvite(request);
						}
					} else {
						request.reply(403, 'Wrong Status');
					}
					break;
				}
				case JsSIP_C.INFO: {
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
							new RTCSession_DTMF(this).init_incoming(request);
						} else if (contentType !== undefined) {
							new RTCSession_Info(this).init_incoming(request);
						} else {
							request.reply(415);
						}
					} else {
						request.reply(403, 'Wrong Status');
					}
					break;
				}
				case JsSIP_C.UPDATE: {
					if (this.#status === Status.CONFIRMED) {
						this.#receiveUpdate(request);
					} else {
						request.reply(403, 'Wrong Status');
					}
					break;
				}
				case JsSIP_C.REFER: {
					if (this.#status === Status.CONFIRMED) {
						this.#receiveRefer(request);
					} else {
						request.reply(403, 'Wrong Status');
					}
					break;
				}
				case JsSIP_C.NOTIFY: {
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
	 * Session Callbacks
	 */

	onTransportError(): void {
		logger.warn('onTransportError()');

		if (this.#status !== Status.TERMINATED) {
			this.terminate({
				status_code: 500,
				reason_phrase: JsSIP_C.causes.CONNECTION_ERROR,
				cause: JsSIP_C.causes.CONNECTION_ERROR,
			});
		}
	}

	onRequestTimeout(): void {
		logger.warn('onRequestTimeout()');

		if (this.#status !== Status.TERMINATED) {
			this.terminate({
				status_code: 408,
				reason_phrase: JsSIP_C.causes.REQUEST_TIMEOUT,
				cause: JsSIP_C.causes.REQUEST_TIMEOUT,
			});
		}
	}

	onDialogError(): void {
		logger.warn('onDialogError()');

		if (this.#status !== Status.TERMINATED) {
			this.terminate({
				status_code: 500,
				reason_phrase: JsSIP_C.causes.DIALOG_ERROR,
				cause: JsSIP_C.causes.DIALOG_ERROR,
			});
		}
	}

	// Called from DTMF handler.
	newDTMF(data: DTMFEvent): void {
		logger.debug('newDTMF()');

		this.emit('newDTMF', data);
	}

	// Called from Info handler.
	newInfo(data: InfoEvent): void {
		logger.debug('newInfo()');

		this.emit('newInfo', data);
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
		return this.#dialog;
	}

	/**
	 * The INVITE that set the call up, whichever way it went.
	 *
	 * @internal
	 */
	get request(): IncomingRequest | OutgoingRequest | null {
		return this.#request;
	}

	/**
	 * Tag of the From header field of that INVITE.
	 *
	 * @internal
	 */
	get from_tag(): string | null {
		return this.#from_tag;
	}

	/**
	 * Tag of its To header field.
	 *
	 * @internal
	 */
	get to_tag(): string | null {
		return this.#to_tag;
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
	get #outgoing(): SIPMessage.InitialOutgoingInviteRequest {
		return this.#request as SIPMessage.InitialOutgoingInviteRequest;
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
			clearTimeout(timer ?? undefined);
		}

		// Clear Session Timers.
		clearTimeout(this.#sessionTimers.timer ?? undefined);

		// Terminate confirmed dialog.
		if (this.#dialog) {
			this.#dialog.terminate();
			this.#dialog = null;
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

		this.ua.destroyRTCSession(this);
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

				clearTimeout(this.#timers.invite2xxTimer ?? undefined);
				this.sendRequest(JsSIP_C.BYE);
				this.#ended('remote', null, JsSIP_C.causes.NO_ACK);
			}
		}, Timers.TIMER_H);
	}

	#createRTCConnection(
		pcConfig: RTCConfiguration,
		rtcConstraints: object | null
	): void {
		// The second argument is the legacy constraints form, which the
		// current typings no longer carry.
		this.#connection = new (RTCPeerConnection as unknown as new (
			config?: RTCConfiguration,
			constraints?: object | null
		) => RTCPeerConnectionDeprecated)(pcConfig, rtcConstraints);

		this.#connection.addEventListener('iceconnectionstatechange', () => {
			const state = this.#connection!.iceConnectionState;

			// TODO: Do more with different states.
			if (state === 'failed') {
				this.terminate({
					cause: JsSIP_C.causes.RTP_TIMEOUT,
					status_code: 408,
					reason_phrase: JsSIP_C.causes.RTP_TIMEOUT,
				});
			}
		});

		logger.debug('emit "peerconnection"');

		this.emit('peerconnection', {
			peerconnection: this.#connection,
		});
	}

	#createLocalDescription(
		type: 'offer' | 'answer',
		constraints: RTCOfferOptions | null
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

						logger.debug('emit "sdp"');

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

							logger.debug('emit "sdp"');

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

	/**
	 * Dialog Management
	 */
	#createDialog(
		message: SIPMessage.IncomingMessage,
		type: DialogType,
		early?: boolean
	): boolean {
		const local_tag = type === 'UAS' ? message.to_tag : message.from_tag;
		const remote_tag = type === 'UAS' ? message.from_tag : message.to_tag;
		const id = `${message.call_id}${local_tag}${remote_tag}`;

		let early_dialog = this.#earlyDialogs[id];

		// Early Dialog.
		if (early) {
			if (early_dialog) {
				return true;
			} else {
				try {
					early_dialog = Dialog.Create(this, message, type, DialogStatus.EARLY);
				} catch {
					this.#failed(
						'remote',
						message as IncomingRequest | IncomingResponse,
						JsSIP_C.causes.INTERNAL_ERROR
					);

					return false;
				}

				// Dialog has been successfully created.
				this.#earlyDialogs[id] = early_dialog;

				return true;
			}
		}

		// Confirmed Dialog.
		else {
			this.#from_tag = message.from_tag ?? null;
			this.#to_tag = message.to_tag ?? null;

			// In case the dialog is in _early_ state, update it.
			if (early_dialog) {
				early_dialog.update(message, type);
				this.#dialog = early_dialog;
				delete this.#earlyDialogs[id];

				return true;
			}

			// Otherwise, create a _confirmed_ dialog.
			let dialog;

			try {
				dialog = Dialog.Create(this, message, type);
			} catch {
				this.#failed(
					'remote',
					message as IncomingRequest | IncomingResponse,
					JsSIP_C.causes.INTERNAL_ERROR
				);

				return false;
			}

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

			const status_code = options.status_code || 403;
			const reason_phrase = options.reason_phrase || '';
			const extraHeaders = Utils.cloneArray(options.extraHeaders);

			if (this.#status !== Status.CONFIRMED) {
				return false;
			}

			if (status_code < 300 || status_code >= 700) {
				throw new TypeError(`Invalid status_code: ${status_code}`);
			}

			request.reply(status_code, reason_phrase, extraHeaders);
		}

		// Emit 'reinvite'.
		this.emit('reinvite', data);

		if (rejected) {
			return;
		}

		this.#late_sdp = false;

		// Request without SDP.
		if (!request.body) {
			this.#late_sdp = true;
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

			if (this.#late_sdp) {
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

	/**
	 * In dialog UPDATE Reception
	 */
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

			const status_code = options.status_code || 403;
			const reason_phrase = options.reason_phrase || '';
			const extraHeaders = Utils.cloneArray(options.extraHeaders);

			if (this.#status !== Status.CONFIRMED) {
				return false;
			}

			if (status_code < 300 || status_code >= 700) {
				throw new TypeError(`Invalid status_code: ${status_code}`);
			}

			request.reply(status_code, reason_phrase, extraHeaders);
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

		logger.debug('emit "sdp"');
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

	/**
	 * In dialog Refer Reception
	 */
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

		const notifier = new RTCSession_ReferNotifier(this, request.cseq!);

		logger.debug('emit "refer"');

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

			const session = new RTCSession(this.ua);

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

			session.on('_failed', ({ message, cause }) => {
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

			const target_uri = request.refer_to!.uri.clone();

			target_uri.clearHeaders();
			session.connect(target_uri, options, initCallback);
		}

		function reject(this: RTCSession): void {
			notifier.notify(603);
		}
	}

	/**
	 * In dialog Notify Reception
	 */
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

				if (request.event.params?.['id']) {
					id = Number(request.event.params['id']);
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
	 * INVITE with Replaces Reception
	 */
	#receiveReplaces(request: IncomingRequest): void {
		logger.debug('receiveReplaces()');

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

			const session = new RTCSession(this.ua);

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

	/**
	 * Initial Request Sender
	 */
	#sendInitialRequest(
		mediaConstraints: MediaStreamConstraints,
		rtcOfferConstraints: RTCOfferOptions | null,
		mediaStream: MediaStream | null
	): void {
		const request_sender = new RequestSender(this.ua, this.#outgoing, {
			onRequestTimeout: () => {
				this.onRequestTimeout();
			},
			onTransportError: () => {
				this.onTransportError();
			},
			// Update the request on authentication.
			onAuthenticated: request => {
				this.#request = request;
			},
			onReceiveResponse: response => {
				this.#receiveInviteResponse(response);
			},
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

							this.#failed(
								'local',
								null,
								JsSIP_C.causes.USER_DENIED_MEDIA_ACCESS
							);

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

				this.#localMediaStream = stream ?? null;

				if (stream) {
					stream.getTracks().forEach(track => {
						this.#connection!.addTrack(track, stream);
					});
				}

				// TODO: should this be triggered here?
				this.#connecting(this.#request!);

				return this.#createLocalDescription('offer', rtcOfferConstraints).catch(
					error => {
						this.#failed('local', null, JsSIP_C.causes.WEBRTC_ERROR);

						throw error;
					}
				);
			})
			.then(desc => {
				if (this.#is_canceled || this.#status === Status.TERMINATED) {
					throw new Error('terminated');
				}

				this.#request!.body = desc;
				this.#status = Status.INVITE_SENT;

				logger.debug('emit "sending" [request:%o]', this.#request);

				// Emit 'sending' so the app can mangle the body before the request is sent.
				this.emit('sending', {
					request: this.#outgoing,
				});

				request_sender.send();
			})
			.catch(error => {
				if (this.#status === Status.TERMINATED) {
					return;
				}

				logger.warn(error);
			});
	}

	/**
	 * Get DTMF RTCRtpSender.
	 */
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

	/**
	 * Reception of Response for Initial INVITE
	 */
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
				this.sendRequest(JsSIP_C.ACK);

				return;
			}

			// If not, send an ACK  and terminate.
			else {
				try {
					Dialog.Create(this, response, 'UAC');
				} catch {
					return;
				}

				this.sendRequest(JsSIP_C.ACK);
				this.sendRequest(JsSIP_C.BYE);

				return;
			}
		}

		// Proceed to cancellation if the user requested.
		if (this.#is_canceled) {
			if (response.status_code >= 100 && response.status_code < 200) {
				this.#outgoing.cancel(this.#cancel_reason);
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

				logger.debug('emit "sdp"');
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
					this.#acceptAndTerminate(response, 400, JsSIP_C.causes.MISSING_SDP);
					this.#failed(
						'remote',
						response,
						JsSIP_C.causes.BAD_MEDIA_DESCRIPTION
					);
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

				logger.debug('emit "sdp"');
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
									this.#failed('local', response, JsSIP_C.causes.WEBRTC_ERROR);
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
								this.sendRequest(JsSIP_C.ACK);
								this.#confirmed('local');
							})
							.catch(error => {
								this.#acceptAndTerminate(response, 488, 'Not Acceptable Here');
								this.#failed(
									'remote',
									response,
									JsSIP_C.causes.BAD_MEDIA_DESCRIPTION
								);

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

	/**
	 * Send Re-INVITE
	 */
	#sendReinvite(options: ReofferOptions = {}): void {
		logger.debug('sendReinvite()');

		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const eventHandlers = Utils.cloneObject(options.eventHandlers);
		const rtcOfferConstraints =
			options.rtcOfferConstraints || this.#rtcOfferConstraints || null;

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

				logger.debug('emit "sdp"');
				this.emit('sdp', e);

				this.sendRequest(JsSIP_C.INVITE, {
					extraHeaders,
					body: sdp,
					eventHandlers: {
						onSuccessResponse: response => {
							onSucceeded.call(this, response);
							succeeded = true;
						},
						onErrorResponse: response => {
							onFailed.call(this, response);
						},
						onTransportError: () => {
							this.onTransportError(); // Do nothing because session ends.
						},
						onRequestTimeout: () => {
							this.onRequestTimeout(); // Do nothing because session ends.
						},
						onDialogError: () => {
							this.onDialogError(); // Do nothing because session ends.
						},
					},
				});
			})
			.catch(() => {
				onFailed.call(this);
			});

		function onSucceeded(this: RTCSession, response: IncomingResponse): void {
			if (this.#status === Status.TERMINATED) {
				return;
			}

			this.sendRequest(JsSIP_C.ACK);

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

			logger.debug('emit "sdp"');
			this.emit('sdp', e);

			const answer = new RTCSessionDescription({ type: 'answer', sdp: e.sdp });

			this.#connectionPromiseQueue = this.#connectionPromiseQueue
				.then(() => this.#connection!.setRemoteDescription(answer))
				.then(() => {
					if (eventHandlers.succeeded) {
						eventHandlers.succeeded(response);
					}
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
			if (eventHandlers.failed) {
				eventHandlers.failed(response);
			}
		}
	}

	/**
	 * Send UPDATE
	 */
	#sendUpdate(options: ReofferOptions = {}): void {
		logger.debug('sendUpdate()');

		const extraHeaders = Utils.cloneArray(options.extraHeaders);
		const eventHandlers = Utils.cloneObject(options.eventHandlers);
		const rtcOfferConstraints =
			options.rtcOfferConstraints || this.#rtcOfferConstraints || null;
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

					logger.debug('emit "sdp"');
					this.emit('sdp', e);

					this.sendRequest(JsSIP_C.UPDATE, {
						extraHeaders,
						body: sdp,
						eventHandlers: {
							onSuccessResponse: response => {
								onSucceeded.call(this, response);
								succeeded = true;
							},
							onErrorResponse: response => {
								onFailed.call(this, response);
							},
							onTransportError: () => {
								this.onTransportError(); // Do nothing because session ends.
							},
							onRequestTimeout: () => {
								this.onRequestTimeout(); // Do nothing because session ends.
							},
							onDialogError: () => {
								this.onDialogError(); // Do nothing because session ends.
							},
						},
					});
				})
				.catch(() => {
					onFailed.call(this);
				});
		}

		// No SDP.
		else {
			this.sendRequest(JsSIP_C.UPDATE, {
				extraHeaders,
				eventHandlers: {
					onSuccessResponse: response => {
						onSucceeded.call(this, response);
					},
					onErrorResponse: response => {
						onFailed.call(this, response);
					},
					onTransportError: () => {
						this.onTransportError(); // Do nothing because session ends.
					},
					onRequestTimeout: () => {
						this.onRequestTimeout(); // Do nothing because session ends.
					},
					onDialogError: () => {
						this.onDialogError(); // Do nothing because session ends.
					},
				},
			});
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

				logger.debug('emit "sdp"');
				this.emit('sdp', e);

				const answer = new RTCSessionDescription({
					type: 'answer',
					sdp: e.sdp,
				});

				this.#connectionPromiseQueue = this.#connectionPromiseQueue
					.then(() => this.#connection!.setRemoteDescription(answer))
					.then(() => {
						if (eventHandlers.succeeded) {
							eventHandlers.succeeded(response);
						}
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
			else if (eventHandlers.succeeded) {
				eventHandlers.succeeded(response);
			}
		}

		function onFailed(this: RTCSession, response?: IncomingResponse): void {
			if (eventHandlers.failed) {
				eventHandlers.failed(response);
			}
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
			this.sendRequest(JsSIP_C.ACK);
			this.sendRequest(JsSIP_C.BYE, {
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

		let session_expires_refresher;

		if (
			request.session_expires &&
			request.session_expires >= JsSIP_C.MIN_SESSION_EXPIRES
		) {
			this.#sessionTimers.currentExpires = request.session_expires;
			session_expires_refresher = request.session_expires_refresher || 'uas';
		} else {
			this.#sessionTimers.currentExpires = this.#sessionTimers.defaultExpires;
			session_expires_refresher = 'uas';
		}

		responseExtraHeaders.push(
			`Session-Expires: ${this.#sessionTimers.currentExpires};refresher=${session_expires_refresher}`
		);

		this.#sessionTimers.refresher = session_expires_refresher === 'uas';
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

		let session_expires_refresher;

		if (
			response.session_expires &&
			response.session_expires >= JsSIP_C.MIN_SESSION_EXPIRES
		) {
			this.#sessionTimers.currentExpires = response.session_expires;
			session_expires_refresher = response.session_expires_refresher || 'uac';
		} else {
			this.#sessionTimers.currentExpires = this.#sessionTimers.defaultExpires;
			session_expires_refresher = 'uac';
		}

		this.#sessionTimers.refresher = session_expires_refresher === 'uac';
		this.#runSessionTimer();
	}

	#runSessionTimer(): void {
		const expires = this.#sessionTimers.currentExpires;

		this.#sessionTimers.running = true;

		clearTimeout(this.#sessionTimers.timer ?? undefined);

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

				if (this.#sessionTimers.refreshMethod === JsSIP_C.UPDATE) {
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
					cause: JsSIP_C.causes.REQUEST_TIMEOUT,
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

		this.ua.newRTCSession(this, {
			originator,
			session: this,
			request,
		} as RTCSessionEvent);
	}

	#connecting(request: IncomingRequest | OutgoingRequest): void {
		logger.debug('session connecting');

		logger.debug('emit "connecting"');

		this.emit('connecting', {
			request,
		});
	}

	#progress(originator: 'local'): void;
	#progress(originator: 'remote', response: IncomingResponse): void;
	#progress(originator: 'local' | 'remote', response?: IncomingResponse): void {
		logger.debug('session progress');

		logger.debug('emit "progress"');

		this.emit('progress', {
			originator,
			response: response ?? null,
		} as ProgressEvent);
	}

	#accepted(originator: 'local'): void;
	#accepted(originator: 'remote', response: IncomingResponse): void;
	#accepted(originator: 'local' | 'remote', response?: IncomingResponse): void {
		logger.debug('session accepted');

		this.#start_time = new Date();

		logger.debug('emit "accepted"');

		this.emit('accepted', {
			originator,
			response: response ?? null,
		} as AcceptedEvent);
	}

	#confirmed(originator: 'local'): void;
	#confirmed(originator: 'remote', ack: IncomingRequest): void;
	#confirmed(originator: 'local' | 'remote', ack?: IncomingRequest): void {
		logger.debug('session confirmed');

		this.#is_confirmed = true;

		logger.debug('emit "confirmed"');

		this.emit('confirmed', {
			originator,
			ack: ack ?? null,
		} as ConfirmedEvent);
	}

	#ended(
		originator: Originator,
		message: IncomingRequest | IncomingResponse | null,
		cause: JsSIP_C.causes | string
	): void {
		logger.debug('session ended');

		this.#end_time = new Date();

		this.#close();

		logger.debug('emit "ended"');

		this.emit('ended', {
			originator,
			message: message || null,
			cause,
		});
	}

	#failed(
		originator: Originator,
		message: IncomingRequest | IncomingResponse | null,
		cause: JsSIP_C.causes | string
	): void {
		logger.debug('session failed');

		// Emit private '_failed' event first.
		logger.debug('emit "_failed"');

		this.emit('_failed', {
			originator,
			message: message || null,
			cause,
		});

		this.#close();

		logger.debug('emit "failed"');

		this.emit('failed', {
			originator,
			message: message || null,
			cause,
		});
	}

	#onhold(originator: Originator): void {
		logger.debug('session onhold');

		this.#setLocalMediaStatus();

		logger.debug('emit "hold"');

		this.emit('hold', {
			originator,
		});
	}

	#onunhold(originator: Originator): void {
		logger.debug('session onunhold');

		this.#setLocalMediaStatus();

		logger.debug('emit "unhold"');

		this.emit('unhold', {
			originator,
		});
	}

	#onmute({ audio, video }: MediaStreamTypes): void {
		logger.debug('session onmute');

		this.#setLocalMediaStatus();

		logger.debug('emit "muted"');

		this.emit('muted', {
			audio,
			video,
		});
	}

	#onunmute({ audio, video }: MediaStreamTypes): void {
		logger.debug('session onunmute');

		this.#setLocalMediaStatus();

		logger.debug('emit "unmuted"');

		this.emit('unmuted', {
			audio,
			video,
		});
	}
}

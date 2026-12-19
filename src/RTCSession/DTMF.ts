/**
 * DTMF tones carried in SIP INFO requests.
 *
 * @module RTCSession/DTMF
 */

import type { Direction, Originator } from '../common.js';
import { Method } from '../constants.js';
import type { CreateRequestSender } from '../Dialog/RequestSender.js';
import { EnhancedEventEmitter } from '../enhancedEvents.js';
import { Logger } from '../Logger.js';
import type { IncomingRequest, IncomingResponse } from '../SIPMessage.js';
import { cloneArray } from '../utils.js';

const logger = new Logger('RTCSession:DTMF');

/**
 * A single tone: a digit, `A` to `D`, `R` for a hook flash, `#` or `*`.
 */
const TONE_REGEXP = /^[0-9A-DR#*]$/;

/**
 * Shortest tone sent.
 */
export const MIN_DURATION_MS = 70;

/**
 * Longest tone sent.
 */
export const MAX_DURATION_MS = 6000;

/**
 * Tone duration when none is given.
 */
export const DEFAULT_DURATION_MS = 100;

/**
 * Shortest gap left between tones.
 */
export const MIN_INTER_TONE_GAP_MS = 50;

/**
 * Gap left between tones when none is given.
 */
export const DEFAULT_INTER_TONE_GAP_MS = 500;

/**
 * Reported when the INFO carrying the tone got a final response.
 */
export type DTMFEvent = {
	/**
	 * Always `remote`, since the response the event reports is the peer's.
	 */
	originator: Originator;
	/**
	 * The final response the INFO got.
	 */
	response: IncomingResponse;
};

/**
 * What a tone reports about itself as soon as it has a direction, so that
 * the session can report it in turn.
 *
 * @internal
 */
export type NewDTMFData = {
	/**
	 * Which side sent the tone.
	 */
	originator: Originator;
	/**
	 * The INFO request carrying the tone.
	 */
	request?: IncomingRequest;
};

/**
 * The events a {@link DTMF} emits.
 */
export type DTMFEvents = {
	/**
	 * The INFO carrying the tone got a positive final response.
	 */
	succeeded: [event: DTMFEvent];
	/**
	 * The INFO carrying the tone got no positive final response.
	 */
	failed: [event: DTMFEvent];
	// Private events.
	/**
	 * @internal
	 */
	'@newdtmf': [data: NewDTMFData];
	/**
	 * @internal
	 */
	'@transporterror': [];
	/**
	 * @internal
	 */
	'@requesttimeout': [];
	/**
	 * @internal
	 */
	'@dialogerror': [];
};

/**
 * Options accepted by `send()`.
 */
export type SendDTMFOptions = {
	/**
	 * The tone to send, one of `0` to `9`, `A` to `D`, `R`, `#` and `*`.
	 */
	tone: string | number;
	/**
	 * Whole `Name: value` header field lines to add to the INFO.
	 */
	extraHeaders?: string[];
	/**
	 * How long (in milliseconds) the tone lasts, announced in the body.
	 *
	 * @remarks
	 * - Clamped by `RTCSession` to between {@link MIN_DURATION_MS} and
	 *   {@link MAX_DURATION_MS}.
	 */
	duration?: number;
};

/**
 * Sends and receives a DTMF tone within a session, carried in an INFO
 * request with an `application/dtmf-relay` body.
 *
 * @remarks
 * - Applications get one from the session's `newDTMF` event, and send one
 *   with `RTCSession.sendDTMF()`.
 * - This is the `INFO` transport of
 *   {@link RTCSession.DTMF_TRANSPORT}. The `RFC2833` one travels in the media
 *   stream instead and never reaches this class.
 *
 * @example
 * ```ts
 * session.on('newDTMF', ({ dtmf }) => console.log(dtmf.tone));
 * ```
 */
export class DTMF extends EnhancedEventEmitter<DTMFEvents> {
	readonly #createRequestSender: CreateRequestSender;
	#direction?: Direction;
	#tone?: string;
	#duration?: number;
	#request?: IncomingRequest;

	/**
	 * @remarks
	 * - Built by the `RTCSession`. The application must not build one.
	 *
	 * @internal
	 */
	constructor({
		createRequestSender,
	}: {
		createRequestSender: CreateRequestSender;
	}) {
		super();

		this.#createRequestSender = createRequestSender;
	}

	/**
	 * Whether the tone was sent or received.
	 */
	get direction(): Direction | undefined {
		return this.#direction;
	}

	/**
	 * The tone itself, one of `0` to `9`, `A` to `D`, `R`, `#` or `*`.
	 */
	get tone(): string | undefined {
		return this.#tone;
	}

	/**
	 * How long (in milliseconds) the tone lasts.
	 */
	get duration(): number | undefined {
		return this.#duration;
	}

	/**
	 * Send the given tone within the session.
	 *
	 * @throws
	 * - `TypeError` if `tone` is not given, is not a string or a number, or is
	 *   not one of the accepted tones.
	 *
	 * @remarks
	 * - Called by the `RTCSession`. Applications send tones through its
	 *   `sendDTMF()` instead.
	 *
	 * @internal
	 */
	send(options: SendDTMFOptions): void {
		let tone = options.tone;

		if (tone === undefined) {
			throw new TypeError('Not enough arguments');
		}

		this.#direction = 'outgoing';

		const extraHeaders = cloneArray(options.extraHeaders);

		// Check tone type.
		if (typeof tone === 'string') {
			tone = tone.toUpperCase();
		} else if (typeof tone === 'number') {
			tone = tone.toString();
		} else {
			throw new TypeError(`Invalid tone: ${String(tone)}`);
		}

		// Check tone value.
		if (!TONE_REGEXP.test(tone)) {
			throw new TypeError(`Invalid tone: ${tone}`);
		} else {
			this.#tone = tone;
		}

		// Duration is checked/corrected in RTCSession.
		this.#duration = options.duration;

		extraHeaders.push('Content-Type: application/dtmf-relay');

		let body = `Signal=${this.#tone}\r\n`;

		body += `Duration=${this.#duration}`;

		const requestSender = this.#createRequestSender(Method.INFO, {
			extraHeaders,
			body,
		});

		if (!requestSender) {
			logger.warn('send() | no dialog to send the tone within');

			return;
		}

		this.emit('@newdtmf', { originator: 'local', request: this.#request });

		requestSender.on('@successresponse', response => {
			this.emit('succeeded', {
				originator: 'remote',
				response,
			});
		});

		requestSender.on('@errorresponse', response => {
			this.emit('failed', {
				originator: 'remote',
				response,
			});
		});

		requestSender.on('@requesttimeout', () => {
			this.emit('@requesttimeout');
		});

		requestSender.on('@transporterror', () => {
			this.emit('@transporterror');
		});

		requestSender.on('@dialogerror', () => {
			this.emit('@dialogerror');
		});

		requestSender.send();
	}

	/**
	 * Take over a received INFO request carrying a tone, answering it with a
	 * 200.
	 *
	 * @remarks
	 * - A request whose body carries no recognizable tone is discarded, so no
	 *   event is reported for it.
	 *
	 * @internal
	 */
	initIncoming(request: IncomingRequest): void {
		const regTone = /^(Signal\s*?=\s*?)([0-9A-D#*]{1})(\s)?.*/;
		const regDuration = /^(Duration\s?=\s?)([0-9]{1,4})(\s)?.*/;

		this.#direction = 'incoming';
		this.#request = request;

		request.reply(200);

		if (request.body) {
			const body = request.body.split('\n');

			if (body.length >= 1) {
				if (regTone.test(body[0]!)) {
					this.#tone = body[0]!.replace(regTone, '$2');
				}
			}

			if (body.length >= 2) {
				if (regDuration.test(body[1]!)) {
					this.#duration = parseInt(body[1]!.replace(regDuration, '$2'), 10);
				}
			}
		}

		if (!this.#duration) {
			this.#duration = DEFAULT_DURATION_MS;
		}

		if (!this.#tone) {
			logger.debug('invalid INFO DTMF received, discarded');
		} else {
			this.emit('@newdtmf', { originator: 'remote', request });
		}
	}
}

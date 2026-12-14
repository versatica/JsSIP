/**
 * DTMF tones carried in SIP INFO requests.
 *
 * @module RTCSession/DTMF
 */

import { type Direction, Method, type Originator } from '../Constants';
import type { DialogSendRequestOptions } from '../Dialog';
import { EnhancedEventEmitter } from '../enhancedEvents';
import { InvalidStateError } from '../Exceptions';
import { Logger } from '../Logger';
import { Status } from '../RTCSession';
import type { IncomingRequest, IncomingResponse } from '../SIPMessage';
import * as Utils from '../Utils';

const logger = new Logger('RTCSession:DTMF');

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
 * The events a {@link DTMF} emits.
 */
export type DTMFEventMap = {
	/**
	 * The INFO carrying the tone got a positive final response.
	 */
	succeeded: (event: DTMFEvent) => void;
	/**
	 * The INFO carrying the tone got no positive final response.
	 */
	failed: (event: DTMFEvent) => void;
};

/**
 * Callbacks the `RTCSession` gives a tone it sends.
 *
 * @internal
 */
export type DTMFEventHandlers = {
	onFailed?: () => void;
};

/**
 * Options accepted by `send()`.
 */
export type SendDTMFOptions = {
	/**
	 * Whole `Name: value` header field lines to add to the INFO.
	 */
	extraHeaders?: string[] | null;
	/**
	 * How long (in milliseconds) the tone lasts, announced in the body.
	 *
	 * @remarks
	 * - Clamped by `RTCSession` to between {@link MIN_DURATION_MS} and
	 *   {@link MAX_DURATION_MS}.
	 */
	duration?: number;
	/**
	 * @internal
	 */
	eventHandlers?: DTMFEventHandlers | null;
};

/**
 * The `RTCSession` surface a tone depends on.
 *
 * TODO: Replace with `import type { RTCSession } from '../RTCSession'` once
 * `RTCSession` is ported to TypeScript.
 *
 * @internal
 */
export interface DTMFSession {
	readonly status: Status;

	sendRequest(method: string, options?: DialogSendRequestOptions): void;
	newDTMF(data: {
		originator: Originator;
		dtmf: DTMF;
		request: IncomingRequest | null;
	}): void;
	onTransportError(): void;
	onRequestTimeout(): void;
	onDialogError(): void;
}

/**
 * Sends and receives a DTMF tone within a session, carried in an INFO
 * request with an `application/dtmf-relay` body.
 *
 * @remarks
 * - Applications get one from the session's `newDTMF` event, and send one
 *   with `RTCSession.sendDTMF()`.
 * - This is the `INFO` transport of
 *   {@link Constants.DTMF_TRANSPORT}. The `RFC2833` one travels in the media
 *   stream instead and never reaches this class.
 *
 * @example
 * ```ts
 * session.on('newDTMF', ({ dtmf }) => console.log(dtmf.tone));
 * ```
 */
export class DTMF extends EnhancedEventEmitter {
	#session: DTMFSession;
	#direction?: Direction;
	#tone?: string;
	#duration?: number;
	#request?: IncomingRequest;
	/**
	 * Callbacks given by the `RTCSession` that is sending a string of tones.
	 *
	 * @internal
	 */
	eventHandlers: DTMFEventHandlers = {};

	/**
	 * @param session - The call the tone belongs to.
	 *
	 * @internal
	 */
	constructor(session: DTMFSession) {
		super();

		this.#session = session;
	}

	/**
	 * Whether the tone was sent or received.
	 */
	get direction(): Direction | null {
		return this.#direction ?? null;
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
	 * - {@link InvalidStateError} if the session is neither confirmed, waiting
	 *   for the ACK, nor in early state.
	 *
	 * @remarks
	 * - Called by the `RTCSession`. Applications send tones through its
	 *   `sendDTMF()` instead.
	 *
	 * @internal
	 */
	send(tone: string | number, options: SendDTMFOptions = {}): void {
		if (tone === undefined) {
			throw new TypeError('Not enough arguments');
		}

		this.#direction = 'outgoing';

		// Check RTCSession Status.
		if (
			this.#session.status !== Status.CONFIRMED &&
			this.#session.status !== Status.WAITING_FOR_ACK &&
			this.#session.status !== Status.PROVISIONAL_RESPONSE_RECEIVED
		) {
			throw new InvalidStateError(this.#session.status);
		}

		const extraHeaders = Utils.cloneArray(options.extraHeaders);

		this.eventHandlers = Utils.cloneObject(options.eventHandlers);

		// Check tone type.
		if (typeof tone === 'string') {
			tone = tone.toUpperCase();
		} else if (typeof tone === 'number') {
			tone = tone.toString();
		} else {
			throw new TypeError(`Invalid tone: ${String(tone)}`);
		}

		// Check tone value.
		if (!tone.match(/^[0-9A-DR#*]$/)) {
			throw new TypeError(`Invalid tone: ${tone}`);
		} else {
			this.#tone = tone;
		}

		// Duration is checked/corrected in RTCSession.
		this.#duration = options.duration;

		extraHeaders.push('Content-Type: application/dtmf-relay');

		let body = `Signal=${this.#tone}\r\n`;

		body += `Duration=${this.#duration}`;

		this.#session.newDTMF({
			originator: 'local',
			dtmf: this,
			request: this.#request ?? null,
		});

		this.#session.sendRequest(Method.INFO, {
			extraHeaders,
			eventHandlers: {
				onSuccessResponse: response => {
					this.emit('succeeded', {
						originator: 'remote',
						response,
					});
				},
				onErrorResponse: response => {
					if (this.eventHandlers.onFailed) {
						this.eventHandlers.onFailed();
					}

					this.emit('failed', {
						originator: 'remote',
						response,
					});
				},
				onRequestTimeout: () => {
					this.#session.onRequestTimeout();
				},
				onTransportError: () => {
					this.#session.onTransportError();
				},
				onDialogError: () => {
					this.#session.onDialogError();
				},
			},
			body,
		});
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
	init_incoming(request: IncomingRequest): void {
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
			this.#session.newDTMF({
				originator: 'remote',
				dtmf: this,
				request,
			});
		}
	}
}

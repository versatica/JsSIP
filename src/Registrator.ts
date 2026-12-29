/**
 * The REGISTER side of the UA.
 *
 * @module Registrator
 */

import { Cause } from './common.js';
import { Method } from './constants.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { Logger } from './Logger.js';
import { RequestSender } from './RequestSender.js';
import { type IncomingResponse, OutgoingRequest } from './SIPMessage.js';
import type { UACore } from './UACore.js';
import { URI } from './URI.js';
import * as utils from './utils.js';

const logger = new Logger('Registrator');

const MIN_REGISTER_EXPIRES_SEC = 10;

/**
 * How long a REGISTER may take to be answered: Timer F, `64 * T1`. The
 * refresh leaves at least this much before the binding runs out.
 */
const REFRESH_MARGIN_SEC = 32;

/**
 * What a binding too short for the margin above is refreshed with.
 */
const SHORT_REFRESH_MARGIN_MS = 5000;

/**
 * Contact header field parameters the application adds to the REGISTER and
 * un-REGISTER requests.
 */
export type ExtraContactParams = Record<string, string | number | boolean>;

/**
 * Options accepted by `unregister()`.
 */
export type UnregisterOptions = {
	/**
	 * Whether to remove every binding of the address of record, and not just
	 * the one of this UA.
	 *
	 * @defaultValue `false`
	 */
	all?: boolean;
};

/**
 * What the UA reports in its `registered` and `registrationRefreshed` events.
 */
export type RegisteredEvent = {
	/**
	 * The 2xx response that confirmed the binding.
	 */
	response: IncomingResponse;
	/**
	 * How long (in seconds) the registrar granted the binding for. Taken from
	 * the `expires` parameter of the Contact header field pointing at this UA,
	 * from the Expires header field, or from the `registerExpires`
	 * configuration parameter if the response carries neither.
	 */
	expires: number;
};

/**
 * What the UA reports in its `registrationFailed` and `unregistered` events.
 */
export type UnregisteredEvent = {
	/**
	 * The response the event reports. `undefined` if none arrived: on a
	 * request timeout, on a transport error, and when the UA is stopped.
	 */
	response?: IncomingResponse;
	/**
	 * Why the registration failed or the binding was removed. Not given if a
	 * positive response to an un-REGISTER removed the binding.
	 */
	cause?: Cause;
};

/**
 * What a registrator reports to the UA that owns it.
 */
export type RegistratorEvents = {
	// Private events.
	/**
	 * @internal
	 */
	'@registered': [event: RegisteredEvent];
	/**
	 * @internal
	 */
	'@registrationrefreshed': [event: RegisteredEvent];
	/**
	 * @internal
	 */
	'@unregistered': [event: UnregisteredEvent];
	/**
	 * @internal
	 */
	'@registrationfailed': [event: UnregisteredEvent];
	/**
	 * @internal
	 */
	'@registrationexpiring': [];
};

/**
 * Manages the UA registration procedures.
 *
 * @remarks
 * - Reachable through `ua.registrator()`.
 *
 * @example
 * ```ts
 * const registrator = ua.registrator();
 *
 * registrator.setExtraHeaders(['X-Foo: bar']);
 *
 * ua.register();
 * ```
 */
export class Registrator extends EnhancedEventEmitter<RegistratorEvents> {
	readonly #ua: UACore;
	readonly #registrar: URI;
	#expires: number;
	readonly #callId: string;
	#cseq: number;
	readonly #toUri: URI;
	#registrationTimer?: ReturnType<typeof setTimeout>;
	// Ongoing Register request.
	#registering = false;
	#registered = false;
	// Ongoing un-REGISTER request.
	#unregistering = false;
	// Whether to register once the un-REGISTER is answered.
	#registerPending = false;
	readonly #contact: string;
	// Custom headers for REGISTER and un-REGISTER.
	#extraHeaders: string[] = [];
	// Custom Contact header params for REGISTER and un-REGISTER.
	#extraContactParams = '';
	readonly #sipInstance: string;
	// Forced to 1.
	readonly #regId = 1;

	/**
	 * @param ua - The UA the registrator registers.
	 *
	 * @internal
	 */
	constructor(ua: UACore) {
		super();

		this.#ua = ua;

		this.#registrar = ua.configuration.registrarServer;
		this.#expires = ua.configuration.registerExpires;

		// Call-ID and CSeq values RFC 3261 section 10.2.
		this.#callId = utils.createRandomToken(22);
		this.#cseq = 0;

		this.#toUri = ua.configuration.uri;

		// Contact header.
		this.#contact = this.#ua.contact.toString();

		// Sip.ice media feature tag (RFC 5768).
		this.#contact += ';+sip.ice';

		// Contents of the sip.instance Contact header parameter.
		this.#sipInstance = `"<urn:uuid:${this.#ua.configuration.instanceId}>"`;

		this.#contact += `;reg-id=${this.#regId}`;
		this.#contact += `;+sip.instance=${this.#sipInstance}`;
	}

	/**
	 * Whether the UA has a binding registered.
	 */
	get registered(): boolean {
		return this.#registered;
	}

	/**
	 * Append custom header fields to every REGISTER and un-REGISTER request.
	 * They can be overriden at any time.
	 *
	 * @param extraHeaders - Whole `Name: value` header field lines. Anything
	 *   that is not an array, `undefined` for instance, removes them.
	 *
	 * @example
	 * ```ts
	 * ua.registrator().setExtraHeaders(['X-Foo: bar']);
	 * ```
	 */
	setExtraHeaders(extraHeaders: string[]): void {
		if (!Array.isArray(extraHeaders)) {
			extraHeaders = [];
		}

		this.#extraHeaders = extraHeaders.slice();
	}

	/**
	 * Append custom parameters to the Contact header field of every REGISTER
	 * and un-REGISTER request. They can be overriden at any time.
	 *
	 * @param extraContactParams - Parameters by name. A parameter whose value
	 *   is falsy is added without one. Anything that is not an object,
	 *   `undefined` for instance, removes them.
	 *
	 * @example
	 * ```ts
	 * ua.registrator().setExtraContactParams({ 'x-vendor': 'FooBar' });
	 * // Adds ;x-vendor=FooBar
	 * ```
	 */
	setExtraContactParams(extraContactParams: ExtraContactParams): void {
		if (!(extraContactParams instanceof Object)) {
			extraContactParams = {};
		}

		// Reset it.
		this.#extraContactParams = '';

		for (const paramKey in extraContactParams) {
			if (Object.prototype.hasOwnProperty.call(extraContactParams, paramKey)) {
				const paramValue = extraContactParams[paramKey];

				this.#extraContactParams += `;${paramKey}`;

				if (paramValue) {
					this.#extraContactParams += `=${paramValue}`;
				}
			}
		}
	}

	/**
	 * Send a REGISTER request, refreshing the binding before it expires.
	 *
	 * @remarks
	 * - What `ua.register()` calls.
	 *
	 * @internal
	 */
	register(): void {
		if (this.#registering) {
			logger.debug('Register request in progress...');

			return;
		}

		// RFC 3261 section 10.2: a UA must not send a new registration until the
		// previous REGISTER has been answered or has timed out.
		if (this.#unregistering) {
			logger.debug('un-REGISTER request in progress, registering after it');

			this.#registerPending = true;

			return;
		}

		const extraHeaders = utils.cloneArray(this.#extraHeaders);

		let contactValue;

		if (this.#expires) {
			contactValue = `${this.#contact};expires=${this.#expires}${this.#extraContactParams}`;
			extraHeaders.push(`Expires: ${this.#expires}`);
		} else {
			contactValue = `${this.#contact}${this.#extraContactParams}`;
		}

		extraHeaders.push(`Contact: ${contactValue}`);

		let fromTag = utils.newTag();

		if (this.#ua.configuration.registerFromTagTrail) {
			if (typeof this.#ua.configuration.registerFromTagTrail === 'function') {
				fromTag += this.#ua.configuration.registerFromTagTrail();
			} else {
				fromTag += this.#ua.configuration.registerFromTagTrail;
			}
		}

		const request = new OutgoingRequest(
			Method.REGISTER,
			this.#registrar,
			this.#ua,
			{
				toUri: this.#toUri,
				callId: this.#callId,
				cseq: (this.#cseq += 1),
				fromTag: fromTag,
			},
			extraHeaders
		);

		const requestSender = new RequestSender(this.#ua, request);

		requestSender.on('@requesttimeout', () => {
			this.#registrationFailure({ cause: Cause.REQUEST_TIMEOUT });
		});

		requestSender.on('@transporterror', () => {
			this.#registrationFailure({ cause: Cause.CONNECTION_ERROR });
		});

		// Increase the CSeq on authentication.
		requestSender.on('@authenticated', () => {
			this.#cseq += 1;
		});

		requestSender.on('@receiveresponse', response => {
			// Discard responses to older REGISTER/un-REGISTER requests.
			if (response.cseq !== this.#cseq) {
				return;
			}

			// Clear registration timer.
			if (this.#registrationTimer) {
				clearTimeout(this.#registrationTimer);
				this.#registrationTimer = undefined;
			}

			if (response.statusCode < 200) {
				// Ignore provisional responses.
			} else if (response.statusCode < 300) {
				this.#registering = false;

				if (!response.hasHeader('Contact')) {
					logger.debug(
						'no Contact header in response to REGISTER, response ignored'
					);

					return;
				}

				const contacts = (response.headers['Contact'] ?? [])
					.map((_header, idx) => response.parseHeader('contact', idx))
					.filter(contact => contact !== undefined);

				// Get the Contact pointing to us and update the expires value accordingly.
				// Try to find a matching Contact using sip.instance and reg-id.
				let contact = contacts.find(
					item =>
						this.#sipInstance === item.getParam('+sip.instance') &&
						this.#regId === parseInt(item.getParam('reg-id')!)
				);

				// If no match was found using the sip.instance try comparing the URIs.
				if (!contact) {
					contact = contacts.find(
						item => item.uri.user === this.#ua.contact.uri.user
					);
				}

				if (!contact) {
					logger.debug('no Contact header pointing to us, response ignored');

					return;
				}

				let expires: string | number | undefined =
					contact.getParam('expires') ?? undefined;

				if (!expires && response.hasHeader('expires')) {
					expires = response.getHeader('expires');
				}

				if (!expires) {
					expires = this.#expires;
				}

				expires = Number(expires);

				// The binding lifetime the registrar granted, as given. The
				// value below is clamped for the refresh timer only, so it
				// may outlive the binding and must not be reported.
				const grantedExpires = expires;

				if (expires < MIN_REGISTER_EXPIRES_SEC) {
					expires = MIN_REGISTER_EXPIRES_SEC;
				}

				// Refresh at a random point between half the binding and the
				// margin above. Random, so that clients do not all refresh at
				// once after the registrar comes back.
				const timeout =
					expires > 2 * REFRESH_MARGIN_SEC
						? (expires * 1000) / 2 +
							Math.floor(
								(expires / 2 - REFRESH_MARGIN_SEC) * 1000 * Math.random()
							)
						: expires * 1000 - SHORT_REFRESH_MARGIN_MS;

				this.#registrationTimer = setTimeout(() => {
					this.#registrationTimer = undefined;

					this.emit('@registrationexpiring');
				}, timeout);

				// Save gruu values.
				if (contact.hasParam('temp-gruu')) {
					this.#ua.contact.tempGruu = contact
						.getParam('temp-gruu')!
						.replace(/"/g, '');
				}

				if (contact.hasParam('pub-gruu')) {
					this.#ua.contact.pubGruu = contact
						.getParam('pub-gruu')!
						.replace(/"/g, '');
				}

				if (!this.#registered) {
					this.#registered = true;
					this.emit('@registered', {
						response,
						expires: grantedExpires,
					});
				} else {
					// The binding was renewed, not created.
					this.emit('@registrationrefreshed', {
						response,
						expires: grantedExpires,
					});
				}
			} else {
				switch (response.statusCode) {
					// Interval too brief RFC 3261 section 10.2.8.
					case 423: {
						if (response.hasHeader('min-expires')) {
							// Increase our registration interval to the suggested
							// minimum.
							this.#expires = Number(response.getHeader('min-expires'));

							if (this.#expires < MIN_REGISTER_EXPIRES_SEC) {
								this.#expires = MIN_REGISTER_EXPIRES_SEC;
							}

							// Assure register re-try with new expire.
							this.#registering = false;

							// Attempt the registration again immediately.
							this.register();
						} else {
							// This response MUST contain a Min-Expires header field.
							logger.debug(
								'423 response received for REGISTER without Min-Expires'
							);

							this.#registrationFailure({
								response,
								cause: Cause.SIP_FAILURE_CODE,
							});
						}

						break;
					}

					default: {
						const cause = utils.sipErrorCause(response.statusCode);

						this.#registrationFailure({ response, cause });
					}
				}
			}
		});

		this.#registering = true;
		requestSender.send();
	}

	/**
	 * Send an un-REGISTER request, removing the binding.
	 *
	 * @param options - Whether to remove every binding of the address of
	 *   record.
	 *
	 * @remarks
	 * - What `ua.unregister()` calls.
	 *
	 * @internal
	 */
	unregister(options: UnregisterOptions = {}): void {
		this.#registerPending = false;

		if (!this.#registered) {
			logger.debug('already unregistered');

			return;
		}

		this.#registered = false;

		// Clear the registration timer.
		if (this.#registrationTimer) {
			clearTimeout(this.#registrationTimer);
			this.#registrationTimer = undefined;
		}

		const extraHeaders = utils.cloneArray(this.#extraHeaders);

		if (options.all) {
			extraHeaders.push(`Contact: *${this.#extraContactParams}`);
		} else {
			extraHeaders.push(
				`Contact: ${this.#contact};expires=0${this.#extraContactParams}`
			);
		}

		extraHeaders.push('Expires: 0');

		const request = new OutgoingRequest(
			Method.REGISTER,
			this.#registrar,
			this.#ua,
			{
				toUri: this.#toUri,
				callId: this.#callId,
				cseq: (this.#cseq += 1),
			},
			extraHeaders
		);

		const requestSender = new RequestSender(this.#ua, request);

		requestSender.on('@requesttimeout', () => {
			this.#unregistered({ cause: Cause.REQUEST_TIMEOUT });
		});

		requestSender.on('@transporterror', () => {
			// With no connection there is nothing to register over. The UA
			// registers by itself once it is back.
			if (!this.#ua.transport.isConnected()) {
				this.#registerPending = false;
			}

			this.#unregistered({ cause: Cause.CONNECTION_ERROR });
		});

		// Increase the CSeq on authentication.
		requestSender.on('@authenticated', () => {
			this.#cseq += 1;
		});

		requestSender.on('@receiveresponse', response => {
			if (response.statusCode < 200) {
				// Ignore provisional responses.
			} else if (response.statusCode < 300) {
				this.#unregistered({ response });
			} else {
				const cause = utils.sipErrorCause(response.statusCode);

				this.#unregistered({ response, cause });
			}
		});

		this.#unregistering = true;
		requestSender.send();
	}

	/**
	 * Un-register when the UA is stopped.
	 *
	 * @internal
	 */
	close(): void {
		this.#registerPending = false;

		if (this.#registered) {
			this.unregister();
		}
	}

	/**
	 * Drop the binding when the transport goes down.
	 *
	 * @internal
	 */
	onTransportClosed(): void {
		this.#registering = false;
		this.#unregistering = false;
		this.#registerPending = false;

		if (this.#registrationTimer) {
			clearTimeout(this.#registrationTimer);
			this.#registrationTimer = undefined;
		}

		if (this.#registered) {
			this.#registered = false;
			this.emit('@unregistered', { response: undefined });
		}
	}

	#registrationFailure(event: UnregisteredEvent): void {
		this.#registering = false;
		this.emit('@registrationfailed', event);

		if (this.#registered) {
			this.#registered = false;
			this.emit('@unregistered', event);
		}
	}

	#unregistered(event: UnregisteredEvent): void {
		this.#registering = false;
		this.#registered = false;
		this.#unregistering = false;
		this.emit('@unregistered', event);

		if (this.#registerPending) {
			this.#registerPending = false;
			this.register();
		}
	}
}

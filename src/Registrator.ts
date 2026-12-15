/**
 * The REGISTER side of the UA.
 *
 * @module Registrator
 */

import { Cause, Method } from './Constants';
import { EnhancedEventEmitter } from './enhancedEvents';
import { Logger } from './Logger';
import { NameAddrHeader } from './NameAddrHeader';
import { RequestSender } from './RequestSender';
import { type IncomingResponse, OutgoingRequest } from './SIPMessage';
import type { UA } from './UA';
import { URI } from './URI';
import * as Utils from './Utils';

const logger = new Logger('Registrator');

const MIN_REGISTER_EXPIRES_SEC = 10;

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
	 * Whether to remove every binding of the address of record, rather than
	 * just the one of this UA.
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
	 * from the Expires header field, or from the `register_expires`
	 * configuration parameter when the response carries neither.
	 */
	expires: number;
};

/**
 * What the UA reports in its `registrationFailed` and `unregistered` events.
 */
export type UnregisteredEvent = {
	/**
	 * The response the event reports, and `null` when none arrived, so on a
	 * request timeout, on a transport error and when the UA is stopped.
	 */
	response: IncomingResponse | null;
	/**
	 * Why the registration failed or the binding was given up. Not given when
	 * a positive response to an un-REGISTER removed the binding.
	 */
	cause?: Cause | null;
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
	#ua: UA;
	#registrar: URI;
	#expires: number;
	#callId: string;
	#cseq: number;
	#toUri: URI;
	#registrationTimer?: ReturnType<typeof setTimeout>;
	// Ongoing Register request.
	#registering = false;
	#registered = false;
	#contact: string;
	// Custom headers for REGISTER and un-REGISTER.
	#extraHeaders: string[] = [];
	// Custom Contact header params for REGISTER and un-REGISTER.
	#extraContactParams = '';
	#sipInstance: string;
	// Forced to 1.
	readonly #regId = 1;

	/**
	 * @param ua - The UA the registrator registers.
	 *
	 * @internal
	 */
	constructor(ua: UA) {
		super();

		this.#ua = ua;

		this.#registrar = ua.configuration.registrar_server;
		this.#expires = ua.configuration.register_expires;

		// Call-ID and CSeq values RFC3261 10.2.
		this.#callId = Utils.createRandomToken(22);
		this.#cseq = 0;

		this.#toUri = ua.configuration.uri;

		// Contact header.
		this.#contact = this.#ua.contact.toString();

		// Sip.ice media feature tag (RFC 5768).
		this.#contact += ';+sip.ice';

		// Contents of the sip.instance Contact header parameter.
		this.#sipInstance = `"<urn:uuid:${this.#ua.configuration.instance_id}>"`;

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
	 *   that is not an array, `null` for instance, removes them.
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
	 *   is falsy is added without one. Anything that is not an object, `null`
	 *   for instance, removes them.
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

		for (const param_key in extraContactParams) {
			if (Object.prototype.hasOwnProperty.call(extraContactParams, param_key)) {
				const param_value = extraContactParams[param_key];

				this.#extraContactParams += `;${param_key}`;

				if (param_value) {
					this.#extraContactParams += `=${param_value}`;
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

		const extraHeaders = Utils.cloneArray(this.#extraHeaders);

		let contactValue;

		if (this.#expires) {
			contactValue = `${this.#contact};expires=${this.#expires}${this.#extraContactParams}`;
			extraHeaders.push(`Expires: ${this.#expires}`);
		} else {
			contactValue = `${this.#contact}${this.#extraContactParams}`;
		}

		extraHeaders.push(`Contact: ${contactValue}`);

		let fromTag = Utils.newTag();

		if (this.#ua.configuration.register_from_tag_trail) {
			if (
				typeof this.#ua.configuration.register_from_tag_trail === 'function'
			) {
				fromTag += this.#ua.configuration.register_from_tag_trail();
			} else {
				fromTag += this.#ua.configuration.register_from_tag_trail;
			}
		}

		const request = new OutgoingRequest(
			Method.REGISTER,
			this.#registrar,
			this.#ua,
			{
				to_uri: this.#toUri,
				call_id: this.#callId,
				cseq: (this.#cseq += 1),
				from_tag: fromTag,
			},
			extraHeaders
		);

		const requestSender = new RequestSender(this.#ua, request);

		requestSender.on('@requesttimeout', () => {
			this.#registrationFailure(null, Cause.REQUEST_TIMEOUT);
		});

		requestSender.on('@transporterror', () => {
			this.#registrationFailure(null, Cause.CONNECTION_ERROR);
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

			switch (true) {
				case /^1[0-9]{2}$/.test(String(response.status_code)): {
					// Ignore provisional responses.
					break;
				}

				case /^2[0-9]{2}$/.test(String(response.status_code)): {
					this.#registering = false;

					if (!response.hasHeader('Contact')) {
						logger.debug(
							'no Contact header in response to REGISTER, response ignored'
						);

						break;
					}

					const contacts = (response.headers['Contact'] ?? []).reduce<
						NameAddrHeader[]
					>((a, b) => a.concat(b.parsed as NameAddrHeader), []);

					// Get the Contact pointing to us and update the expires value accordingly.
					// Try to find a matching Contact using sip.instance and reg-id.
					let contact = contacts.find(
						element =>
							this.#sipInstance === element.getParam('+sip.instance') &&
							this.#regId === parseInt(element.getParam('reg-id')!)
					);

					// If no match was found using the sip.instance try comparing the URIs.
					if (!contact) {
						contact = contacts.find(
							element => element.uri.user === this.#ua.contact.uri.user
						);
					}

					if (!contact) {
						logger.debug('no Contact header pointing to us, response ignored');

						break;
					}

					let expires: string | number | null | undefined =
						contact.getParam('expires');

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

					const timeout =
						expires > 64
							? (expires * 1000) / 2 +
								Math.floor((expires / 2 - 32) * 1000 * Math.random())
							: expires * 1000 - 5000;

					// Re-Register or emit an event before the expiration interval has elapsed.
					// For that, decrease the expires value. ie: 3 seconds.
					this.#registrationTimer = setTimeout(() => {
						this.#registrationTimer = undefined;

						// If there are no listeners for registrationExpiring, renew registration.
						// If there are listeners, let the function listening do the register call.
						if (this.#ua.listeners('registrationExpiring').length === 0) {
							this.register();
						} else {
							this.#ua.emit('registrationExpiring');
						}
					}, timeout);

					// Save gruu values.
					if (contact.hasParam('temp-gruu')) {
						this.#ua.contact.temp_gruu = contact
							.getParam('temp-gruu')!
							.replace(/"/g, '');
					}

					if (contact.hasParam('pub-gruu')) {
						this.#ua.contact.pub_gruu = contact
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

					break;
				}

				// Interval too brief RFC3261 10.2.8.
				case /^423$/.test(String(response.status_code)): {
					if (response.hasHeader('min-expires')) {
						// Increase our registration interval to the suggested minimum.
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

						this.#registrationFailure(response, Cause.SIP_FAILURE_CODE);
					}

					break;
				}

				default: {
					const cause = Utils.sipErrorCause(response.status_code);

					this.#registrationFailure(response, cause);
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

		const extraHeaders = Utils.cloneArray(this.#extraHeaders);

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
				to_uri: this.#toUri,
				call_id: this.#callId,
				cseq: (this.#cseq += 1),
			},
			extraHeaders
		);

		const requestSender = new RequestSender(this.#ua, request);

		requestSender.on('@requesttimeout', () => {
			this.#unregistered(null, Cause.REQUEST_TIMEOUT);
		});

		requestSender.on('@transporterror', () => {
			this.#unregistered(null, Cause.CONNECTION_ERROR);
		});

		// Increase the CSeq on authentication.
		requestSender.on('@authenticated', () => {
			this.#cseq += 1;
		});

		requestSender.on('@receiveresponse', response => {
			switch (true) {
				case /^1[0-9]{2}$/.test(String(response.status_code)): {
					// Ignore provisional responses.
					break;
				}

				case /^2[0-9]{2}$/.test(String(response.status_code)): {
					this.#unregistered(response);

					break;
				}

				default: {
					const cause = Utils.sipErrorCause(response.status_code);

					this.#unregistered(response, cause);
				}
			}
		});

		requestSender.send();
	}

	/**
	 * Un-register when the UA is stopped.
	 *
	 * @internal
	 */
	close(): void {
		if (this.#registered) {
			this.unregister();
		}
	}

	/**
	 * Give the binding up when the transport goes down.
	 *
	 * @internal
	 */
	onTransportClosed(): void {
		this.#registering = false;

		if (this.#registrationTimer) {
			clearTimeout(this.#registrationTimer);
			this.#registrationTimer = undefined;
		}

		if (this.#registered) {
			this.#registered = false;
			this.emit('@unregistered', { response: null });
		}
	}

	#registrationFailure(response: IncomingResponse | null, cause: Cause): void {
		this.#registering = false;
		this.emit('@registrationfailed', {
			response: response || null,
			cause,
		});

		if (this.#registered) {
			this.#registered = false;
			this.emit('@unregistered', {
				response: response || null,
				cause,
			});
		}
	}

	#unregistered(response: IncomingResponse | null, cause?: Cause): void {
		this.#registering = false;
		this.#registered = false;
		this.emit('@unregistered', {
			response: response || null,
			cause: cause || null,
		});
	}
}

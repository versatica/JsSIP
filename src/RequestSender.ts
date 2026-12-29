import { Method } from './constants.js';
import {
	DigestAuthentication,
	type DigestChallenge,
} from './DigestAuthentication.js';
import { EnhancedEventEmitter } from './enhancedEvents.js';
import { Logger } from './Logger.js';
import type { IncomingResponse, OutgoingRequest } from './SIPMessage.js';
import type { ClientTransaction } from './Transactions.js';
import type { UACore } from './UACore.js';

const logger = new Logger('RequestSender');

/**
 * What a request sender reports to the applicant.
 */
export type RequestSenderEvents = {
	// Private events.
	'@requesttimeout': [];
	'@transporterror': [];
	'@receiveresponse': [response: IncomingResponse];
	'@authenticated': [request: OutgoingRequest];
};

/**
 * A challenge and what it is answered with.
 */
type Authentication = {
	digest: DigestAuthentication;
	challenge: DigestChallenge;
	staled: boolean;
};

export class RequestSender extends EnhancedEventEmitter<RequestSenderEvents> {
	/**
	 * Not set by the constructor. `send()` sets it, and every applicant
	 * calls `send()` right after construction.
	 */
	clientTransaction?: ClientTransaction;
	readonly #ua: UACore;
	readonly #method: string;
	#request: OutgoingRequest;
	/**
	 * What has been answered so far, by the header field the answer goes in.
	 * The proxy and the server may both ask for credentials, and each of them
	 * is answered on its own.
	 */
	readonly #authentications: Map<string, Authentication> = new Map();

	constructor(ua: UACore, request: OutgoingRequest) {
		super();

		this.#ua = ua;
		this.#method = request.method;
		this.#request = request;
	}

	/**
	 * Create the client transaction and send the message.
	 */
	send(): void {
		// If ua is in closing process or even closed just allow sending Bye and ACK.
		//
		// NOTE: Only on the first attempt, since a challenge re-enters here.
		if (
			!this.clientTransaction &&
			this.#ua.status === 'userClosed' &&
			this.#method !== Method.BYE &&
			this.#method !== Method.ACK
		) {
			this.emit('@transporterror');
		}

		this.clientTransaction = this.#ua.createClientTransaction(this.#request);

		this.clientTransaction.on('@requesttimeout', () => {
			this.emit('@requesttimeout');
		});

		this.clientTransaction.on('@transporterror', () => {
			this.emit('@transporterror');
		});

		this.clientTransaction.on('@receiveresponse', response => {
			this.#receiveResponse(response);
		});

		// If authorization JWT is present, use it.
		if (this.#ua.credentials.authorizationJwt) {
			this.#request.setHeader(
				'Authorization',
				this.#ua.credentials.authorizationJwt
			);
		}

		this.clientTransaction.send();
	}

	/**
	 * Called from client transaction when receiving a correct response to the request.
	 * Authenticate request if needed or pass the response back to the applicant.
	 */
	#receiveResponse(response: IncomingResponse): void {
		let challenge: DigestChallenge | undefined;
		let authorizationHeaderName: string;
		const statusCode = response.statusCode;
		const credentials = this.#ua.credentials;

		// Authentication. Authenticate once per proxy and server, to avoid
		// infinite authentications.
		if (
			(statusCode === 401 || statusCode === 407) &&
			(credentials.password !== undefined || credentials.ha1 !== undefined)
		) {
			// Get and parse the appropriate WWW-Authenticate or Proxy-Authenticate header.
			if (response.statusCode === 401) {
				challenge = response.parseHeader('www-authenticate');
				authorizationHeaderName = 'authorization';
			} else {
				challenge = response.parseHeader('proxy-authenticate');
				authorizationHeaderName = 'proxy-authorization';
			}

			// Verify it seems a valid challenge.
			if (!challenge) {
				logger.debug(
					`${response.statusCode} with wrong or missing challenge, cannot authenticate`
				);
				this.emit('@receiveresponse', response);

				return;
			}

			const previous = this.#authentications.get(authorizationHeaderName);

			if (!previous || (!previous.staled && challenge.stale === true)) {
				const digest =
					previous?.digest ??
					new DigestAuthentication({
						username: credentials.authorizationUser,
						password: credentials.password,
						realm: credentials.realm,
						ha1: credentials.ha1,
					});

				// Verify that the challenge is really valid.
				if (!digest.authenticate(this.#request, challenge)) {
					this.emit('@receiveresponse', response);

					return;
				}

				// Keep what the challenge taught.
				credentials.realm = digest.get('realm');
				credentials.ha1 = digest.get('ha1');

				this.#authentications.set(authorizationHeaderName, {
					digest,
					challenge,
					staled: Boolean(challenge.stale),
				});

				this.#request = this.#request.clone();
				this.#request.cseq += 1;
				this.#request.setHeader(
					'cseq',
					`${this.#request.cseq} ${this.#method}`
				);

				for (const [name, authentication] of this.#authentications) {
					// The other one saw its nonce used once already, so it is
					// answered again, which counts the nonce up.
					if (name !== authorizationHeaderName) {
						authentication.digest.authenticate(
							this.#request,
							authentication.challenge
						);
					}

					this.#request.setHeader(name, authentication.digest.toString());
				}

				this.emit('@authenticated', this.#request);
				this.send();
			} else {
				this.emit('@receiveresponse', response);
			}
		} else {
			this.emit('@receiveresponse', response);
		}
	}
}

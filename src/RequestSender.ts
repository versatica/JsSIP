import { Method } from './Constants';
import {
	DigestAuthentication,
	type DigestChallenge,
} from './DigestAuthentication';
import { EnhancedEventEmitter } from './enhancedEvents';
import { Logger } from './Logger';
import type { IncomingResponse, OutgoingRequest } from './SIPMessage';
import * as Transactions from './Transactions';
import { Status as UAStatus } from './UA';
import type { UACore } from './UACore';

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

export class RequestSender extends EnhancedEventEmitter<RequestSenderEvents> {
	/**
	 * Not set by the constructor. Set by `send()`, which every applicant
	 * calls right after construction.
	 */
	clientTransaction?: Transactions.ClientTransaction;
	#ua: UACore;
	#method: string;
	#request: OutgoingRequest;
	#auth?: DigestAuthentication;
	#challenged = false;
	#staled = false;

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
			this.#ua.status === UAStatus.USER_CLOSED &&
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
		let authorization_header_name: string;
		const status_code = response.status_code;
		const credentials = this.#ua.credentials;

		// Authentication. Authenticate once, the _challenged_ flag is used to
		// avoid infinite authentications.
		if (
			(status_code === 401 || status_code === 407) &&
			(credentials.password !== undefined || credentials.ha1 !== undefined)
		) {
			// Get and parse the appropriate WWW-Authenticate or Proxy-Authenticate header.
			if (response.status_code === 401) {
				challenge = response.parseHeader('www-authenticate');
				authorization_header_name = 'authorization';
			} else {
				challenge = response.parseHeader('proxy-authenticate');
				authorization_header_name = 'proxy-authorization';
			}

			// Verify it seems a valid challenge.
			if (!challenge) {
				logger.debug(
					`${response.status_code} with wrong or missing challenge, cannot authenticate`
				);
				this.emit('@receiveresponse', response);

				return;
			}

			if (!this.#challenged || (!this.#staled && challenge.stale === true)) {
				if (!this.#auth) {
					this.#auth = new DigestAuthentication({
						username: credentials.authorizationUser,
						password: credentials.password,
						realm: credentials.realm,
						ha1: credentials.ha1,
					});
				}

				// Verify that the challenge is really valid.
				if (!this.#auth.authenticate(this.#request, challenge)) {
					this.emit('@receiveresponse', response);

					return;
				}

				this.#challenged = true;

				// Keep what the challenge taught.
				credentials.realm = this.#auth.get('realm');
				credentials.ha1 = this.#auth.get('ha1');

				if (challenge.stale) {
					this.#staled = true;
				}

				this.#request = this.#request.clone();
				this.#request.cseq += 1;
				this.#request.setHeader(
					'cseq',
					`${this.#request.cseq} ${this.#method}`
				);
				this.#request.setHeader(
					authorization_header_name,
					this.#auth.toString()
				);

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

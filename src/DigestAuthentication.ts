import { Logger } from './Logger.js';
import { calculateMD5, createRandomToken } from './utils.js';

const logger = new Logger('DigestAuthentication');

/**
 * All of them are optional because they come straight from the UA
 * configuration, if a credential that was never given is missing.
 */
export type DigestCredentials = {
	username?: string;
	password?: string;
	realm?: string;
	ha1?: string;
};

// A parsed WWW-Authenticate or Proxy-Authenticate header field.
export type DigestChallenge = {
	algorithm?: string;
	realm?: string;
	domain?: string[];
	nonce?: string;
	opaque?: string;
	stale?: boolean;
	qop?: string | string[];
};

export type DigestAuthenticateRequest = {
	method: string;
	ruri: string | { toString(): string };
	body?: string;
};

/**
 * Write a value as a quoted-string. The grammar takes the escapes off when it
 * reads the challenge, so they have to be put back.
 */
function quote(value?: string): string {
	return `"${String(value).replace(/["\\]/g, '\\$&')}"`;
}

export class DigestAuthentication {
	readonly #credentials: DigestCredentials;
	#nc = 0;
	#ncHex = '00000000';
	#cnonce?: string;
	#algorithm?: string;
	#realm?: string;
	#nonce?: string;
	#opaque?: string;
	// eslint-disable-next-line no-unused-private-class-members
	#stale?: boolean;
	#qop?: 'auth' | 'auth-int';
	#method?: string;
	#uri?: string | { toString(): string };
	#ha1?: string;
	#response?: string;

	constructor(credentials: DigestCredentials) {
		this.#credentials = credentials;
	}

	/**
	 * Get the generated Digest "response" value.
	 *
	 * @remarks
	 * - Exposed for testing purposes only.
	 */
	get response(): string | undefined {
		return this.#response;
	}

	get(parameter: string): string | undefined {
		switch (parameter) {
			case 'realm': {
				return this.#realm;
			}

			case 'ha1': {
				return this.#ha1;
			}

			default: {
				logger.warn('get() | cannot get "%s" parameter', parameter);

				return undefined;
			}
		}
	}

	/**
	 * Performs Digest authentication given a SIP request and the challenge
	 * received in a response to that request.
	 * Returns true if auth was successfully generated, false otherwise.
	 */
	authenticate(
		{ method, ruri, body }: DigestAuthenticateRequest,
		challenge: DigestChallenge,
		cnonce?: string /* test interface */
	): boolean {
		// The count is the one of the requests sent with this nonce.
		if (challenge.nonce !== this.#nonce) {
			this.#nc = 0;
		}

		this.#algorithm = challenge.algorithm;
		this.#realm = challenge.realm;
		this.#nonce = challenge.nonce;
		this.#opaque = challenge.opaque;
		this.#stale = challenge.stale;

		if (this.#algorithm) {
			if (this.#algorithm !== 'MD5') {
				logger.warn(
					'authenticate() | challenge with Digest algorithm different than "MD5", authentication aborted'
				);

				return false;
			}
		} else {
			this.#algorithm = 'MD5';
		}

		if (!this.#nonce) {
			logger.warn(
				'authenticate() | challenge without Digest nonce, authentication aborted'
			);

			return false;
		}

		if (!this.#realm) {
			logger.warn(
				'authenticate() | challenge without Digest realm, authentication aborted'
			);

			return false;
		}

		// If no plain SIP password is provided.
		if (!this.#credentials.password) {
			// If ha1 is not provided we cannot authenticate.
			if (!this.#credentials.ha1) {
				logger.warn(
					'authenticate() | no plain SIP password nor ha1 provided, authentication aborted'
				);

				return false;
			}

			// If the realm does not match the stored realm we cannot authenticate.
			if (this.#credentials.realm !== this.#realm) {
				logger.warn(
					'authenticate() | no plain SIP password, and stored `realm` does not match the given `realm`, cannot authenticate [stored:"%s", given:"%s"]',
					this.#credentials.realm,
					this.#realm
				);

				return false;
			}
		}

		// 'qop' can contain a list of values (Array). Let's choose just one.
		if (challenge.qop) {
			if (challenge.qop.includes('auth-int')) {
				this.#qop = 'auth-int';
			} else if (challenge.qop.includes('auth')) {
				this.#qop = 'auth';
			} else {
				// Otherwise 'qop' is present but does not contain 'auth' or 'auth-int', so abort here.
				logger.warn(
					'authenticate() | challenge without Digest qop different than "auth" or "auth-int", authentication aborted'
				);

				return false;
			}
		} else {
			this.#qop = undefined;
		}

		// Fill other attributes.

		this.#method = method;
		this.#uri = ruri;
		this.#cnonce = cnonce || createRandomToken(12);
		this.#nc += 1;
		const hex = Number(this.#nc).toString(16);

		this.#ncHex = '00000000'.substr(0, 8 - hex.length) + hex;

		// Nc-value = 8LHEX. Max value = 'FFFFFFFF'.
		if (this.#nc === 4294967296) {
			this.#nc = 1;
			this.#ncHex = '00000001';
		}

		// Calculate the Digest "response" value.

		// If we have plain SIP password then regenerate ha1.
		if (this.#credentials.password) {
			// HA1 = MD5(A1) = MD5(username:realm:password).
			this.#ha1 = calculateMD5(
				`${this.#credentials.username}:${this.#realm}:${this.#credentials.password}`
			);
		}
		// Otherwise reuse the stored ha1.
		else {
			this.#ha1 = this.#credentials.ha1;
		}

		let a2;
		let ha2;

		if (this.#qop === 'auth') {
			// HA2 = MD5(A2) = MD5(method:digestURI).
			a2 = `${this.#method}:${this.#uri}`;
			ha2 = calculateMD5(a2);

			logger.debug('authenticate() | using qop=auth [a2:"%s"]', a2);

			// Response = MD5(HA1:nonce:nonceCount:credentialsNonce:qop:HA2).
			this.#response = calculateMD5(
				`${this.#ha1}:${this.#nonce}:${this.#ncHex}:${this.#cnonce}:auth:${ha2}`
			);
		} else if (this.#qop === 'auth-int') {
			// HA2 = MD5(A2) = MD5(method:digestURI:MD5(entityBody)).
			a2 = `${this.#method}:${this.#uri}:${calculateMD5(body ? body : '')}`;
			ha2 = calculateMD5(a2);

			logger.debug('authenticate() | using qop=auth-int [a2:"%s"]', a2);

			// Response = MD5(HA1:nonce:nonceCount:credentialsNonce:qop:HA2).
			this.#response = calculateMD5(
				`${this.#ha1}:${this.#nonce}:${this.#ncHex}:${this.#cnonce}:auth-int:${ha2}`
			);
		} else if (this.#qop === undefined) {
			// HA2 = MD5(A2) = MD5(method:digestURI).
			a2 = `${this.#method}:${this.#uri}`;
			ha2 = calculateMD5(a2);

			logger.debug('authenticate() | using no qop [a2:"%s"]', a2);

			// Response = MD5(HA1:nonce:HA2).
			this.#response = calculateMD5(`${this.#ha1}:${this.#nonce}:${ha2}`);
		}

		logger.debug('authenticate() | response generated');

		return true;
	}

	/**
	 * Return the Proxy-Authorization or WWW-Authorization header value.
	 */
	toString(): string {
		if (!this.#response) {
			throw new Error(
				'response field does not exist, cannot generate Authorization header'
			);
		}

		const authParams: string[] = [];

		authParams.push(`algorithm=${this.#algorithm}`);
		authParams.push(`username=${quote(this.#credentials.username)}`);
		authParams.push(`realm=${quote(this.#realm)}`);
		authParams.push(`nonce=${quote(this.#nonce)}`);
		authParams.push(`uri="${this.#uri}"`);
		authParams.push(`response="${this.#response}"`);

		if (this.#opaque) {
			authParams.push(`opaque=${quote(this.#opaque)}`);
		}

		if (this.#qop) {
			authParams.push(`qop=${this.#qop}`);
			authParams.push(`cnonce="${this.#cnonce}"`);
			authParams.push(`nc=${this.#ncHex}`);
		}

		return `Digest ${authParams.join(', ')}`;
	}
}

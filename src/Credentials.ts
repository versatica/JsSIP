/**
 * What a UA authenticates with.
 *
 * @module Credentials
 */

/**
 * What the application configured, as {@link Credentials} starts from.
 *
 * @internal
 */
export type InitialCredentials = {
	authorizationUser?: string;
	password?: string;
	realm?: string;
	ha1?: string;
	authorizationJwt?: string;
};

/**
 * The credentials of a running UA, which the application can replace at any
 * time and which a request sender updates with what a challenge taught.
 *
 * @internal
 */
export class Credentials {
	authorizationUser?: string;
	password?: string;
	realm?: string;
	authorizationJwt?: string;
	#ha1?: string;

	constructor(initial: InitialCredentials) {
		this.authorizationUser = initial.authorizationUser;
		this.password = initial.password;
		this.realm = initial.realm;
		this.#ha1 = initial.ha1;
		this.authorizationJwt = initial.authorizationJwt;
	}

	get ha1(): string | undefined {
		return this.#ha1;
	}

	/**
	 * Set the `HA1` hash, which drops the plain password: it is what the UA
	 * authenticates with from then on.
	 */
	set ha1(ha1: string | undefined) {
		this.#ha1 = ha1;
		this.password = undefined;
	}
}

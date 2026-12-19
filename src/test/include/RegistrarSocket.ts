import { buildResponse, header, method } from './sipMessage.js';
import TestSocket from './TestSocket.js';

export type RegistrarOptions = {
	// The lifetime granted, when it is not the one the UA asked for.
	expires?: number;
	pubGruu?: string;
	tempGruu?: string;
};

/**
 * A registrar that accepts every REGISTER, echoing the Contact back with the
 * parameters it grants.
 *
 * @see
 * - [RFC 3261 section 10.3](https://datatracker.ietf.org/doc/html/rfc3261#section-10.3)
 */
export default class RegistrarSocket extends TestSocket {
	// Set to false to leave the following REGISTER unanswered.
	answering = true;

	constructor(private readonly granted: RegistrarOptions = {}) {
		super();
	}

	protected override onRequest(request: string): void {
		if (method(request) !== 'REGISTER' || !this.answering) {
			return;
		}

		this.receive(
			buildResponse(request, 200, {
				toTag: 'registrartag',
				extraHeaders: [`Contact: ${this.contact(request)}`],
			})
		);
	}

	private contact(request: string): string {
		const { expires, pubGruu, tempGruu } = this.granted;

		let contact = header(request, 'Contact');

		if (expires !== undefined) {
			contact = contact.replace(/;expires=\d+/, `;expires=${expires}`);
		}

		if (pubGruu) {
			contact += `;pub-gruu="${pubGruu}"`;
		}

		if (tempGruu) {
			contact += `;temp-gruu="${tempGruu}"`;
		}

		return contact;
	}
}

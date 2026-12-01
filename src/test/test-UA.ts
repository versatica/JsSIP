/* eslint no-console: 0*/

import './include/common';
import * as consts from './include/consts';
import type { Socket } from '../Socket';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const JsSIP = require('../JsSIP.js');
const { UA, WebSocketInterface, Exceptions, C } = JsSIP;

describe('UA', () => {
	test('UA wrong configuration', () => {
		expect(() => new UA({ lalala: 'lololo' } as never)).toThrow(
			Exceptions.ConfigurationError
		);
	});

	test('UA no WS connection', () => {
		const config = consts.UA_CONFIGURATION;
		const wsSocket = new WebSocketInterface(consts.SOCKET_DESCRIPTION['url']);

		config['sockets'] = wsSocket;

		const ua = new UA(config);

		expect(ua instanceof UA).toBeTruthy();

		ua.start();

		expect(ua.contact.toString()).toBe(
			`<sip:${ua.contact.uri.user}@${ua.configuration.via_host};transport=ws>`
		);
		expect(
			ua.contact.toString({ outbound: false, anonymous: false, foo: true })
		).toBe(
			`<sip:${ua.contact.uri.user}@${ua.configuration.via_host};transport=ws>`
		);
		expect(ua.contact.toString({ outbound: true })).toBe(
			`<sip:${ua.contact.uri.user}@${ua.configuration.via_host};transport=ws;ob>`
		);
		expect(ua.contact.toString({ anonymous: true })).toBe(
			'<sip:anonymous@anonymous.invalid;transport=ws>'
		);
		expect(ua.contact.toString({ anonymous: true, outbound: true })).toBe(
			'<sip:anonymous@anonymous.invalid;transport=ws;ob>'
		);

		for (const parameter in consts.UA_CONFIGURATION_AFTER_START) {
			if (
				Object.prototype.hasOwnProperty.call(
					consts.UA_CONFIGURATION_AFTER_START,
					parameter
				)
			) {
				switch (parameter) {
					case 'uri':
					case 'registrar_server': {
						// eslint-disable-next-line jest/no-conditional-expect
						expect(ua.configuration[parameter].toString()).toBe(
							consts.UA_CONFIGURATION_AFTER_START[parameter]
						);
						break;
					}
					case 'sockets': {
						console.warn('IGNORE SOCKETS');
						break;
					}
					default: {
						// eslint-disable-next-line jest/no-conditional-expect
						expect(ua.configuration[parameter]).toBe(
							consts.UA_CONFIGURATION_AFTER_START[parameter]
						);
					}
				}
			}
		}

		const transport = consts.UA_TRANSPORT_AFTER_START;
		const sockets = transport['sockets'];
		const socket = sockets[0].socket;

		expect(sockets.length).toEqual(ua.transport.sockets.length);
		expect(sockets[0].weight).toEqual(ua.transport.sockets[0].weight);
		expect(socket.via_transport).toEqual(ua.transport.via_transport);
		expect(socket.sip_uri).toEqual(ua.transport.sip_uri);
		expect(socket.url).toEqual(ua.transport.url);

		expect(transport['recovery_options']).toEqual(
			ua.transport.recovery_options
		);

		ua.sendMessage('test', 'FAIL WITH CONNECTION_ERROR PLEASE', {
			eventHandlers: {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				failed: function (e: any) {
					expect(e.cause).toEqual(C.causes.CONNECTION_ERROR);
				},
			},
		});

		expect(() =>
			ua.sendMessage('sip:ibc@iñaki.ðđß', 'FAIL WITH INVALID_TARGET PLEASE')
		).toThrow();

		ua.stop();
	});
});

const AOR = 'sip:AliCe@example.com';

// The registrar builds the public GRUU out of a lowercased AOR, so its user
// part matches neither the configured URI nor the Contact URI (issue #844).
const PUB_GRUU =
	'sip:alice@example.com;gr=urn:uuid:3d1b40b8-07e4-4f5e-9d5b-1c2d3e4f5a6b';
const TEMP_GRUU = 'sip:uloc-65a69615-354ff-915-b804a376@example.com;gr';

function header(message: string, name: string): string {
	return new RegExp(`^${name}: (.*)$`, 'mi').exec(message)![1];
}

/**
 * A socket that plays a registrar granting both a public and a temporary GRUU.
 */
class GruuRegistrarSocket implements Socket {
	url = 'ws://localhost:12345';
	via_transport = 'WS';
	sip_uri = 'sip:localhost:12345;transport=ws';

	private readonly sent: string[] = [];

	connect(): void {
		setTimeout(() => this.onconnect(), 0);
	}

	disconnect(): void {}

	send(message: string): boolean {
		this.sent.push(message);

		if (message.startsWith('REGISTER ')) {
			setTimeout(() => this.ondata(this.answerRegister(message)), 1);
		}

		return true;
	}

	isConnected(): boolean {
		return true;
	}

	isConnecting(): boolean {
		return false;
	}

	onconnect(): void {}

	ondisconnect(): void {}

	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	ondata(_data: string | ArrayBuffer): void {}

	receive(message: string): void {
		this.ondata(message);
	}

	/**
	 * Status code of the response sent for the given Call-ID.
	 */
	statusFor(call_id: string): number | undefined {
		const response = this.sent.find(
			message =>
				message.startsWith('SIP/2.0 ') && header(message, 'Call-ID') === call_id
		);

		return response ? Number(response.slice(8, 11)) : undefined;
	}

	private answerRegister(register: string): string {
		// Echo the Contact back (RFC 3261 10.3), with the granted GRUUs.
		const contact =
			`${header(register, 'Contact')}` +
			`;pub-gruu="${PUB_GRUU}";temp-gruu="${TEMP_GRUU}"`;

		return [
			'SIP/2.0 200 OK',
			`Via: ${header(register, 'Via')}`,
			`From: ${header(register, 'From')}`,
			`To: ${header(register, 'To')};tag=registrartag`,
			`Call-ID: ${header(register, 'Call-ID')}`,
			`CSeq: ${header(register, 'CSeq')}`,
			`Contact: ${contact}`,
			'Content-Length: 0',
			'',
			'',
		].join('\r\n');
	}
}

function bye(ruri: string, call_id: string): string {
	return [
		`BYE ${ruri} SIP/2.0`,
		`Via: SIP/2.0/WS proxy.example.com;branch=z9hG4bK${call_id}`,
		'Max-Forwards: 69',
		'From: <sip:bob@example.com>;tag=remotetag',
		`To: <${AOR}>;tag=localtag`,
		`Call-ID: ${call_id}`,
		'CSeq: 102 BYE',
		'Content-Length: 0',
		'',
		'',
	].join('\r\n');
}

/**
 * Registers, then feeds the UA an in-dialog BYE per given Request-URI and
 * returns the status code each one is answered with.
 */
function runByes(
	ruris: Record<string, string>
): Promise<Record<string, number | undefined>> {
	return new Promise(resolve => {
		const socket = new GruuRegistrarSocket();

		const ua = new UA({ sockets: socket, uri: AOR, register: true });

		ua.on('registered', () => {
			for (const name of Object.keys(ruris)) {
				socket.receive(bye(ruris[name], name));
			}

			setTimeout(() => ua.stop(), 50);
		});

		ua.on('disconnected', () => {
			const statuses: Record<string, number | undefined> = {};

			for (const name of Object.keys(ruris)) {
				statuses[name] = socket.statusFor(name);
			}

			resolve(statuses);
		});

		ua.start();
	});
}

describe('UA Request-URI check', () => {
	// 481 means the request got past the Request-URI check and was rejected for
	// having no matching dialog, which is all this UA can say about a BYE it
	// never had a session for.
	test('accepts requests addressed to a granted GRUU', async () => {
		await expect(
			runByes({
				'pub-gruu': PUB_GRUU,
				'temp-gruu': TEMP_GRUU,
				// Same GRUU as advertised, reached through a proxy that tacked a
				// parameter onto the Request-URI.
				'pub-gruu-with-param': `${PUB_GRUU};transport=ws`,
			})
		).resolves.toEqual({
			'pub-gruu': 481,
			'temp-gruu': 481,
			'pub-gruu-with-param': 481,
		});
	});

	test('rejects requests addressed to somebody else', async () => {
		await expect(
			runByes({
				stranger: 'sip:carol@example.com',
				// A GRUU for another instance of the same AOR.
				'foreign-gruu': 'sip:alice@example.com;gr=urn:uuid:not-our-instance',
			})
		).resolves.toEqual({ stranger: 404, 'foreign-gruu': 404 });
	});
});

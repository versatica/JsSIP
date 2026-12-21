import * as JsSIP from '../JsSIP.js';

import './include/common.js';

describe('the JsSIP module', () => {
	/* NOTE: `name` and `version` are placeholders in the sources. The build
	 * writes the `package.json` values into them. Only their presence can be
	 * checked here. The build checks that the values arrive, and fails if a
	 * placeholder reaches no built file.
	 */
	test('exposes everything an application reaches for', () => {
		expect(Object.keys(JsSIP).sort()).toEqual([
			'NameAddrHeader',
			'RTCSession',
			'UA',
			'URI',
			'WebSocketHandler',
			'common',
			'debug',
			'errors',
			'grammar',
			'name',
			'version',
		]);
	});

	test('the classes are constructible and the namespaces filled', () => {
		expect(typeof JsSIP.UA).toBe('function');
		expect(typeof JsSIP.RTCSession).toBe('function');
		expect(typeof JsSIP.WebSocketHandler).toBe('function');

		expect(new JsSIP.URI('sip', 'alice', 'example.com').toString()).toBe(
			'sip:alice@example.com'
		);

		expect(JsSIP.common.Cause.BUSY).toBe('Busy');
		expect(typeof JsSIP.grammar.parse).toBe('function');
		expect(typeof JsSIP.errors.InvalidStateError).toBe('function');

		// The `debug` factory itself, so that an application can turn the
		// logging on.
		expect(typeof JsSIP.debug.enable).toBe('function');
	});
});

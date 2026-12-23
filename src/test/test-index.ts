import * as JsSIP from '../index.js';

import './include/common.js';

describe('the JsSIP module', () => {
	/* NOTE: `version` is a placeholder in the sources. The build writes the
	 * `package.json` value into it, so only its presence can be checked here.
	 * The build fails if a placeholder reaches no built file.
	 */
	test('exposes everything an application reaches for', () => {
		expect(Object.keys(JsSIP).sort()).toEqual([
			'NameAddrHeader',
			'UA',
			'URI',
			'WebRTCMediaHandler',
			'WebSocketHandler',
			'common',
			'debug',
			'errors',
			'grammar',
			'version',
		]);
	});

	test('the classes are constructible and the namespaces filled', () => {
		expect(typeof JsSIP.UA).toBe('function');
		expect(typeof JsSIP.WebSocketHandler).toBe('function');
		expect(typeof JsSIP.WebRTCMediaHandler).toBe('function');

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

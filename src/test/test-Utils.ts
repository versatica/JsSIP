import { URI } from '../JsSIP.js';
import * as utils from '../utils.js';

import './include/common.js';

describe('Utils', () => {
	test('normalizeTarget() valid targets', () => {
		const domain = 'jssip.net';

		function testOk(givenData: string, expected: string): void {
			const uri = utils.normalizeTarget(givenData, domain);

			expect(uri instanceof URI).toBeTruthy();
			expect(uri!.toString()).toEqual(expected);
		}

		testOk('%61lice', 'sip:alice@jssip.net');
		testOk('ALICE', 'sip:ALICE@jssip.net');
		testOk('alice@DOMAIN.com', 'sip:alice@domain.com');
		testOk('iñaki', 'sip:i%C3%B1aki@jssip.net');
		testOk('€€€', 'sip:%E2%82%AC%E2%82%AC%E2%82%AC@jssip.net');
		testOk('iñaki@aliax.net', 'sip:i%C3%B1aki@aliax.net');
		testOk('SIP:iñaki@aliax.net:7070', 'sip:i%C3%B1aki@aliax.net:7070');
		testOk('SIPs:iñaki@aliax.net:7070', 'sip:i%C3%B1aki@aliax.net:7070');
		testOk('ibc@gmail.com@aliax.net', 'sip:ibc%40gmail.com@aliax.net');
		testOk('alice-1:passwd', 'sip:alice-1:passwd@jssip.net');
		testOk('SIP:alice-2:passwd', 'sip:alice-2:passwd@jssip.net');
		testOk('sips:alice-2:passwd', 'sip:alice-2:passwd@jssip.net');
		testOk('alice-3:passwd@domain.COM', 'sip:alice-3:passwd@domain.com');
		testOk('SIP:alice-4:passwd@domain.COM', 'sip:alice-4:passwd@domain.com');
		testOk('sip:+1234@aliax.net', 'sip:+1234@aliax.net');
		testOk('+999', 'sip:+999@jssip.net');
		testOk('*999', 'sip:*999@jssip.net');
		testOk('#999/?:1234', 'sip:%23999/?:1234@jssip.net');
		testOk('tel:+12345678', 'sip:+12345678@jssip.net');
		testOk('tel:(+34)-944-43-89', 'sip:+349444389@jssip.net');
		testOk('+123.456.78-9', 'sip:+123456789@jssip.net');
		testOk('+ALICE-123.456.78-9', 'sip:+ALICE-123.456.78-9@jssip.net');
	});

	test('normalizeTarget() invalid targets', () => {
		const domain = 'jssip.net';

		function testError(givenData: unknown): void {
			expect(utils.normalizeTarget(givenData as string, domain)).toBe(
				undefined
			);
		}

		testError(undefined);
		testError(null);
		testError(NaN);
		testError(false);
		testError(true);
		testError('');
		testError('ibc@iñaki.com');
		testError('ibc@aliax.net;;;;;');

		expect(utils.normalizeTarget('alice')).toBe(undefined);
	});

	test('headerize()', () => {
		expect(utils.headerize('content-type')).toBe('Content-Type');
		expect(utils.headerize('CONTENT-TYPE')).toBe('Content-Type');
		expect(utils.headerize('call-id')).toBe('Call-ID');
		expect(utils.headerize('cseq')).toBe('CSeq');
		expect(utils.headerize('www-authenticate')).toBe('WWW-Authenticate');

		// `_` is part of the name rather than a separator. RFC 3261
		// section 25.1.
		expect(utils.headerize('X_Foo')).toBe('X_foo');
		expect(utils.headerize('__proto__')).toBe('__proto__');
	});
});

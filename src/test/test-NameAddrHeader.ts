import { NameAddrHeader } from '../NameAddrHeader.js';
import { URI } from '../URI.js';

import './include/common.js';

describe('NameAddrHeader', () => {
	test('new NameAddrHeader', () => {
		const uri = new URI('sip', 'alice', 'jssip.net');
		const name = new NameAddrHeader(uri, 'Alice æßð');

		expect(name.displayName).toBe('Alice æßð');
		expect(name.toString()).toBe('"Alice æßð" <sip:alice@jssip.net>');

		name.displayName = undefined;
		expect(name.toString()).toBe('<sip:alice@jssip.net>');

		name.displayName = 0;
		expect(name.toString()).toBe('"0" <sip:alice@jssip.net>');

		name.displayName = '';
		expect(name.toString()).toBe('<sip:alice@jssip.net>');

		name.setParam('Foo', null);
		expect(name.hasParam('FOO')).toBe(true);

		name.setParam('Baz', 123);
		expect(name.getParam('baz')).toBe('123');
		expect(name.toString()).toBe('<sip:alice@jssip.net>;foo;baz=123');

		expect(name.deleteParam('bAz')).toBe('123');

		name.clearParams();
		expect(name.toString()).toBe('<sip:alice@jssip.net>');

		const name2 = name.clone();

		expect(name2.toString()).toBe(name.toString());
		name2.displayName = '@ł€';
		expect(name2.displayName).toBe('@ł€');
	});
});

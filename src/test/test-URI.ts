import { NameAddrHeader, URI } from '../JsSIP';

import './include/common';

describe('URI', () => {
	test('new URI', () => {
		const uri = new URI(undefined, 'alice', 'jssip.net', 6060);

		expect(uri.scheme).toBe('sip');
		expect(uri.user).toBe('alice');
		expect(uri.host).toBe('jssip.net');
		expect(uri.port).toBe(6060);
		expect(uri.toString()).toBe('sip:alice@jssip.net:6060');
		expect(uri.toAor()).toBe('sip:alice@jssip.net');
		expect(uri.toAor(false)).toBe('sip:alice@jssip.net');
		expect(uri.toAor(true)).toBe('sip:alice@jssip.net:6060');

		uri.scheme = 'SIPS';
		expect(uri.scheme).toBe('sips');
		expect(uri.toAor()).toBe('sips:alice@jssip.net');
		uri.scheme = 'sip';

		uri.user = 'Iñaki ðđ';
		expect(uri.user).toBe('Iñaki ðđ');
		expect(uri.toString()).toBe('sip:I%C3%B1aki%20%C3%B0%C4%91@jssip.net:6060');
		expect(uri.toAor()).toBe('sip:I%C3%B1aki%20%C3%B0%C4%91@jssip.net');

		uri.user = '%61lice';
		expect(uri.toAor()).toBe('sip:alice@jssip.net');

		uri.user = undefined;
		expect(uri.user).toBeUndefined();
		expect(uri.toAor()).toBe('sip:jssip.net');
		uri.user = 'alice';

		// What an untyped JavaScript caller can still pass.
		expect(() => {
			uri.host = null as unknown as string;
		}).toThrow(TypeError);

		expect(() => {
			uri.host = { bar: 'foo' } as unknown as string;
		}).toThrow(TypeError);

		expect(uri.host).toBe('jssip.net');

		uri.host = 'VERSATICA.com';
		expect(uri.host).toBe('versatica.com');
		uri.host = 'jssip.net';

		uri.port = null;
		expect(uri.port).toBeNull();

		uri.port = undefined;
		expect(uri.port).toBeNull();

		uri.port = 'ABCD'; // Should become null.
		expect(uri.toString()).toBe('sip:alice@jssip.net');

		uri.port = '123ABCD'; // Should become 123.
		expect(uri.toString()).toBe('sip:alice@jssip.net:123');

		uri.port = 0;
		expect(uri.port).toBe(0);
		expect(uri.toString()).toBe('sip:alice@jssip.net:0');
		uri.port = null;

		expect(uri.hasParam('foo')).toBe(false);

		uri.setParam('Foo', null);
		expect(uri.hasParam('FOO')).toBe(true);

		uri.setParam('Baz', 123);
		expect(uri.getParam('baz')).toBe('123');
		expect(uri.toString()).toBe('sip:alice@jssip.net;foo;baz=123');

		uri.setParam('zero', 0);
		expect(uri.hasParam('ZERO')).toBe(true);
		expect(uri.getParam('ZERO')).toBe('0');
		expect(uri.toString()).toBe('sip:alice@jssip.net;foo;baz=123;zero=0');
		expect(uri.deleteParam('ZERO')).toBe('0');

		expect(uri.deleteParam('baZ')).toBe('123');
		expect(uri.deleteParam('NOO')).toBeUndefined();
		expect(uri.toString()).toBe('sip:alice@jssip.net;foo');

		uri.clearParams();
		expect(uri.toString()).toBe('sip:alice@jssip.net');

		expect(uri.hasHeader('foo')).toBe(false);

		uri.setHeader('Foo', 'LALALA');
		expect(uri.hasHeader('FOO')).toBe(true);
		expect(uri.getHeader('FOO')).toEqual(['LALALA']);
		expect(uri.toString()).toBe('sip:alice@jssip.net?Foo=LALALA');

		uri.setHeader('bAz', ['ABC-1', 'ABC-2']);
		expect(uri.getHeader('baz')).toEqual(['ABC-1', 'ABC-2']);
		expect(uri.toString()).toBe(
			'sip:alice@jssip.net?Foo=LALALA&Baz=ABC-1&Baz=ABC-2'
		);

		expect(uri.deleteHeader('baZ')).toEqual(['ABC-1', 'ABC-2']);
		expect(uri.deleteHeader('NOO')).toBeUndefined();

		uri.clearHeaders();
		expect(uri.toString()).toBe('sip:alice@jssip.net');

		const uri2 = uri.clone();

		expect(uri2.toString()).toBe(uri.toString());
		uri2.user = 'popo';
		expect(uri2.user).toBe('popo');
		expect(uri.user).toBe('alice');
	});

	test('a user with a literal percent sign is serialized', () => {
		const uri = URI.parse('sip:alice%25@example.com')!;

		expect(uri.user).toBe('alice%');
		expect(uri.toString()).toBe('sip:alice%25@example.com');
		expect(uri.toAor()).toBe('sip:alice%25@example.com');
	});

	// The constructor has always taken plain objects, and now also takes the
	// maps the URI holds them in.
	test('the parameters and headers are given as objects or as maps', () => {
		const fromObjects = new URI('sip', 'alice', 'jssip.net', null, {
			transport: 'ws',
		});

		const fromMaps = new URI(
			'sip',
			'alice',
			'jssip.net',
			null,
			new Map([['transport', 'ws']])
		);

		expect(fromObjects.toString()).toBe('sip:alice@jssip.net;transport=ws');
		expect(fromMaps.toString()).toBe(fromObjects.toString());

		expect(
			new URI('sip', 'alice', 'jssip.net', null, null, {
				Foo: ['bar'],
			}).toString()
		).toBe('sip:alice@jssip.net?Foo=bar');

		expect(new NameAddrHeader(fromMaps, 'Alice', { tag: '1' }).toString()).toBe(
			'"Alice" <sip:alice@jssip.net;transport=ws>;tag=1'
		);
	});

	// The parameters and headers are named by whoever wrote the URI, so a
	// name that `Object.prototype` also holds is a name like any other.
	test.each(['__proto__', 'constructor'])(
		'a parameter named %s is held like any other',
		name => {
			const uri = new URI('sip', 'alice', 'jssip.net');

			expect(uri.hasParam(name)).toBe(false);
			expect(uri.getParam(name)).toBeUndefined();

			uri.setParam(name, 'lala');

			expect(uri.hasParam(name)).toBe(true);
			expect(uri.getParam(name)).toBe('lala');
			expect(uri.toString()).toBe(`sip:alice@jssip.net;${name}=lala`);
			expect(uri.clone().getParam(name)).toBe('lala');
			expect(uri.deleteParam(name)).toBe('lala');
			expect(uri.hasParam(name)).toBe(false);
		}
	);

	test.each(['__proto__', 'constructor'])(
		'a header named %s is held like any other',
		name => {
			const uri = new URI('sip', 'alice', 'jssip.net');

			expect(uri.hasHeader(name)).toBe(false);
			expect(uri.getHeader(name)).toBeUndefined();

			uri.setHeader(name, 'lala');

			expect(uri.hasHeader(name)).toBe(true);
			expect(uri.getHeader(name)).toEqual(['lala']);
			expect(uri.clone().getHeader(name)).toEqual(['lala']);
			expect(uri.deleteHeader(name)).toEqual(['lala']);
			expect(uri.hasHeader(name)).toBe(false);
		}
	);
});

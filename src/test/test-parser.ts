import * as grammar from '../grammar.js';
import { NameAddrHeader } from '../NameAddrHeader.js';
import { parseMessage } from '../parser.js';
import type { IncomingRequest, IncomingResponse } from '../SIPMessage.js';
import { UA } from '../UA.js';
import { URI } from '../URI.js';
import { WebSocketHandler } from '../WebSocketHandler.js';
import * as consts from './include/consts.js';
import { expectDefined, expectParsed } from './include/expect.js';

import './include/common.js';

/**
 * A response carrying the given header field lines, on the wire.
 */
function response(...headers: string[]): string {
	return [
		'SIP/2.0 200 OK',
		'Via: SIP/2.0/TCP useragent.cisco.com;branch=z9hG4bK-a111',
		'From: <sip:alice@atlanta.com>;tag=9802748',
		'To: <sip:bob@biloxi.com>;tag=314159',
		'Call-ID: 245780247857024504',
		'CSeq: 1 OPTIONS',
		...headers,
		'Content-Length: 0',
		'',
		'',
	].join('\r\n');
}

function parse(data: string): IncomingRequest | IncomingResponse {
	const ua = new UA(
		consts.uaConfiguration({
			sockets: new WebSocketHandler(consts.SOCKET_DESCRIPTION.url),
		})
	);

	const message = parseMessage(data, ua);

	if (!message) {
		throw new Error('parseMessage() did not return a message');
	}

	return message;
}

describe('parser', () => {
	test('parse URI', () => {
		const data =
			'SIP:%61liCE@versaTICA.Com:6060;TRansport=TCp;Foo=ABc;baz?X-Header-1=AaA1&X-Header-2=BbB&x-header-1=AAA2';
		const uri = URI.parse(data);

		// Parsed data.
		expectDefined(uri);
		expect(uri instanceof URI).toBeTruthy();
		expect(uri.scheme).toBe('sip');
		expect(uri.user).toBe('aliCE');
		expect(uri.host).toBe('versatica.com');
		expect(uri.port).toBe(6060);
		expect(uri.hasParam('transport')).toBe(true);
		expect(uri.hasParam('nooo')).toBe(false);
		expect(uri.getParam('transport')).toBe('tcp');
		expect(uri.getParam('foo')).toBe('ABc');
		expect(uri.getParam('baz')).toBe(null);
		expect(uri.getParam('nooo')).toBe(undefined);
		expect(uri.getHeader('x-header-1')).toEqual(['AaA1', 'AAA2']);
		expect(uri.getHeader('X-HEADER-2')).toEqual(['BbB']);
		expect(uri.getHeader('nooo')).toBe(undefined);
		expect(uri.toString()).toBe(
			'sip:aliCE@versatica.com:6060;transport=tcp;foo=ABc;baz?X-Header-1=AaA1&X-Header-1=AAA2&X-Header-2=BbB'
		);
		expect(uri.toAor()).toBe('sip:aliCE@versatica.com');

		// Alter data.
		uri.user = 'Iñaki:PASSWD';
		expect(uri.user).toBe('Iñaki:PASSWD');
		expect(uri.deleteParam('foo')).toBe('ABc');
		expect(uri.deleteHeader('x-header-1')).toEqual(['AaA1', 'AAA2']);
		expect(uri.toString()).toBe(
			'sip:I%C3%B1aki:PASSWD@versatica.com:6060;transport=tcp;baz?X-Header-2=BbB'
		);
		expect(uri.toAor()).toBe('sip:I%C3%B1aki:PASSWD@versatica.com');
		uri.clearParams();
		uri.clearHeaders();
		uri.port = undefined;
		expect(uri.toString()).toBe('sip:I%C3%B1aki:PASSWD@versatica.com');
		expect(uri.toAor()).toBe('sip:I%C3%B1aki:PASSWD@versatica.com');
	});

	test('parse NameAddr', () => {
		const data =
			' "Iñaki ðđøþ foo \\"bar\\" \\\\\\\\ \\\\ \\\\d \\\\\\\\d \\\\\' \\\\\\"sdf\\\\\\"" ' +
			'<SIP:%61liCE@versaTICA.Com:6060;TRansport=TCp;Foo=ABc;baz?X-Header-1=AaA1&X-Header-2=BbB&x-header-1=AAA2>;QWE=QWE;ASd';
		const name = NameAddrHeader.parse(data);

		// Parsed data.
		expectDefined(name);
		expect(name instanceof NameAddrHeader).toBeTruthy();
		expect(name.displayName).toBe(
			'Iñaki ðđøþ foo "bar" \\\\ \\ \\d \\\\d \\\' \\"sdf\\"'
		);
		expect(name.hasParam('qwe')).toBe(true);
		expect(name.hasParam('asd')).toBe(true);
		expect(name.hasParam('nooo')).toBe(false);
		expect(name.getParam('qwe')).toBe('QWE');
		expect(name.getParam('asd')).toBe(null);

		const uri = name.uri;

		expectDefined(uri);
		expect(uri instanceof URI).toBeTruthy();
		expect(uri.scheme).toBe('sip');
		expect(uri.user).toBe('aliCE');
		expect(uri.host).toBe('versatica.com');
		expect(uri.port).toBe(6060);
		expect(uri.hasParam('transport')).toBe(true);
		expect(uri.hasParam('nooo')).toBe(false);
		expect(uri.getParam('transport')).toBe('tcp');
		expect(uri.getParam('foo')).toBe('ABc');
		expect(uri.getParam('baz')).toBe(null);
		expect(uri.getParam('nooo')).toBe(undefined);
		expect(uri.getHeader('x-header-1')).toEqual(['AaA1', 'AAA2']);
		expect(uri.getHeader('X-HEADER-2')).toEqual(['BbB']);
		expect(uri.getHeader('nooo')).toBe(undefined);

		// Alter data.
		name.displayName = 'Foo Bar';
		expect(name.displayName).toBe('Foo Bar');
		name.displayName = undefined;
		expect(name.displayName).toBeUndefined();
		expect(name.toString()).toBe(
			'<sip:aliCE@versatica.com:6060;transport=tcp;foo=ABc;baz?X-Header-1=AaA1&X-Header-1=AAA2&X-Header-2=BbB>;qwe=QWE;asd'
		);
		uri.user = 'Iñaki:PASSWD';
		expect(uri.toAor()).toBe('sip:I%C3%B1aki:PASSWD@versatica.com');
	});

	test('parse invalid NameAddr with non UTF-8 characters', () => {
		const buffer = Buffer.from([0xc0]);
		const data = `"${buffer.toString()}"<sip:foo@bar.com>`;
		const name = NameAddrHeader.parse(data);

		// Parsed data.
		expectDefined(name);
		expect(name instanceof NameAddrHeader).toBeTruthy();
		expect(name.displayName).toBe(buffer.toString());

		const uri = name.uri;

		expectDefined(uri);
		expect(uri instanceof URI).toBeTruthy();
		expect(uri.scheme).toBe('sip');
		expect(uri.user).toBe('foo');
		expect(uri.host).toBe('bar.com');
		expect(uri.port).toBe(undefined);
	});

	test('parse NameAddr with token displayName', () => {
		const data =
			'Foo    Foo Bar\tBaz<SIP:%61liCE@versaTICA.Com:6060;TRansport=TCp;Foo=ABc;baz?X-Header-1=AaA1&X-Header-2=BbB&x-header-1=AAA2>;QWE=QWE;ASd';
		const name = NameAddrHeader.parse(data);

		// Parsed data.
		expectDefined(name);
		expect(name instanceof NameAddrHeader).toBeTruthy();
		expect(name.displayName).toBe('Foo Foo Bar Baz');
	});

	test('parse NameAddr with no space between DQUOTE and LAQUOT', () => {
		const data =
			'"Foo"<SIP:%61liCE@versaTICA.Com:6060;TRansport=TCp;Foo=ABc;baz?X-Header-1=AaA1&X-Header-2=BbB&x-header-1=AAA2>;QWE=QWE;ASd';
		const name = NameAddrHeader.parse(data);

		// Parsed data.
		expectDefined(name);
		expect(name instanceof NameAddrHeader).toBeTruthy();
		expect(name.displayName).toBe('Foo');
	});

	test('parse NameAddr with no displayName', () => {
		const data =
			'<SIP:%61liCE@versaTICA.Com:6060;TRansport=TCp;Foo=ABc;baz?X-Header-1=AaA1&X-Header-2=BbB&x-header-1=AAA2>;QWE=QWE;ASd';
		const name = NameAddrHeader.parse(data);

		// Parsed data.
		expectDefined(name);
		expect(name instanceof NameAddrHeader).toBeTruthy();
		expect(name.displayName).toBe(undefined);
	});

	test('parse multiple Contact', () => {
		const data =
			'"Iñaki @ł€" <SIP:+1234@ALIAX.net;Transport=WS>;+sip.Instance="abCD", sip:bob@biloxi.COM;headerParam, <sip:DOMAIN.com:5>';
		const contacts = grammar.parse(data, 'Contact');

		expectParsed(contacts);
		expect(contacts instanceof Array).toBeTruthy();
		expect(contacts.length).toBe(3);
		const c1 = contacts[0]!.parsed;
		const c2 = contacts[1]!.parsed;
		const c3 = contacts[2]!.parsed;

		// Parsed data.
		expect(c1 instanceof NameAddrHeader).toBeTruthy();
		expect(c1.displayName).toBe('Iñaki @ł€');
		expect(c1.hasParam('+sip.instance')).toBe(true);
		expect(c1.hasParam('nooo')).toBe(false);
		expect(c1.getParam('+SIP.instance')).toBe('"abCD"');
		expect(c1.getParam('nooo')).toBe(undefined);
		expect(c1.uri instanceof URI).toBeTruthy();
		expect(c1.uri.scheme).toBe('sip');
		expect(c1.uri.user).toBe('+1234');
		expect(c1.uri.host).toBe('aliax.net');
		expect(c1.uri.port).toBe(undefined);
		expect(c1.uri.getParam('transport')).toBe('ws');
		expect(c1.uri.getParam('foo')).toBe(undefined);
		expect(c1.uri.getHeader('X-Header')).toBe(undefined);
		expect(c1.toString()).toBe(
			'"Iñaki @ł€" <sip:+1234@aliax.net;transport=ws>;+sip.instance="abCD"'
		);

		// Alter data.
		c1.displayName = '€€€';
		expect(c1.displayName).toBe('€€€');
		c1.uri.user = '+999';
		expect(c1.uri.user).toBe('+999');
		c1.setParam('+sip.instance', '"zxCV"');
		expect(c1.getParam('+SIP.instance')).toBe('"zxCV"');
		c1.setParam('New-Param', null);
		expect(c1.hasParam('NEW-param')).toBe(true);
		c1.uri.setParam('New-Param', null);
		expect(c1.toString()).toBe(
			'"€€€" <sip:+999@aliax.net;transport=ws;new-param>;+sip.instance="zxCV";new-param'
		);

		// Parsed data.
		expect(c2 instanceof NameAddrHeader).toBeTruthy();
		expect(c2.displayName).toBe(undefined);
		expect(c2.hasParam('HEADERPARAM')).toBe(true);
		expect(c2.uri instanceof URI).toBeTruthy();
		expect(c2.uri.scheme).toBe('sip');
		expect(c2.uri.user).toBe('bob');
		expect(c2.uri.host).toBe('biloxi.com');
		expect(c2.uri.port).toBe(undefined);
		expect(c2.uri.hasParam('headerParam')).toBe(false);
		expect(c2.toString()).toBe('<sip:bob@biloxi.com>;headerparam');

		// Alter data.
		c2.displayName = '@ł€ĸłæß';
		expect(c2.toString()).toBe('"@ł€ĸłæß" <sip:bob@biloxi.com>;headerparam');

		// Parsed data.
		expect(c3 instanceof NameAddrHeader).toBeTruthy();
		expect(c3.displayName).toBe(undefined);
		expect(c3.uri instanceof URI).toBeTruthy();
		expect(c3.uri.scheme).toBe('sip');
		expect(c3.uri.user).toBe(undefined);
		expect(c3.uri.host).toBe('domain.com');
		expect(c3.uri.port).toBe(5);
		expect(c3.uri.hasParam('nooo')).toBe(false);
		expect(c3.toString()).toBe('<sip:domain.com:5>');

		// Alter data.
		c3.uri.setParam('newUriParam', 'zxCV');
		c3.setParam('newHeaderParam', 'zxCV');
		expect(c3.toString()).toBe(
			'<sip:domain.com:5;newuriparam=zxCV>;newheaderparam=zxCV'
		);
	});

	test('parse Via', () => {
		let data =
			'SIP /  3.0 \r\n / UDP [1:ab::FF]:6060 ;\r\n  BRanch=1234;Param1=Foo;paRAM2;param3=Bar';
		let via = grammar.parse(data, 'Via');

		expectParsed(via);
		expect(via.protocol).toBe('SIP');
		expect(via.transport).toBe('UDP');
		expect(via.host).toBe('[1:ab::FF]');
		expect(via.hostType).toBe('IPv6');
		expect(via.port).toBe(6060);
		expect(via.branch).toBe('1234');
		expect(via.params).toEqual(
			new Map([
				['param1', 'Foo'],
				['param2', undefined],
				['param3', 'Bar'],
			])
		);

		data =
			'SIP /  3.0 \r\n / UDP [1:ab::FF]:6060 ;\r\n  BRanch=1234;rport=1111;Param1=Foo;paRAM2;param3=Bar';
		via = grammar.parse(data, 'Via');

		expectParsed(via);
		expect(via.protocol).toBe('SIP');
		expect(via.transport).toBe('UDP');
		expect(via.host).toBe('[1:ab::FF]');
		expect(via.hostType).toBe('IPv6');
		expect(via.port).toBe(6060);
		expect(via.branch).toBe('1234');
		expect(via.rport).toBe(1111);
		expect(via.params).toEqual(
			new Map([
				['param1', 'Foo'],
				['param2', undefined],
				['param3', 'Bar'],
			])
		);

		data =
			'SIP /  3.0 \r\n / UDP [1:ab::FF]:6060 ;\r\n  BRanch=1234;rport;Param1=Foo;paRAM2;param3=Bar';
		via = grammar.parse(data, 'Via');

		expectParsed(via);
		expect(via.protocol).toBe('SIP');
		expect(via.transport).toBe('UDP');
		expect(via.host).toBe('[1:ab::FF]');
		expect(via.hostType).toBe('IPv6');
		expect(via.port).toBe(6060);
		expect(via.branch).toBe('1234');
		expect(via.rport).toBe(undefined);
		expect(via.params).toEqual(
			new Map([
				['param1', 'Foo'],
				['param2', undefined],
				['param3', 'Bar'],
			])
		);
	});

	// NOTE: `maddr` says where to send, not who to address. The rule that
	// reads it used to record the host of the message too.
	describe('a parameter that carries a host', () => {
		test('a URI keeps its own host', () => {
			const uri = URI.parse(
				'sip:bob@biloxi.example.com;maddr=edge.atlanta.example.net'
			);

			expectDefined(uri);
			expect(uri.host).toBe('biloxi.example.com');
			expect(uri.getParam('maddr')).toBe('edge.atlanta.example.net');
			expect(uri.toString()).toBe(
				'sip:bob@biloxi.example.com;maddr=edge.atlanta.example.net'
			);
		});

		test('a Via keeps its own host and host type', () => {
			const via = grammar.parse(
				'SIP/2.0/WSS alice.example.com;branch=z9hG4bK1;maddr=203.0.113.7',
				'Via'
			);

			expectParsed(via);
			expect(via.host).toBe('alice.example.com');
			expect(via.hostType).toBe('domain');
			expect(via.maddr).toBe('203.0.113.7');
		});

		test('a received parameter does not change the host type', () => {
			const via = grammar.parse(
				'SIP/2.0/WSS df7jal23ls0d.invalid;branch=z9;received=5.6.7.8',
				'Via'
			);

			expectParsed(via);
			expect(via.host).toBe('df7jal23ls0d.invalid');
			expect(via.hostType).toBe('domain');
			expect(via.received).toBe('5.6.7.8');
		});

		test('a generic parameter does not change the host', () => {
			const via = grammar.parse(
				'SIP/2.0/UDP host.example.com;branch=z9;foo=[2001:DB8::1]',
				'Via'
			);

			expectParsed(via);
			expect(via.host).toBe('host.example.com');
			expect(via.hostType).toBe('domain');
		});

		test('a Contact keeps the host of its URI', () => {
			const contacts = grammar.parse(
				'<sip:bob@biloxi.example.com;maddr=edge.example.net>;expires=60',
				'Contact'
			);

			expectParsed(contacts);
			expect(contacts[0]!.parsed.uri.host).toBe('biloxi.example.com');
		});

		test('a Request-URI keeps its host', () => {
			const line = grammar.parse(
				'INVITE sip:bob@biloxi.example.com;maddr=192.0.2.4 SIP/2.0',
				'Request_Response'
			);

			expectParsed(line);

			if (!('method' in line)) {
				throw new Error('the first line was not read as a request line');
			}

			expect(line.uri?.host).toBe('biloxi.example.com');
		});
	});

	describe('URI parameters', () => {
		// The rule of the known values used to match the start of these.
		test.each([
			'transport=tls-sctp',
			'transport=udplite',
			'transport=TCP',
			'user=phone',
			'user=iphone',
			'user=phone-context',
			'lr',
			'lrfoo=bar',
			'ttl=15',
		])('%s', param => {
			const uri = URI.parse(`sip:bob@example.com;${param};foo=1`);

			expectDefined(uri);

			const [name, value] = param.split('=');

			expect(uri.getParam(name!)).toBe(value?.toLowerCase() ?? null);
			expect(uri.getParam('foo')).toBe('1');
		});

		test('lr may carry a value, which is not kept', () => {
			const uri = URI.parse('sip:proxy.example.com;lr=on;foo=1');

			expectDefined(uri);
			expect(uri.getParam('lr')).toBe(null);
			expect(uri.getParam('foo')).toBe('1');
		});

		test('the ttl of a URI is not a parameter of the header field', () => {
			const contacts = grammar.parse(
				'<sip:bob@example.com;maddr=224.0.1.75;ttl=15>;expires=60',
				'Contact'
			);

			expectParsed(contacts);

			const { parsed } = contacts[0]!;

			expect(parsed.hasParam('ttl')).toBe(false);
			expect(parsed.getParam('expires')).toBe('60');
			expect(parsed.uri.getParam('ttl')).toBe('15');
		});
	});

	// RFC 4168 section 8.
	test('parse a Via over TLS-SCTP', () => {
		const via = grammar.parse(
			'SIP/2.0/TLS-SCTP example.com;branch=z9hG4bK1',
			'Via'
		);

		expectParsed(via);
		expect(via.transport).toBe('TLS-SCTP');
		expect(via.host).toBe('example.com');
	});

	test('parse CSeq', () => {
		const data = '123456  CHICKEN';
		const cseq = grammar.parse(data, 'CSeq');

		expectParsed(cseq);
		expect(cseq.value).toBe(123456);
		expect(cseq.method).toBe('CHICKEN');
	});

	test('parse authentication challenge', () => {
		const data =
			'Digest realm =  "[1:ABCD::abc]", nonce =  "31d0a89ed7781ce6877de5cb032bf114", qop="AUTH,autH-INt", algorithm =  md5  ,  stale =  TRUE , opaque = "00000188"';
		const auth = grammar.parse(data, 'challenge');

		expectParsed(auth);
		expect(auth.realm).toBe('[1:ABCD::abc]');
		expect(auth.nonce).toBe('31d0a89ed7781ce6877de5cb032bf114');
		expect(auth.qop).toEqual(['auth', 'auth-int']);
		expect(auth.algorithm).toBe('MD5');
		expect(auth.stale).toBe(true);
		expect(auth.opaque).toBe('00000188');
	});

	// RFC 3261 section 20.44. The URIs used to be read with the URI rules,
	// and that left their scheme, host and port on the challenge.
	test('the domain of a challenge is a list of URIs', () => {
		const data =
			'Digest realm="a", domain="sip://p1.example.com:5060/x  sip:p2.example.com", nonce="c"';
		const auth = grammar.parse(data, 'challenge');

		expectParsed(auth);
		expect(auth.domain).toEqual([
			'sip://p1.example.com:5060/x',
			'sip:p2.example.com',
		]);
		expect(auth).not.toHaveProperty('scheme');
		expect(auth).not.toHaveProperty('host');
		expect(auth).not.toHaveProperty('port');
	});

	test('parse Event', () => {
		const data = 'Presence;Param1=QWe;paraM2';
		const event = grammar.parse(data, 'Event');

		expectParsed(event);
		expect(event.event).toBe('presence');
		expect(event.params).toEqual(
			new Map([
				['param1', 'QWe'],
				['param2', undefined],
			])
		);
	});

	test('parse Session-Expires', () => {
		let data, sessionExpires;

		data = '180;refresher=uac';
		sessionExpires = grammar.parse(data, 'Session_Expires');

		expectParsed(sessionExpires);
		expect(sessionExpires.expires).toBe(180);
		expect(sessionExpires.refresher).toBe('uac');

		data = '210  ;   refresher  =  UAS ; foo  =  bar';
		sessionExpires = grammar.parse(data, 'Session_Expires');

		expectParsed(sessionExpires);
		expect(sessionExpires.expires).toBe(210);
		expect(sessionExpires.refresher).toBe('uas');
	});

	test('parse Subscription-State', () => {
		let data, state;

		data = 'active;expires=600';
		state = grammar.parse(data, 'Subscription_State');

		expectParsed(state);
		expect(state.state).toBe('active');
		expect(state.expires).toBe(600);

		// RFC 6665 section 8.2.1.
		data = 'terminated;reason=Timeout;retry-after=30';
		state = grammar.parse(data, 'Subscription_State');

		expectParsed(state);
		expect(state.state).toBe('terminated');
		expect(state.reason).toBe('Timeout');
		expect(state.retryAfter).toBe(30);
		expect(state.params).toBe(undefined);

		data = 'pending';
		state = grammar.parse(data, 'Subscription_State');

		expectParsed(state);
		expect(state.state).toBe('pending');
		expect(state.expires).toBe(undefined);
	});

	test('parse absoluteURI', () => {
		let data, uri;

		data = 'wss://example.com:8443/ws';
		uri = grammar.parse(data, 'absoluteURI');

		expectParsed(uri);
		expect(uri.scheme).toBe('wss');
		expect(uri.host).toBe('example.com');
		expect(uri.port).toBe(8443);
		// The port is not a password, however much the two look alike while
		// a userinfo that is not there is being tried.
		expect(uri.password).toBe(undefined);

		data = 'ws://user@host/ws';
		uri = grammar.parse(data, 'absoluteURI');

		expectParsed(uri);
		expect(uri.user).toBe('user');
		expect(uri.host).toBe('host');

		data = 'ws://user:pass@host/ws';
		uri = grammar.parse(data, 'absoluteURI');

		expectParsed(uri);
		expect(uri.password).toBe('pass');
		expect(uri.host).toBe('host');

		// The "@" belongs to the `userinfo` rule, so a second one is not an
		// authority.
		expect(grammar.parse('ws://user@@host/ws', 'absoluteURI')).toBe(-1);
	});

	test('parse Reason', () => {
		let data, reason;

		data = 'SIP  ; cause = 488 ; text = "Wrong SDP"';
		reason = grammar.parse(data, 'Reason');

		expectParsed(reason);
		expect(reason.protocol).toBe('sip');
		expect(reason.cause).toBe(488);
		expect(reason.text).toBe('Wrong SDP');

		data = 'ISUP; cause=500 ; LALA = foo';
		reason = grammar.parse(data, 'Reason');

		expectParsed(reason);
		expect(reason.protocol).toBe('isup');
		expect(reason.cause).toBe(500);
		expect(reason.text).toBe(undefined);
		expect(reason.params?.get('lala')).toBe('foo');
	});

	test('parse host', () => {
		let data, parsed;

		data = 'versatica.com';
		parsed = grammar.parse(data, 'host');
		expectParsed(parsed);
		expect(parsed.hostType).toBe('domain');

		data = 'myhost123';
		parsed = grammar.parse(data, 'host');
		expectParsed(parsed);
		expect(parsed.hostType).toBe('domain');

		data = '1.2.3.4';
		parsed = grammar.parse(data, 'host');
		expectParsed(parsed);
		expect(parsed.hostType).toBe('IPv4');

		data = '[1:0:fF::432]';
		parsed = grammar.parse(data, 'host');
		expectParsed(parsed);
		expect(parsed.hostType).toBe('IPv6');

		data = '1.2.3.444';
		expect(grammar.parse(data, 'host')).toBe(-1);

		data = 'iñaki.com';
		expect(grammar.parse(data, 'host')).toBe(-1);

		data = '1.2.3.bar.qwe-asd.foo';
		parsed = grammar.parse(data, 'host');
		expectParsed(parsed);
		expect(parsed.hostType).toBe('domain');

		data = '1.2.3.4.bar.qwe-asd.foo';
		parsed = grammar.parse(data, 'host');
		expectParsed(parsed);
		expect(parsed.hostType).toBe('domain');
	});

	test('parse Refer-To', () => {
		let data, parsed;

		data = 'sip:alice@versatica.com';
		parsed = grammar.parse(data, 'Refer_To');
		expectParsed(parsed);
		expect(parsed.uri.scheme).toBe('sip');
		expect(parsed.uri.user).toBe('alice');
		expect(parsed.uri.host).toBe('versatica.com');

		data = '<sip:bob@versatica.com?Accept-Contact=sip:bobsdesk.versatica.com>';
		parsed = grammar.parse(data, 'Refer_To');
		expectParsed(parsed);
		expect(parsed.uri.scheme).toBe('sip');
		expect(parsed.uri.user).toBe('bob');
		expect(parsed.uri.host).toBe('versatica.com');
		expect(parsed.uri.hasHeader('Accept-Contact')).toBe(true);
	});

	test('parse Replaces', () => {
		const data = '5t2gpbrbi72v79p1i8mr;to-tag=03aq91cl9n;from-tag=kun98clbf7';
		const parsed = grammar.parse(data, 'Replaces');

		expectParsed(parsed);
		expect(parsed.callId).toBe('5t2gpbrbi72v79p1i8mr');
		expect(parsed.toTag).toBe('03aq91cl9n');
		expect(parsed.fromTag).toBe('kun98clbf7');
	});

	test('parse Status Line', () => {
		const data = 'SIP/2.0 420 Bad Extension';
		const parsed = grammar.parse(data, 'Status_Line');

		expectParsed(parsed);
		expect(parsed.statusCode).toBe(420);
	});

	test('parse message', () => {
		const data =
			// eslint-disable-next-line no-multi-str
			'INVITE sip:bob@biloxi.com SIP/2.0\r\n\
Via: SIP/2.0/TCP useragent.cisco.com;branch=z9hG4bK-a111\r\n\
To: <sip:bob@biloxi.com>\r\n\
From: "Anonymous" <sip:anonymous@anonymous.invalid>;tag=9802748\r\n\
Call-ID: 245780247857024504\r\n\
CSeq: 1 INVITE\r\n\
Max-Forwards: 70\r\n\
Privacy: id\r\n\
P-Preferred-Identity: "Cullen Jennings" <sip:fluffy@cisco.com>\r\n\r\n';

		const ua = new UA(
			consts.uaConfiguration({
				sockets: new WebSocketHandler(consts.SOCKET_DESCRIPTION.url),
			})
		);

		const message = parseMessage(data, ua);

		if (!message) {
			throw new Error('parseMessage() did not return a message');
		}

		expect(message.hasHeader('P-Preferred-Identity')).toBe(true);

		const pai = message.getHeader('P-Preferred-Identity');

		expectDefined(pai);

		const nameAddress = NameAddrHeader.parse(pai);

		expectDefined(nameAddress);

		expect(nameAddress instanceof NameAddrHeader).toBeTruthy();
		expect(nameAddress.uri.user).toBe('fluffy');
		expect(nameAddress.uri.host).toBe('cisco.com');

		expect(message.hasHeader('Privacy')).toBe(true);
		expect(message.getHeader('Privacy')).toBe('id');
	});

	describe('parseHeader()', () => {
		test('the name picks the type, however it is written', () => {
			const message = parse(response('Contact: <sip:bob@biloxi.com>;q=0.5'));

			expect(message.parseHeader('via')?.branch).toBe('z9hG4bK-a111');
			expect(message.parseHeader('Via')?.transport).toBe('TCP');
			expect(message.parseHeader('CSeq')?.value).toBe(1);
			expect(message.parseHeader('from')?.getParam('tag')).toBe('9802748');
		});

		// NOTE: `IncomingMessageBuilder` parses the whole field and keeps each
		// value on its own header. This is one value, not the array the
		// `Contact` rule gives.
		test('a Contact is one value of the header field', () => {
			const message = parse(response('Contact: <sip:a@b.com>, <sip:c@d.com>'));

			const first = message.parseHeader('contact');
			const second = message.parseHeader('contact', 1);

			expect(first).toBeInstanceOf(NameAddrHeader);
			expect(first?.uri.user).toBe('a');
			expect(second?.uri.user).toBe('c');
		});

		test('a header field the grammar does not know gives undefined', () => {
			const message = parse(response('X-Foo: bar'));

			expect(message.hasHeader('X-Foo')).toBe(true);
			expect(message.parseHeader('X-Foo')).toBe(undefined);
		});

		test('a Contact that was not read on arrival parses itself', () => {
			const message = parse(response('Contact: <sip:a@b.com>'));

			message.addHeader('contact', '"C" <sip:c@d.com>;expires=60');

			const added = message.parseHeader('contact', 1);

			expect(added).toBeInstanceOf(NameAddrHeader);
			expect(added?.uri.user).toBe('c');
			expect(added?.getParam('expires')).toBe('60');
		});

		test('a Route carries one value per entry', () => {
			const message = parse(
				response('Route: <sip:p1.example.com;lr>, <sip:p2.example.com;lr>')
			);

			expect(message.getHeaders('route')).toEqual([
				'<sip:p1.example.com;lr>',
				'<sip:p2.example.com;lr>',
			]);
			expect(message.parseHeader('route')?.uri.host).toBe('p1.example.com');
			expect(message.parseHeader('route', 1)?.uri.host).toBe('p2.example.com');
		});

		// NOTE: A header field the builder reads would make the whole message
		// invalid. This is one it leaves alone.
		test('a header field that cannot be parsed gives undefined', () => {
			const message = parse(response('Expires: not a number'));

			expect(message.hasHeader('Expires')).toBe(true);
			expect(message.parseHeader('expires')).toBe(undefined);
		});
	});

	// RFC 3261 7.3.1: "Header fields can be extended over multiple lines by
	// preceding each extra line with at least one SP or horizontal tab (HT)."
	test('a line starting with SP or HTAB continues the header field', () => {
		const message = parse(
			response(
				'Subject: I know you are there,',
				' pick up the phone',
				'\tand talk to me'
			)
		);

		expect(message.getHeader('Subject')).toBe(
			'I know you are there,\r\n pick up the phone\r\n\tand talk to me'
		);
	});

	test('a line starting with anything else does not', () => {
		// A bare LF is whitespace to JavaScript but not to SIP, and taking it
		// for a continuation would leave a CRLF inside the value, where it
		// reads as a header field of its own to whoever writes the value back
		// out.
		const message = parse(response('X-Foo: harmless\r\n\nEvil: injected'));

		expect(message.getHeader('X-Foo')).toBe('harmless');
	});
});

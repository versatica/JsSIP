import * as grammar from '../grammar.js';
import { StartRules } from '../GrammarParser.js';
import { NameAddrHeader } from '../NameAddrHeader.js';
import { URI } from '../URI.js';
import { headerize } from '../utils.js';
import { expectParsed } from './include/expect.js';

import './include/common.js';

type Rule = keyof grammar.GrammarResults;

/**
 * The members of the given result, sorted.
 */
function membersOf(parsed: object): string[] {
	return Object.keys(parsed).sort();
}

/**
 * Rules that collect their result in a plain object. Each text sets every
 * member the rule can set.
 */
const objectRules: { rule: Rule; input: string; members: string[] }[] = [
	{
		rule: 'Via',
		input:
			'SIP/2.0/UDP atlanta.com:5060;branch=z9hG4bK1;ttl=5;received=1.2.3.4' +
			';rport=99;maddr=10.0.0.9;foo=bar',
		members: [
			'branch',
			'host',
			'hostType',
			'maddr',
			'params',
			'port',
			'protocol',
			'received',
			'rport',
			'transport',
			'ttl',
		],
	},
	{
		rule: 'CSeq',
		input: '314 INVITE',
		members: ['method', 'value'],
	},
	{
		rule: 'Event',
		input: 'presence;id=1',
		members: ['event', 'params'],
	},
	{
		rule: 'Replaces',
		input: 'abc123;to-tag=1;from-tag=2;early-only;foo=bar',
		members: ['callId', 'earlyOnly', 'fromTag', 'params', 'toTag'],
	},
	{
		rule: 'Session_Expires',
		input: '1800;refresher=uac;foo=bar',
		members: ['expires', 'params', 'refresher'],
	},
	{
		rule: 'Subscription_State',
		input: 'terminated;reason=timeout;expires=600;retry-after=30;foo=bar',
		members: ['expires', 'params', 'reason', 'retryAfter', 'state'],
	},
	{
		rule: 'Reason',
		input: 'SIP;cause=200;text="Call completed elsewhere";foo=bar',
		members: ['cause', 'params', 'protocol', 'text'],
	},

	{
		rule: 'WWW_Authenticate',
		input:
			'Digest realm="a", domain="sip:b.example.com", nonce="c"' +
			', opaque="d", stale=true, algorithm=MD5, qop="auth"',
		members: [
			'algorithm',
			'domain',
			'nonce',
			'opaque',
			'qop',
			'realm',
			'stale',
		],
	},
	{
		rule: 'Proxy_Authenticate',
		input: 'Digest realm="a", nonce="c"',
		members: ['nonce', 'realm'],
	},
	{
		rule: 'challenge',
		input: 'Digest realm="a", nonce="c", qop="auth"',
		members: ['nonce', 'qop', 'realm'],
	},
	{
		rule: 'Request_Response',
		input: 'INVITE sip:bob@example.com SIP/2.0',
		members: ['method', 'sipVersion', 'uri'],
	},
	{
		rule: 'Status_Line',
		input: 'SIP/2.0 200 OK',
		members: ['reasonPhrase', 'sipVersion', 'statusCode'],
	},
	{
		rule: 'absoluteURI',
		input: 'wss://user:pass@example.com:8443/ws',
		members: ['host', 'hostType', 'password', 'port', 'scheme', 'user'],
	},
	{
		rule: 'host',
		input: 'Example.COM',
		members: ['host', 'hostType'],
	},
];

/**
 * Rules that build a class of their own.
 */
const classRules: {
	rule: Rule;
	input: string;
	instance: typeof URI | typeof NameAddrHeader;
}[] = [
	{
		rule: 'SIP_URI',
		input: 'sip:alice@example.com:5060;transport=tcp',
		instance: URI,
	},
	{
		rule: 'Name_Addr_Header',
		input: '"Bob" <sip:bob@example.com>;tag=1234',
		instance: NameAddrHeader,
	},
	{
		rule: 'From',
		input: '"Alice" <sip:alice@example.com>;tag=1',
		instance: NameAddrHeader,
	},
	{
		rule: 'To',
		input: '<sip:bob@example.com>;tag=2',
		instance: NameAddrHeader,
	},
	{
		rule: 'Refer_To',
		input: '<sip:carol@example.com>;method=INVITE',
		instance: NameAddrHeader,
	},
	{
		rule: 'Contact_value',
		input: '"C" <sip:c@d.com>;expires=60',
		instance: NameAddrHeader,
	},
	{
		rule: 'Record_Route_value',
		input: '<sip:p1.example.com;lr>',
		instance: NameAddrHeader,
	},
	{
		rule: 'Route_value',
		input: '<sip:p1.example.com;lr>',
		instance: NameAddrHeader,
	},
];

/**
 * Rules for a header field that may carry several values.
 */
const multiRules: { rule: Rule; input: string }[] = [
	{ rule: 'Contact', input: '<sip:a@b.com>;expires=60, "C" <sip:c@d.com>' },
	{
		rule: 'Record_Route',
		input: '<sip:p1.example.com;lr>, <sip:p2.example.com;lr>',
	},
	{
		rule: 'Route',
		input: '<sip:p1.example.com;lr>, <sip:p2.example.com;lr>',
	},
];

/**
 * Rules that collect a single value.
 */
const valueRules: { rule: Rule; input: string; value: string | number }[] = [
	{ rule: 'Call_ID', input: 'abc123@host', value: 'abc123@host' },
	{
		rule: 'Content_Type',
		input: 'multipart/mixed;boundary=x',
		value: 'multipart/mixed;boundary=x',
	},
	{ rule: 'Content_Length', input: '348', value: 348 },
	{ rule: 'Max_Forwards', input: '70', value: 70 },
	{ rule: 'Expires', input: '3600', value: 3600 },
	{ rule: 'Min_Expires', input: '60', value: 60 },
	{
		rule: 'uuid',
		input: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
		value: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
	},
];

/**
 * Rules that collect nothing. They only tell if the text matches.
 */
const emptyRules: { rule: Rule; input: string }[] = [
	{ rule: 'Allow_Events', input: 'presence, dialog' },
	{ rule: 'Content_Disposition', input: 'session;handling=optional' },
	{ rule: 'Content_Encoding', input: 'gzip' },
	{ rule: 'Require', input: 'replaces, 100rel' },
	{ rule: 'Proxy_Require', input: 'sec-agree' },
	{ rule: 'Subject', input: 'A call' },
	{ rule: 'Supported', input: 'replaces, outbound' },
	{ rule: 'quoted_string', input: '"hello"' },
];

describe('grammar', () => {
	// NOTE: Nothing checks the types of `grammar.ts` against `Grammar.peggy`.
	// These tests do.
	describe('a rule collects what its type declares', () => {
		test.each(objectRules)('$rule', ({ rule, input, members }) => {
			const parsed = grammar.parse(input, rule);

			expectParsed(parsed);
			expect(membersOf(parsed as object)).toEqual(members);
		});

		test.each(classRules)('$rule', ({ rule, input, instance }) => {
			const parsed = grammar.parse(input, rule);

			expectParsed(parsed);
			expect(parsed).toBeInstanceOf(instance);
		});

		test.each(multiRules)('$rule', ({ rule, input }) => {
			const parsed = grammar.parse(input, rule);

			expectParsed(parsed);
			expect(Array.isArray(parsed)).toBe(true);

			const values = parsed as grammar.NameAddrValue[];

			expect(values).toHaveLength(2);

			for (const value of values) {
				expect(membersOf(value)).toEqual(['parsed', 'raw']);
				expect(value.parsed).toBeInstanceOf(NameAddrHeader);
			}
		});

		test.each(valueRules)('$rule', ({ rule, input, value }) => {
			expect(grammar.parse(input, rule)).toBe(value);
		});

		test.each(emptyRules)('$rule', ({ rule, input }) => {
			const parsed = grammar.parse(input, rule);

			expectParsed(parsed);
			expect(membersOf(parsed as object)).toEqual([]);
		});
	});

	test('every rule the parser allows has a sample here', () => {
		const sampled = [
			...objectRules,
			...classRules,
			...multiRules,
			...valueRules,
			...emptyRules,
		].map(({ rule }) => rule);

		expect(sampled.sort()).toEqual([...StartRules].sort());
	});

	describe('HEADER_RULES', () => {
		test.each(Object.entries(grammar.HEADER_RULES))(
			'%s is read by the %s rule',
			(name, rule) => {
				// NOTE: The rule is called after the header field. A field that
				// may carry several values gives the rule for one of them.
				const field = headerize(name).replace(/-/g, '_');

				expect([field, `${field}_value`]).toContain(rule);
				expect(StartRules).toContain(rule);
			}
		);

		test('a header field the grammar does not know is not in it', () => {
			expect(grammar.HEADER_RULES).not.toHaveProperty('x-foo');
		});
	});

	test('a text that does not match the rule is reported as -1', () => {
		expect(grammar.parse('this is not a Via', 'Via')).toBe(-1);
	});

	test('a start rule that does not exist is a programming error', () => {
		expect(() =>
			grammar.parse('314 INVITE', 'CSeq_value' as grammar.StartRule)
		).toThrow();
	});
});

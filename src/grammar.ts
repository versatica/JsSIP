import type { DigestChallenge } from './DigestAuthentication.js';
import * as parser from './GrammarParser.js';
import type { NameAddrHeader } from './NameAddrHeader.js';
import type { URI } from './URI.js';

/**
 * Every rule of `Grammar.peggy`. Any of them may be given to {@link parse}.
 *
 * @remarks
 * - Generated from the grammar. A rule that does not exist is a compile
 *   error.
 *
 * @internal
 */
export type StartRule = parser.StartRuleNames;

/**
 * Generic header field parameters, as collected by the `genericParam` rule.
 *
 * @remarks
 * - A `Map` and not an object. A name the prototype already defines would
 *   break the lookup.
 * - A parameter with no value is held as `undefined`.
 */
export type GenericParams = Map<string, string | undefined>;

/**
 * How a host was written, as set by the `hostname`, `IPv4address` and
 * `IPv6address` rules.
 */
export type HostType = 'domain' | 'IPv4' | 'IPv6';

/**
 * Result of the `host` start rule.
 *
 * @internal
 */
export type Host = {
	/**
	 * The host, lowercased.
	 */
	host: string;
	/**
	 * How the host was written.
	 */
	hostType: HostType;
};

/**
 * Result of the `absoluteURI` start rule.
 *
 * @internal
 */
export type AbsoluteURI = {
	/**
	 * Scheme of the URI, such as `wss`.
	 */
	scheme: string;
	/**
	 * User of the authority.
	 */
	user?: string;
	/**
	 * Password of the authority.
	 */
	password?: string;
	/**
	 * Host of the authority, lowercased. Not set if the URI has no authority.
	 */
	host?: string;
	/**
	 * How the host was written.
	 */
	hostType?: HostType;
	/**
	 * Port of the authority.
	 */
	port?: number;
};

/**
 * Result of the `Via` start rule.
 */
export type ViaHeader = {
	/**
	 * Protocol name of the `sent-protocol`. Always `SIP`.
	 */
	protocol: string;
	/**
	 * Transport of the `sent-protocol`, such as `WSS`.
	 */
	transport: string;
	/**
	 * Host of the `sent-by`, lowercased.
	 */
	host: string;
	/**
	 * How the host was written.
	 */
	hostType: HostType;
	/**
	 * Port of the `sent-by`.
	 */
	port?: number;
	/**
	 * Value of the `ttl` parameter.
	 */
	ttl?: number;
	/**
	 * Value of the `maddr` parameter.
	 */
	maddr?: string;
	/**
	 * Value of the `received` parameter, so the address the request came
	 * from.
	 */
	received?: string;
	/**
	 * Value of the `branch` parameter, so the identifier of the transaction.
	 */
	branch?: string;
	/**
	 * Value of the `rport` parameter, so the port the request came from.
	 */
	rport?: number;
	/**
	 * The remaining parameters.
	 */
	params?: GenericParams;
};

/**
 * Result of the `CSeq` start rule.
 */
export type CSeqHeader = {
	/**
	 * Sequence number.
	 */
	value: number;
	/**
	 * Method of the request the number belongs to.
	 */
	method: string;
};

/**
 * Result of the `Session_Expires` start rule.
 */
export type SessionExpiresHeader = {
	/**
	 * Lifetime of the session, in seconds.
	 */
	expires: number;
	/**
	 * Side that refreshes the session.
	 */
	refresher?: 'uac' | 'uas';
	/**
	 * The remaining parameters.
	 */
	params?: GenericParams;
};

/**
 * Result of the `Replaces` start rule.
 */
export type ReplacesHeader = {
	/**
	 * Call-ID of the dialog to replace.
	 */
	callId: string;
	/**
	 * To tag of the dialog to replace.
	 */
	toTag?: string;
	/**
	 * From tag of the dialog to replace.
	 */
	fromTag?: string;
	/**
	 * Set if the `early-only` parameter is present, so the dialog is only to
	 * be replaced while it is early.
	 */
	earlyOnly?: true;
	/**
	 * The remaining parameters.
	 */
	params?: GenericParams;
};

/**
 * Result of the `Event` start rule.
 */
export type EventHeader = {
	/**
	 * Event package, lowercased.
	 */
	event: string;
	/**
	 * The remaining parameters, such as `id`.
	 */
	params?: GenericParams;
};

/**
 * Result of the `Subscription_State` start rule.
 */
export type SubscriptionStateHeader = {
	/**
	 * State of the subscription, lowercased.
	 */
	state: string;
	/**
	 * Why the subscription was terminated.
	 */
	reason?: string;
	/**
	 * Seconds the subscription still has left.
	 */
	expires?: number;
	/**
	 * Seconds to wait before subscribing again.
	 *
	 * @remarks
	 * - Never set. The grammar matches `retry_after`, so a real `retry-after`
	 *   parameter goes to {@link SubscriptionStateHeader.params}.
	 */
	retryAfter?: number;
	/**
	 * The remaining parameters.
	 */
	params?: GenericParams;
};

/**
 * Result of the `Reason` start rule.
 */
export type ReasonHeader = {
	/**
	 * Protocol the cause belongs to, lowercased. `sip` or `q.850`.
	 */
	protocol: string;
	/**
	 * Value of the `cause` parameter, so the status code.
	 */
	cause?: number;
	/**
	 * Value of the `text` parameter, without its quotes.
	 */
	text?: string;
	/**
	 * The remaining parameters.
	 */
	params?: GenericParams;
};

/**
 * Result of the `Refer_To` start rule.
 */
export type ReferToHeader = NameAddrHeader;

/**
 * Result of the `Route` start rule.
 *
 * @remarks
 * - Only the last value is collected if the header field carries several.
 */
export type RouteHeader = {
	/**
	 * URI of the route.
	 */
	uri: URI;
};

/**
 * Result of a rule that collects nothing. It only tells if the text matches.
 */
export type NotCollected = unknown;

/**
 * One value of a header field that may carry several, as collected by the
 * `Contact` and `Record_Route` start rules.
 *
 * @remarks
 * - The two offsets cut the single value out of the raw header field.
 *
 * @internal
 */
export type MultiHeader = {
	/**
	 * Where the value ends in the raw header field.
	 */
	possition: number;
	/**
	 * Where the value starts in the raw header field.
	 */
	offset: number;
	/**
	 * The value itself.
	 */
	parsed: NameAddrHeader;
};

/**
 * Result of the `Request_Response` start rule when it matches a `Status_Line`.
 */
export type StatusLine = {
	/**
	 * SIP version, such as `SIP/2.0`.
	 */
	sipVersion: string;
	/**
	 * Status code.
	 */
	statusCode: number;
	/**
	 * Reason phrase.
	 */
	reasonPhrase: string;
};

/**
 * Result of the `Request_Response` start rule when it matches a `Request_Line`.
 *
 * @internal
 */
export type RequestLine = {
	/**
	 * SIP version, such as `SIP/2.0`.
	 */
	sipVersion: string;
	/**
	 * Method of the request.
	 */
	method: string;
	/**
	 * Request-URI.
	 *
	 * @remarks
	 * - Only set if the Request-URI is a SIP URI. `Request_URI` also accepts
	 *   an `absoluteURI`. The grammar does not turn that into a `URI`.
	 */
	uri?: URI;
};

/**
 * Result of the `Request_Response` start rule. Which of the two it is can be
 * told apart with `'statusCode' in parsed`, as the grammar only creates the
 * properties the matched rule sets.
 *
 * @internal
 */
export type RequestResponse = StatusLine | RequestLine;

/**
 * What each start rule of `Grammar.peggy` collects.
 *
 * @remarks
 * - Every rule the parser allows is here, in the order of
 *   `peggy.config.mjs`.
 *
 * @internal
 */
export type GrammarResults = {
	/**
	 * The Allow-Events header field. Matched but not collected.
	 */
	Allow_Events: NotCollected;
	/**
	 * The Call-ID header field.
	 */
	Call_ID: string;
	/**
	 * The Contact header field. It may carry several values.
	 */
	Contact: MultiHeader[];
	/**
	 * The Content-Disposition header field. Matched but not collected.
	 */
	Content_Disposition: NotCollected;
	/**
	 * The Content-Encoding header field. Matched but not collected.
	 */
	Content_Encoding: NotCollected;
	/**
	 * The Content-Length header field.
	 */
	Content_Length: number;
	/**
	 * The Content-Type header field, parameters and all.
	 */
	Content_Type: string;
	/**
	 * The CSeq header field.
	 */
	CSeq: CSeqHeader;
	/**
	 * The Event header field.
	 */
	Event: EventHeader;
	/**
	 * The Expires header field, in seconds.
	 */
	Expires: number;
	/**
	 * The From header field.
	 */
	From: NameAddrHeader;
	/**
	 * The Max-Forwards header field.
	 */
	Max_Forwards: number;
	/**
	 * The Min-Expires header field, in seconds.
	 */
	Min_Expires: number;
	/**
	 * The Proxy-Authenticate header field.
	 */
	Proxy_Authenticate: DigestChallenge;
	/**
	 * The Proxy-Require header field. Matched but not collected.
	 */
	Proxy_Require: NotCollected;
	/**
	 * The Reason header field.
	 */
	Reason: ReasonHeader;
	/**
	 * The Record-Route header field. It may carry several values.
	 */
	Record_Route: MultiHeader[];
	/**
	 * The Refer-To header field.
	 */
	Refer_To: ReferToHeader;
	/**
	 * The Replaces header field.
	 */
	Replaces: ReplacesHeader;
	/**
	 * The Require header field. Matched but not collected.
	 */
	Require: NotCollected;
	/**
	 * The Route header field.
	 */
	Route: RouteHeader;
	/**
	 * The Session-Expires header field.
	 */
	Session_Expires: SessionExpiresHeader;
	/**
	 * The Subject header field. Matched but not collected.
	 */
	Subject: NotCollected;
	/**
	 * The Subscription-State header field.
	 */
	Subscription_State: SubscriptionStateHeader;
	/**
	 * The Supported header field. Matched but not collected.
	 */
	Supported: NotCollected;
	/**
	 * The To header field.
	 */
	To: NameAddrHeader;
	/**
	 * The Via header field.
	 */
	Via: ViaHeader;
	/**
	 * The WWW-Authenticate header field.
	 */
	WWW_Authenticate: DigestChallenge;
	/**
	 * The first line of a request or of a response.
	 */
	Request_Response: RequestResponse;
	/**
	 * The first line of a response.
	 */
	Status_Line: StatusLine;
	/**
	 * A header field that carries a display name and a URI, such as From or
	 * To.
	 */
	Name_Addr_Header: NameAddrHeader;
	/**
	 * A SIP or SIPS URI.
	 */
	SIP_URI: URI;
	/**
	 * A URI of any scheme, such as the address of a WebSocket server.
	 */
	absoluteURI: AbsoluteURI;
	/**
	 * The challenge of a WWW-Authenticate or Proxy-Authenticate header field.
	 */
	challenge: DigestChallenge;
	/**
	 * A host name or an IP address.
	 */
	host: Host;
	/**
	 * A quoted string. Matched but not collected.
	 */
	quoted_string: NotCollected;
	/**
	 * A UUID, such as the one of the `+sip.instance` parameter.
	 */
	uuid: string;
};

/**
 * The rule that reads each header field, by the lowercased name of the field.
 *
 * @remarks
 * - `satisfies` checks that every rule exists.
 * - Contact and Record-Route are not here. They may carry several values.
 *   `IncomingMessageBuilder` parses the whole field once and keeps each
 *   value on its own header. See {@link HeaderResult}.
 *
 * @internal
 */
export const HEADER_RULES = {
	'allow-events': 'Allow_Events',
	'call-id': 'Call_ID',
	'content-disposition': 'Content_Disposition',
	'content-encoding': 'Content_Encoding',
	'content-length': 'Content_Length',
	'content-type': 'Content_Type',
	cseq: 'CSeq',
	event: 'Event',
	expires: 'Expires',
	from: 'From',
	'max-forwards': 'Max_Forwards',
	'min-expires': 'Min_Expires',
	'proxy-authenticate': 'Proxy_Authenticate',
	'proxy-require': 'Proxy_Require',
	reason: 'Reason',
	'refer-to': 'Refer_To',
	replaces: 'Replaces',
	require: 'Require',
	route: 'Route',
	'session-expires': 'Session_Expires',
	subject: 'Subject',
	'subscription-state': 'Subscription_State',
	supported: 'Supported',
	to: 'To',
	via: 'Via',
	'www-authenticate': 'WWW_Authenticate',
} as const satisfies Record<string, StartRule>;

/**
 * What each header field parses to, by the lowercased name of the field.
 */
type ParsedHeaders = {
	[N in keyof typeof HEADER_RULES]: GrammarResults[(typeof HEADER_RULES)[N]];
} & {
	/**
	 * One value of the Contact header field.
	 */
	contact: NameAddrHeader;
	/**
	 * One value of the Record-Route header field.
	 */
	'record-route': NameAddrHeader;
};

/**
 * What a header field of the given name parses to.
 *
 * @remarks
 * - `unknown` if the grammar has no rule for that header field.
 * - The name may be written in any case.
 */
export type HeaderResult<N extends string> =
	Lowercase<N> extends keyof ParsedHeaders
		? ParsedHeaders[Lowercase<N>]
		: unknown;

/**
 * Fails to compile unless the given type is `true`.
 */
type Expect<T extends true> = T;

/**
 * {@link GrammarResults} names every rule of `Grammar.peggy`, and nothing
 * else.
 *
 * @remarks
 * - {@link StartRule} is generated from the grammar, so a rule renamed in
 *   `Grammar.peggy`, or added to `peggy.config.mjs` and left out of the map,
 *   is reported here.
 * - Nothing uses this type. Declaring it is the check.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type RulesAreReal = Expect<
	keyof GrammarResults extends StartRule
		? StartRule extends keyof GrammarResults
			? true
			: false
		: false
>;

/**
 * Parse the given text with the given rule of `Grammar.peggy`.
 *
 * @returns What the rule collected, or -1 if the text does not match it.
 *
 * @remarks
 * - The grammar collects what it reads in a `data` object. This returns that
 *   object, not the value of the start rule.
 *
 * @example
 * ```ts
 * const via = JsSIP.grammar.parse(value, 'Via');
 *
 * if (via !== -1) {
 *   console.log(via.branch);
 * }
 * ```
 */
export function parse<R extends StartRule>(
	input: string,
	startRule: R
): GrammarResults[R] | -1 {
	const options: parser.ParseOptions<StartRule> = { startRule };

	try {
		parser.parse(input, options);
	} catch (error) {
		// NOTE: Only a text that does not match gives -1. Anything else is a
		// programming error, such as a start rule that does not exist, and it
		// reaches the caller.
		if (error instanceof parser.SyntaxError) {
			return -1;
		}

		throw error;
	}

	// NOTE: The parser is JavaScript and says nothing about what it collects.
	// `test-grammar.ts` checks the map against it.
	return options['data'] as GrammarResults[R];
}

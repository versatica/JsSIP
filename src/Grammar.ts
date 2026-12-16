import * as parser from './GrammarParser';
import type { NameAddrHeader } from './NameAddrHeader';
import type { URI } from './URI';

/**
 * The result of `parse()`, whose shape depends on the start rule used.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Grammar = any;

/**
 * Generic header field parameters, as collected by the `generic_param` rule.
 *
 * @remarks
 * - A `Map` rather than an object, so that a name the prototype already
 *   defines does not break the lookup.
 * - A parameter with no value is held as `undefined`.
 */
export type GenericParams = Map<string, string | undefined>;

/**
 * How a host was written, as set by the `hostname`, `IPv4address` and
 * `IPv6address` rules.
 */
export type HostType = 'domain' | 'IPv4' | 'IPv6';

/**
 * Result of the `Via` start rule.
 */
export type ViaHeader = {
	protocol: string;
	transport: string;
	host: string;
	host_type: HostType;
	port?: number;
	ttl?: number;
	maddr?: string;
	received?: string;
	branch?: string;
	rport?: number;
	params?: GenericParams;
};

/**
 * Result of the `CSeq` start rule.
 */
export type CSeqHeader = {
	value: number;
	method: string;
};

/**
 * Result of the `Session_Expires` start rule.
 */
export type SessionExpiresHeader = {
	expires: number;
	refresher?: 'uac' | 'uas';
	params?: GenericParams;
};

/**
 * Result of the `Replaces` start rule.
 */
export type ReplacesHeader = {
	call_id: string;
	to_tag?: string;
	from_tag?: string;
	early_only?: true;
	params?: GenericParams;
};

/**
 * Result of the `Event` start rule.
 */
export type EventHeader = {
	event: string;
	params?: GenericParams;
};

/**
 * Result of the `Subscription_State` start rule.
 */
export type SubscriptionStateHeader = {
	state: string;
	reason?: string;
	expires?: number;
	retry_after?: number;
	params?: GenericParams;
};

/**
 * Result of the `Refer_To` start rule.
 */
export type ReferToHeader = NameAddrHeader;

/**
 * Result of the `Request_Response` start rule when it matches a `Status_Line`.
 */
export type StatusLine = {
	status_code: number;
	reason_phrase: string;
};

/**
 * Result of the `Request_Response` start rule when it matches a `Request_Line`.
 *
 * @remarks
 * - `uri` is only set when the Request-URI is a SIP URI. `Request_URI` also
 *   accepts an `absoluteURI`, which the grammar does not turn into a `URI`.
 */
export type RequestLine = {
	method: string;
	uri?: URI;
};

/**
 * Result of the `Request_Response` start rule. Which of the two it is can be
 * told apart with `'status_code' in parsed`, as the grammar only creates the
 * properties the matched rule sets.
 */
export type RequestResponse = StatusLine | RequestLine;

/**
 * Parse the given text with the given rule of `Grammar.peggy`, the first one
 * of the grammar when none is given.
 *
 * @remarks
 * - The grammar reports what it read through its `data` object rather than
 *   through the value of the start rule, and that is what this returns.
 *
 * @returns What the rule collected, or -1 if the text does not match it.
 */
export function parse(input: string, startRule?: string): Grammar {
	const options: parser.ParseOptions = { startRule };

	try {
		parser.parse(input, options);
	} catch (error) {
		// NOTE: Only a text that does not match is reported as -1. Anything
		// else, such as a start rule that does not exist, is a programming
		// error and is left to reach the caller.
		if (error instanceof parser.SyntaxError) {
			return -1;
		}

		throw error;
	}

	return options.data;
}

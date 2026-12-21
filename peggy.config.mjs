/**
 * Configuration for Peggy. It generates `src/GrammarParser.js` and
 * `src/GrammarParser.d.ts` from `src/Grammar.peggy`. The `grammar` task of
 * `npm-scripts.mjs` runs it.
 *
 * NOTE: Peggy does not look for this file. It is passed with `-c`.
 *
 * NOTE: `dts` writes `GrammarParser.d.ts`, so it is not written by hand. It
 * names the allowed rules in `StartRuleNames`. `grammar.ts` checks its own
 * rules against that list.
 *
 * NOTE: `returnTypes` is not set on purpose. It types the generated
 * `parse()`, and only a call that writes the rule as a literal reads those
 * types. Every caller goes through `grammar.parse()` and passes the rule as
 * an argument. `GrammarResults` in `grammar.ts` types that function.
 */

/**
 * The rules that may be a start rule.
 *
 * NOTE: They are the header fields the grammar knows, plus the rules the
 * library parses on their own. `IncomingMessage.parseHeader()` reaches the
 * header fields by name.
 *
 * NOTE: Allowing every rule adds 214 more names to `StartRuleNames`. None of
 * them parses anything an application holds.
 */
const allowedStartRules = [
	// Header fields.
	'Allow_Events',
	'Call_ID',
	'Contact',
	'Content_Disposition',
	'Content_Encoding',
	'Content_Length',
	'Content_Type',
	'CSeq',
	'Event',
	'Expires',
	'From',
	'Max_Forwards',
	'Min_Expires',
	'Proxy_Authenticate',
	'Proxy_Require',
	'Reason',
	'Record_Route',
	'Refer_To',
	'Replaces',
	'Require',
	'Route',
	'Session_Expires',
	'Subject',
	'Subscription_State',
	'Supported',
	'To',
	'Via',
	'WWW_Authenticate',
	// One value of a header field that may carry several.
	'Contact_value',
	'Record_Route_value',
	'Route_value',
	// The first line of a message.
	'Request_Response',
	'Status_Line',
	// Parsed on their own.
	'Name_Addr_Header',
	'SIP_URI',
	'absoluteURI',
	'challenge',
	'host',
	'quoted_string',
	'uuid',
];

/** @type {import('peggy').BuildOptionsBase & Record<string, unknown>} */
const config = {
	input: 'src/Grammar.peggy',
	output: 'src/GrammarParser.js',
	format: 'es',
	allowedStartRules,
	dts: true,
};

export default config;

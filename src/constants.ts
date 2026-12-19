/**
 * The SIP constants the library works with. None of them is public. The
 * names an application reads are in `common.ts`.
 *
 * @module constants
 */

/**
 * Value of the User-Agent header field of outgoing requests, unless the
 * `userAgent` configuration parameter overrides it.
 *
 * @remarks
 * - The two placeholders are rewritten in `lib/` by `npm-scripts.mjs` with
 *   what `package.json` holds, so that nothing has to read the manifest at
 *   run time. See the note in `src/JsSIP.ts`.
 *
 * @internal
 */
export const USER_AGENT: string = '__JSSIP_NAME__ __JSSIP_VERSION__';

/**
 * @internal
 */
export const SIP = 'sip';

/**
 * The `sips` URI scheme, which asks for the request to travel over TLS.
 *
 * @internal
 */
export const SIPS = 'sips';

/**
 * The SIP response codes each {@link Cause} member is reported for, indexed
 * by the name of the cause.
 *
 * @internal
 */
export const SIP_ERROR_CAUSES: Record<string, number[]> = {
	REDIRECTED: [300, 301, 302, 305, 380],
	BUSY: [486, 600],
	REJECTED: [403, 603],
	NOT_FOUND: [404, 604],
	UNAVAILABLE: [480, 410, 408, 430],
	ADDRESS_INCOMPLETE: [484, 424],
	INCOMPATIBLE_SDP: [488, 606],
	AUTHENTICATION_ERROR: [401, 407],
};

/**
 * The SIP request methods we send and receive.
 *
 * @internal
 */
export const Method = {
	ACK: 'ACK',
	BYE: 'BYE',
	CANCEL: 'CANCEL',
	INFO: 'INFO',
	INVITE: 'INVITE',
	MESSAGE: 'MESSAGE',
	NOTIFY: 'NOTIFY',
	OPTIONS: 'OPTIONS',
	REGISTER: 'REGISTER',
	REFER: 'REFER',
	UPDATE: 'UPDATE',
	SUBSCRIBE: 'SUBSCRIBE',
} as const;

/**
 * One of the request methods {@link Method} holds.
 *
 * @internal
 */
export type Method = (typeof Method)[keyof typeof Method];

/**
 * The reason phrase we put in a response, indexed by status code.
 *
 * @remarks
 * - Taken from the
 *   [IANA SIP parameters registry](https://www.iana.org/assignments/sip-parameters).
 *
 * @internal
 */
export const REASON_PHRASE: Record<number, string> = {
	100: 'Trying',
	180: 'Ringing',
	181: 'Call Is Being Forwarded',
	182: 'Queued',
	183: 'Session Progress',
	199: 'Early Dialog Terminated', // draft-ietf-sipcore-199
	200: 'OK',
	202: 'Accepted', // RFC 3265
	204: 'No Notification', // RFC 5839
	300: 'Multiple Choices',
	301: 'Moved Permanently',
	302: 'Moved Temporarily',
	305: 'Use Proxy',
	380: 'Alternative Service',
	400: 'Bad Request',
	401: 'Unauthorized',
	402: 'Payment Required',
	403: 'Forbidden',
	404: 'Not Found',
	405: 'Method Not Allowed',
	406: 'Not Acceptable',
	407: 'Proxy Authentication Required',
	408: 'Request Timeout',
	410: 'Gone',
	412: 'Conditional Request Failed', // RFC 3903
	413: 'Request Entity Too Large',
	414: 'Request-URI Too Long',
	415: 'Unsupported Media Type',
	416: 'Unsupported URI Scheme',
	417: 'Unknown Resource-Priority', // RFC 4412
	420: 'Bad Extension',
	421: 'Extension Required',
	422: 'Session Interval Too Small', // RFC 4028
	423: 'Interval Too Brief',
	424: 'Bad Location Information', // RFC 6442
	428: 'Use Identity Header', // RFC 4474
	429: 'Provide Referrer Identity', // RFC 3892
	430: 'Flow Failed', // RFC 5626
	433: 'Anonymity Disallowed', // RFC 5079
	436: 'Bad Identity-Info', // RFC 4474
	437: 'Unsupported Certificate', // RFC 4744
	438: 'Invalid Identity Header', // RFC 4744
	439: 'First Hop Lacks Outbound Support', // RFC 5626
	440: 'Max-Breadth Exceeded', // RFC 5393
	469: 'Bad Info Package', // draft-ietf-sipcore-info-events
	470: 'Consent Needed', // RFC 5360
	478: 'Unresolvable Destination', // Custom code copied from Kamailio.
	480: 'Temporarily Unavailable',
	481: 'Call/Transaction Does Not Exist',
	482: 'Loop Detected',
	483: 'Too Many Hops',
	484: 'Address Incomplete',
	485: 'Ambiguous',
	486: 'Busy Here',
	487: 'Request Terminated',
	488: 'Not Acceptable Here',
	489: 'Bad Event', // RFC 3265
	491: 'Request Pending',
	493: 'Undecipherable',
	494: 'Security Agreement Required', // RFC 3329
	500: 'JsSIP Internal Error',
	501: 'Not Implemented',
	502: 'Bad Gateway',
	503: 'Service Unavailable',
	504: 'Server Time-out',
	505: 'Version Not Supported',
	513: 'Message Too Large',
	580: 'Precondition Failure', // RFC 3312
	600: 'Busy Everywhere',
	603: 'Decline',
	604: 'Does Not Exist Anywhere',
	606: 'Not Acceptable',
};

/**
 * Value of the Allow header field of outgoing messages, so the request methods
 * we accept.
 *
 * @internal
 */
export const ALLOWED_METHODS =
	'INVITE,ACK,CANCEL,BYE,UPDATE,MESSAGE,OPTIONS,REFER,INFO,NOTIFY,SUBSCRIBE';

/**
 * Value of the Accept header field of outgoing messages, so the body types we
 * accept.
 *
 * @internal
 */
export const ACCEPTED_BODY_TYPES = 'application/sdp, application/dtmf-relay';

/**
 * Value of the Max-Forwards header field of outgoing requests.
 *
 * @internal
 */
export const MAX_FORWARDS = 69;

/**
 * Default session interval proposed in the Session-Expires header field, as
 * defined by [RFC 4028](https://datatracker.ietf.org/doc/html/rfc4028).
 *
 * @internal
 */
export const SESSION_EXPIRES_SEC = 90;

/**
 * Lowest session interval we accept, announced in the Min-SE header field.
 *
 * @internal
 */
export const MIN_SESSION_EXPIRES_SEC = 60;

/**
 * Longest the UA waits before retrying a lost transport, unless the
 * `connectionRecoveryMaxInterval` configuration parameter overrides it.
 *
 * @internal
 */
export const CONNECTION_RECOVERY_MAX_INTERVAL_SEC = 30;

/**
 * Shortest the UA waits before retrying a lost transport, unless the
 * `connectionRecoveryMinInterval` configuration parameter overrides it.
 *
 * @internal
 */
export const CONNECTION_RECOVERY_MIN_INTERVAL_SEC = 2;

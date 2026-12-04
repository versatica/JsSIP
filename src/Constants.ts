/**
 * The causes reported in the `failed` and `ended` events, plus the values the
 * other events and the options are typed with.
 *
 * @remarks
 * - Reachable as `JsSIP.C` at runtime, which also carries the SIP constants
 *   the library works with internally.
 *
 * @module Constants
 */

// `package.json` lives outside `rootDir` so it cannot be `import`ed. A plain
// `require()` is not resolved by TypeScript against `rootDir`, so it is used
// here instead.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require('../package.json') as { title: string; version: string };

/**
 * Value of the User-Agent header field of outgoing requests, unless the
 * `user_agent` configuration parameter overrides it.
 *
 * @internal
 */
export const USER_AGENT = `${pkg.title} ${pkg.version}`;

/**
 * The `sip` URI scheme.
 *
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
 * Which side caused what an event reports.
 *
 * @remarks
 * - `system` is the library itself, for instance when a request times out.
 */
export type Originator = 'local' | 'remote' | 'system';

/**
 * Whether a session or a message was received or sent.
 */
export type Direction = 'incoming' | 'outgoing';

/**
 * Why a session, a registration or a message ended or failed.
 *
 * Reported in the `cause` field of the `failed` and `ended` events, together
 * with the `originator` telling which side caused it.
 *
 * @example
 * ```ts
 * session.on('failed', ({ cause }) => {
 *   if (cause === JsSIP.C.causes.BUSY) {
 *     console.log('the callee is busy');
 *   }
 * });
 * ```
 */
export enum causes {
	/**
	 * The transport could not be established or was lost.
	 */
	CONNECTION_ERROR = 'Connection Error',
	/**
	 * No response arrived before the transaction timed out.
	 */
	REQUEST_TIMEOUT = 'Request Timeout',
	/**
	 * A SIP failure response arrived that maps to no more specific cause.
	 */
	SIP_FAILURE_CODE = 'SIP Failure Code',
	/**
	 * The library failed to carry the operation out.
	 */
	INTERNAL_ERROR = 'Internal Error',

	/**
	 * The callee is busy. Reported for a 486 or 600 response.
	 */
	BUSY = 'Busy',
	/**
	 * The request was declined. Reported for a 403 or 603 response.
	 */
	REJECTED = 'Rejected',
	/**
	 * The callee moved. Reported for a 300, 301, 302, 305 or 380 response.
	 */
	REDIRECTED = 'Redirected',
	/**
	 * The callee is temporarily unreachable. Reported for a 408, 410, 430 or
	 * 480 response.
	 */
	UNAVAILABLE = 'Unavailable',
	/**
	 * The callee does not exist. Reported for a 404 or 604 response.
	 */
	NOT_FOUND = 'Not Found',
	/**
	 * The address is incomplete. Reported for a 424 or 484 response.
	 */
	ADDRESS_INCOMPLETE = 'Address Incomplete',
	/**
	 * The peers found no common media. Reported for a 488 or 606 response.
	 */
	INCOMPATIBLE_SDP = 'Incompatible SDP',
	/**
	 * A session description was expected in the message and it carried none.
	 */
	MISSING_SDP = 'Missing SDP',
	/**
	 * The credentials were rejected, or none were configured for a 401 or 407
	 * response.
	 */
	AUTHENTICATION_ERROR = 'Authentication Error',

	/**
	 * The session was ended with a BYE.
	 */
	BYE = 'Terminated',
	/**
	 * The WebRTC stack failed, for instance while negotiating or while
	 * applying a session description.
	 */
	WEBRTC_ERROR = 'WebRTC Error',
	/**
	 * The session was cancelled by the local or the remote peer.
	 */
	CANCELED = 'Canceled',
	/**
	 * The incoming call was not answered within the time given by the
	 * `no_answer_timeout` configuration parameter.
	 */
	NO_ANSWER = 'No Answer',
	/**
	 * The incoming call carried an Expires header field and the local user did
	 * not answer within the time it gave.
	 */
	EXPIRES = 'Expires',
	/**
	 * The ACK to the 2xx response to the INVITE never arrived.
	 */
	NO_ACK = 'No ACK',
	/**
	 * An in-dialog request failed in a way that ends the dialog, so a 408 or
	 * 481 response to it.
	 */
	DIALOG_ERROR = 'Dialog Error',
	/**
	 * The user refused to grant access to the camera or the microphone.
	 */
	USER_DENIED_MEDIA_ACCESS = 'User Denied Media Access',
	/**
	 * The session description could not be parsed or applied.
	 */
	BAD_MEDIA_DESCRIPTION = 'Bad Media Description',
	/**
	 * The session ended due to loss of RTP.
	 */
	RTP_TIMEOUT = 'RTP Timeout',
}

/**
 * The SIP response codes each {@link causes} member is reported for, indexed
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
 * The ACK request method.
 *
 * @internal
 */
export const ACK = 'ACK';

/**
 * The BYE request method.
 *
 * @internal
 */
export const BYE = 'BYE';

/**
 * The CANCEL request method.
 *
 * @internal
 */
export const CANCEL = 'CANCEL';

/**
 * The INFO request method.
 *
 * @internal
 */
export const INFO = 'INFO';

/**
 * The INVITE request method.
 *
 * @internal
 */
export const INVITE = 'INVITE';

/**
 * The MESSAGE request method.
 *
 * @internal
 */
export const MESSAGE = 'MESSAGE';

/**
 * The NOTIFY request method.
 *
 * @internal
 */
export const NOTIFY = 'NOTIFY';

/**
 * The OPTIONS request method.
 *
 * @internal
 */
export const OPTIONS = 'OPTIONS';

/**
 * The REGISTER request method.
 *
 * @internal
 */
export const REGISTER = 'REGISTER';

/**
 * The REFER request method.
 *
 * @internal
 */
export const REFER = 'REFER';

/**
 * The UPDATE request method.
 *
 * @internal
 */
export const UPDATE = 'UPDATE';

/**
 * The SUBSCRIBE request method.
 *
 * @internal
 */
export const SUBSCRIBE = 'SUBSCRIBE';

/**
 * How DTMF tones are sent within a session.
 *
 * @example
 * ```ts
 * session.sendDTMF('1234', { transportType: JsSIP.C.DTMF_TRANSPORT.RFC2833 });
 * ```
 */
export enum DTMF_TRANSPORT {
	/**
	 * In an INFO request carrying an `application/dtmf-relay` body.
	 */
	// eslint-disable-next-line no-shadow
	INFO = 'INFO',
	/**
	 * In the media stream, as the RTP payload defined by
	 * [RFC 2833](https://datatracker.ietf.org/doc/html/rfc2833).
	 */
	RFC2833 = 'RFC2833',
}

/**
 * The reason phrase the library puts in a response, indexed by status code.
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
 * Value of the Allow header field of outgoing messages, so the request
 * methods the library accepts.
 *
 * @internal
 */
export const ALLOWED_METHODS =
	'INVITE,ACK,CANCEL,BYE,UPDATE,MESSAGE,OPTIONS,REFER,INFO,NOTIFY,SUBSCRIBE';

/**
 * Value of the Accept header field of outgoing messages, so the body types
 * the library accepts.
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
 * Default session interval (in seconds) proposed in the Session-Expires
 * header field, as defined by
 * [RFC 4028](https://datatracker.ietf.org/doc/html/rfc4028).
 *
 * @internal
 */
export const SESSION_EXPIRES = 90;

/**
 * Lowest session interval (in seconds) the library accepts, announced in the
 * Min-SE header field.
 *
 * @internal
 */
export const MIN_SESSION_EXPIRES = 60;

/**
 * Longest the UA waits (in seconds) before retrying a lost transport, unless
 * the `connection_recovery_max_interval` configuration parameter overrides
 * it.
 *
 * @internal
 */
export const CONNECTION_RECOVERY_MAX_INTERVAL = 30;

/**
 * Shortest the UA waits (in seconds) before retrying a lost transport, unless
 * the `connection_recovery_min_interval` configuration parameter overrides
 * it.
 *
 * @internal
 */
export const CONNECTION_RECOVERY_MIN_INTERVAL = 2;

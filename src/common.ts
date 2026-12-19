/**
 * The names the library and the application share: who did something, which
 * way it went, and why it ended. Nothing else belongs here.
 *
 * @remarks
 * - Reachable as `JsSIP.common` at runtime.
 *
 * @module common
 */

/**
 * Which side caused what an event reports.
 *
 * @remarks
 * - `system` is us, for instance when a request times out.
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
 *   if (cause === JsSIP.common.Cause.BUSY) {
 *     console.log('the callee is busy');
 *   }
 * });
 * ```
 */
export enum Cause {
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
	 * We failed to carry the operation out.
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
	TERMINATED = 'Terminated',
	/**
	 * The media handler failed, for instance while building a session
	 * description or while applying the one of the peer.
	 */
	MEDIA_ERROR = 'Media Error',
	/**
	 * The session was cancelled by the local or the remote peer.
	 */
	CANCELED = 'Canceled',
	/**
	 * The incoming call was not answered within the time given by the
	 * `noAnswerTimeout` configuration parameter.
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
	 * The session description could not be parsed or applied.
	 */
	BAD_MEDIA_DESCRIPTION = 'Bad Media Description',
	/**
	 * The session ended due to loss of RTP.
	 */
	RTP_TIMEOUT = 'RTP Timeout',
}

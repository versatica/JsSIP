// Reading and writing SIP messages in their on-the-wire form, so that suites
// playing a remote peer don't have to assemble them by hand.
//
// The library's own `SIPMessage` covers the parsed form; these helpers work on
// the text a socket carries.

import { REASON_PHRASE } from '../../Constants';

const CRLF = '\r\n';

/**
 * First line of a message, without the trailing CRLF.
 */
export function startLine(message: string): string {
	return message.substring(0, message.indexOf(CRLF));
}

/**
 * Whether the message is a request rather than a response.
 */
export function isRequest(message: string): boolean {
	return !message.startsWith('SIP/2.0 ');
}

/**
 * Method of a request, or the method the response answers to.
 */
export function method(message: string): string {
	return isRequest(message)
		? startLine(message).split(' ')[0]!
		: cseq(message).method;
}

/**
 * Request-URI of a request.
 */
export function ruri(message: string): string {
	return startLine(message).split(' ')[1]!;
}

/**
 * Status code of a response.
 */
export function status(message: string): number {
	return Number(startLine(message).split(' ')[1]);
}

/**
 * Values of every header field with the given name, in order of appearance.
 */
export function headers(message: string, name: string): string[] {
	const matches = message.matchAll(new RegExp(`^${name}: *(.*)$`, 'gim'));

	return [...matches].map(match => match[1]!.trim());
}

/**
 * Value of the first header field with the given name.
 */
export function header(message: string, name: string): string {
	const value = headers(message, name)[0];

	if (value === undefined) {
		throw new Error(`no "${name}" header field in message:\n${message}`);
	}

	return value;
}

/**
 * Sequence number and method of the CSeq header field.
 */
export function cseq(message: string): { number: number; method: string } {
	const [number, name] = header(message, 'CSeq').split(' ');

	return { number: Number(number), method: name! };
}

/**
 * The 'tag' parameter of a From or To header field value, if any.
 */
export function tag(value: string): string | undefined {
	return /;tag=([^;]+)/i.exec(value)?.[1];
}

/**
 * Body of a message.
 */
export function body(message: string): string {
	return message.substring(message.indexOf(CRLF + CRLF) + 2 * CRLF.length);
}

type Content = {
	contentType?: string;
	body?: string;
};

type Common = Content & {
	extraHeaders?: string[];
};

export type ResponseOptions = Common & {
	// Reason phrase. Defaults to the one RFC 3261 gives for the status code.
	reason?: string;
	// Added to the To header field, unless the request already carries a tag.
	toTag?: string;
};

export type RequestOptions = Common & {
	// Defaults to the Via of a fictitious peer, unique per request.
	via?: string;
	from: string;
	to: string;
	callId: string;
	cseq: number;
};

/**
 * A response to the given request, copying the header fields a UAS must echo.
 *
 * @see
 * - [RFC 3261 section 8.2.6.2](https://datatracker.ietf.org/doc/html/rfc3261#section-8.2.6.2)
 */
export function buildResponse(
	request: string,
	statusCode: number,
	options: ResponseOptions = {}
): string {
	const to = header(request, 'To');
	const reason = options.reason ?? REASON_PHRASE[statusCode] ?? '';

	return assemble(
		`SIP/2.0 ${statusCode} ${reason}`,
		[
			...headers(request, 'Via').map(via => `Via: ${via}`),
			`From: ${header(request, 'From')}`,
			`To: ${options.toTag && !tag(to) ? `${to};tag=${options.toTag}` : to}`,
			`Call-ID: ${header(request, 'Call-ID')}`,
			`CSeq: ${header(request, 'CSeq')}`,
		],
		options
	);
}

let branch = 0;

/**
 * A request as a remote peer would send it.
 */
export function buildRequest(
	name: string,
	requestUri: string,
	options: RequestOptions
): string {
	const via =
		options.via ?? `SIP/2.0/WS peer.invalid;branch=z9hG4bK.test${++branch}`;

	return assemble(
		`${name} ${requestUri} SIP/2.0`,
		[
			`Via: ${via}`,
			'Max-Forwards: 69',
			`From: ${options.from}`,
			`To: ${options.to}`,
			`Call-ID: ${options.callId}`,
			`CSeq: ${options.cseq} ${name}`,
		],
		options
	);
}

function assemble(
	firstLine: string,
	mandatoryFields: string[],
	options: Common
): string {
	const payload = options.body ?? '';

	const fields = [...mandatoryFields, ...(options.extraHeaders ?? [])];

	if (options.contentType) {
		fields.push(`Content-Type: ${options.contentType}`);
	}

	// JsSIP's parser reads the body as data.substr(start, Content-Length), so
	// this counts characters rather than bytes.
	fields.push(`Content-Length: ${payload.length}`);

	return [firstLine, ...fields, '', payload].join(CRLF);
}

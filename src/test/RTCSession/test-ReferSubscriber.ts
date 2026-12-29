import { Cause } from '../../common.js';
import type {
	DialogRequestSender,
	DialogRequestSenderEvents,
} from '../../Dialog/RequestSender.js';
import { EnhancedEventEmitter } from '../../enhancedEvents.js';
import {
	type ReferNotifyEvent,
	ReferSubscriber,
	type ReplacedSession,
} from '../../RTCSession/ReferSubscriber.js';
import type {
	IncomingRequest,
	IncomingResponse,
	OutgoingRequest,
} from '../../SIPMessage.js';
import { URI } from '../../URI.js';

import '../include/common.js';

const TARGET = 'sip:bob@example.com';
const CALL_ID = 'a84b4c76e66710';
const LOCAL_TAG = 'localtag';
const REMOTE_TAG = 'remotetag';

const CONTACT = '<sip:alice@example.com;transport=ws>';

// A response is only ever handed on to the application, so nothing has to be
// in it.
const RESPONSE = {} as IncomingResponse;

const LOCAL_AOR = new URI('sip', 'alice', 'example.com');

// Session to replace, with the fields set by RTCSession once its dialog is
// confirmed.
function createReplacedSession(
	direction: 'outgoing' | 'incoming'
): ReplacedSession {
	const outgoing = direction === 'outgoing';

	return {
		request: { callId: CALL_ID },
		// Tags of the From and To header fields of the initial INVITE.
		fromTag: outgoing ? LOCAL_TAG : REMOTE_TAG,
		toTag: outgoing ? REMOTE_TAG : LOCAL_TAG,
		dialog: {
			id: { callId: CALL_ID, localTag: LOCAL_TAG, remoteTag: REMOTE_TAG },
		},
	};
}

/**
 * Stands in for the sender of the REFER, so that the test can report what
 * becomes of the request.
 */
class FakeRequestSender extends EnhancedEventEmitter<DialogRequestSenderEvents> {
	readonly request = { cseq: 1 } as OutgoingRequest;

	send(): void {}
}

// Sends a REFER and returns the header fields it added to the request.
function sendRefer(options: {
	replaces?: ReplacedSession;
	extraHeaders?: string[];
	localUri?: URI;
}): string[] {
	let extraHeaders: string[] = [];

	const { localUri = LOCAL_AOR, ...rest } = options;
	const subscriber = new ReferSubscriber({
		localUri,
		createRequestSender: (_method, sent) => {
			extraHeaders = sent.extraHeaders ?? [];

			return new FakeRequestSender() as unknown as DialogRequestSender;
		},
		contact: CONTACT,
	});

	subscriber.sendRefer({ ...rest, target: TARGET });

	return extraHeaders;
}

/**
 * Sends a REFER with every listener registered through `eventHandlers`, lets
 * the caller play what becomes of the request, and returns what the
 * subscriber reported.
 */
function referOutcome(
	respond: (sender: FakeRequestSender) => void
): [string, unknown][] {
	const sender = new FakeRequestSender();
	const subscriber = new ReferSubscriber({
		localUri: LOCAL_AOR,
		createRequestSender: () => sender as unknown as DialogRequestSender,
		contact: CONTACT,
	});

	const reported: [string, unknown][] = [];

	subscriber.sendRefer({
		target: TARGET,
		eventHandlers: {
			requestSucceeded: event => reported.push(['requestSucceeded', event]),
			requestFailed: event => reported.push(['requestFailed', event]),
			// The subscriber is indexed by its id. What matters about this
			// event is the id the session can read once it fires.
			authenticated: () => reported.push(['authenticated', subscriber.id]),
		},
	});

	respond(sender);

	return reported;
}

// The one header field with the given name, if any.
function field(headers: string[], name: string): string | undefined {
	return headers.find(header =>
		header.toLowerCase().startsWith(`${name.toLowerCase()}:`)
	);
}

describe('ReferSubscriber.sendRefer()', () => {
	test('Replaces of an outgoing session', () => {
		const headers = sendRefer({ replaces: createReplacedSession('outgoing') });

		expect(field(headers, 'Refer-To')).toBe(
			'Refer-To: <sip:bob@example.com?Replaces=a84b4c76e66710%3Bto-tag%3Dremotetag%3Bfrom-tag%3Dlocaltag>'
		);
	});

	test('Replaces of an incoming session', () => {
		const headers = sendRefer({ replaces: createReplacedSession('incoming') });

		expect(field(headers, 'Refer-To')).toBe(
			'Refer-To: <sip:bob@example.com?Replaces=a84b4c76e66710%3Bto-tag%3Dremotetag%3Bfrom-tag%3Dlocaltag>'
		);
	});

	test('Replaces of a session without dialog', () => {
		const replaces = {
			...createReplacedSession('outgoing'),
			dialog: undefined,
		};

		expect(field(sendRefer({ replaces }), 'Refer-To')).toBe(
			'Refer-To: <sip:bob@example.com?Replaces=a84b4c76e66710%3Bto-tag%3Dremotetag%3Bfrom-tag%3Dlocaltag>'
		);
	});

	test('a transfer that replaces nothing', () => {
		const headers = sendRefer({});

		expect(field(headers, 'Refer-To')).toBe('Refer-To: <sip:bob@example.com>');
	});

	test('the local address goes out as Referred-By, next to the Contact', () => {
		const headers = sendRefer({});

		expect(field(headers, 'Referred-By')).toBe(
			'Referred-By: <sip:alice@example.com>'
		);
		expect(field(headers, 'Contact')).toBe(`Contact: ${CONTACT}`);
	});

	test('the address in Referred-By is written as a URI', () => {
		const referredBy = (user?: string): string | undefined =>
			field(
				sendRefer({ localUri: new URI('sip', user, 'example.com') }),
				'Referred-By'
			);

		expect(referredBy('john doe')).toBe(
			'Referred-By: <sip:john%20doe@example.com>'
		);
		expect(referredBy()).toBe('Referred-By: <sip:example.com>');
	});

	test('a Referred-By the caller gave is left alone', () => {
		const given = 'Referred-By: <sip:carol@example.com>';

		const headers = sendRefer({ extraHeaders: [given] });

		expect(headers.filter(header => header.startsWith('Referred-By:'))).toEqual(
			[given]
		);
	});
});

describe('the outcome of the REFER', () => {
	test('a final positive response reports "requestSucceeded"', () => {
		expect(
			referOutcome(sender => sender.emit('@successresponse', RESPONSE))
		).toEqual([['requestSucceeded', { response: RESPONSE }]]);
	});

	test('each way the REFER can fail has its own cause', () => {
		const reported = referOutcome(sender => {
			sender.emit('@errorresponse', RESPONSE);
			sender.emit('@transporterror');
			sender.emit('@requesttimeout');
			sender.emit('@dialogerror', RESPONSE);
		});

		expect(reported).toEqual([
			['requestFailed', { response: RESPONSE, cause: Cause.REJECTED }],
			['requestFailed', { response: undefined, cause: Cause.CONNECTION_ERROR }],
			['requestFailed', { response: undefined, cause: Cause.REQUEST_TIMEOUT }],
			// Only a response the peer sent is reported, so a dialog error
			// carries none even though one went into it.
			['requestFailed', { response: undefined, cause: Cause.DIALOG_ERROR }],
		]);
	});

	test('a challenged REFER renews the id the session indexes it by', () => {
		const reported = referOutcome(sender =>
			sender.emit('@authenticated', { cseq: 2 } as OutgoingRequest)
		);

		expect(reported).toEqual([['authenticated', 2]]);
	});
});

// A NOTIFY as the peer sends it. Only its body is read.
function notify(body: string): IncomingRequest {
	return { body } as IncomingRequest;
}

/**
 * Feeds the given NOTIFY bodies to a subscriber and returns the events it
 * reported, as `[name, status code]` pairs.
 */
function receiveNotify(...bodies: string[]): [string, number][] {
	const subscriber = new ReferSubscriber({
		localUri: LOCAL_AOR,
		// This subscriber never sends. It only receives NOTIFY requests.
		createRequestSender: () => undefined,
		contact: CONTACT,
	});

	const reported: [string, number][] = [];

	for (const name of ['trying', 'progress', 'accepted', 'failed'] as const) {
		subscriber.on(name, ({ statusLine }: ReferNotifyEvent) =>
			reported.push([name, statusLine.statusCode])
		);
	}

	for (const body of bodies) {
		subscriber.receiveNotify(notify(body));
	}

	return reported;
}

describe('ReferSubscriber.receiveNotify()', () => {
	test('each status range is reported as its own event', () => {
		expect(
			receiveNotify(
				'SIP/2.0 100 Trying',
				'SIP/2.0 180 Ringing',
				'SIP/2.0 200 OK',
				'SIP/2.0 486 Busy Here'
			)
		).toEqual([
			['trying', 100],
			['progress', 180],
			['accepted', 200],
			['failed', 486],
		]);
	});

	test('only the status line of the body is read', () => {
		expect(
			receiveNotify('SIP/2.0 200 OK\r\nContact: <sip:bob@example.com>\r\n')
		).toEqual([['accepted', 200]]);
	});

	test('a NOTIFY that reports no status is discarded', () => {
		expect(receiveNotify('', 'what you will')).toEqual([]);
	});
});

import './include/common';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ReferSubscriber = require('../RTCSession/ReferSubscriber.js');

const TARGET = 'sip:bob@example.com';
const CALL_ID = 'a84b4c76e66710';
const LOCAL_TAG = 'localtag';
const REMOTE_TAG = 'remotetag';

// Session to replace, with the fields set by RTCSession once its dialog is
// confirmed.
function createReplacedSession(direction: 'outgoing' | 'incoming'): object {
	const outgoing = direction === 'outgoing';

	return {
		_request: { call_id: CALL_ID },
		// Tags of the From and To header fields of the initial INVITE.
		_from_tag: outgoing ? LOCAL_TAG : REMOTE_TAG,
		_to_tag: outgoing ? REMOTE_TAG : LOCAL_TAG,
		_dialog: {
			id: { call_id: CALL_ID, local_tag: LOCAL_TAG, remote_tag: REMOTE_TAG },
		},
	};
}

// Sends a REFER that replaces the given session and returns its Refer-To
// header field.
function sendRefer(replaces: object): string | undefined {
	let extraHeaders: string[] = [];

	const session = {
		contact: '<sip:alice@example.com;transport=ws>',
		_ua: {
			_configuration: {
				uri: { scheme: 'sip', user: 'alice', host: 'example.com' },
			},
		},
		sendRequest(_method: string, options: { extraHeaders: string[] }) {
			extraHeaders = options.extraHeaders;

			return { cseq: 1 };
		},
	};

	new ReferSubscriber(session).sendRefer(TARGET, { replaces });

	return extraHeaders.find(header => header.startsWith('Refer-To:'));
}

describe('ReferSubscriber', () => {
	test('Replaces of an outgoing session', () => {
		expect(sendRefer(createReplacedSession('outgoing'))).toBe(
			'Refer-To: <sip:bob@example.com?Replaces=a84b4c76e66710%3Bto-tag%3Dremotetag%3Bfrom-tag%3Dlocaltag>'
		);
	});

	test('Replaces of an incoming session', () => {
		expect(sendRefer(createReplacedSession('incoming'))).toBe(
			'Refer-To: <sip:bob@example.com?Replaces=a84b4c76e66710%3Bto-tag%3Dremotetag%3Bfrom-tag%3Dlocaltag>'
		);
	});

	test('Replaces of a session without dialog', () => {
		const replaces = { ...createReplacedSession('outgoing'), _dialog: null };

		expect(sendRefer(replaces)).toBe(
			'Refer-To: <sip:bob@example.com?Replaces=a84b4c76e66710%3Bto-tag%3Dremotetag%3Bfrom-tag%3Dlocaltag>'
		);
	});
});

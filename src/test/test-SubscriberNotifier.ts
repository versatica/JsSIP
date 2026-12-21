import { setTimeout as delay } from 'timers/promises';
import { InvalidStateError } from '../errors.js';
import { UA } from '../JsSIP.js';
import type { Notifier } from '../Notifier.js';
import { type Subscriber, TerminationCode } from '../Subscriber.js';
import { expectDefined } from './include/expect.js';
import LoopSocket from './include/LoopSocket.js';
import {
	buildRequest,
	buildResponse,
	cseq,
	header,
	method,
	ruri,
	startLine,
	tag,
} from './include/sipMessage.js';
import TestSocket from './include/TestSocket.js';
import { startUA, stopUA, untilDisconnected } from './include/ua.js';

import './include/common.js';

/**
 * The values are strings, so that a mismatch shows the names and not the
 * ordinals.
 */
enum EVENT {
	UA_CONNECTED = 'ua connected',
	SUBSCRIBE_SENT = 'subscriber sent the SUBSCRIBE',
	UA_NEW_SUBSCRIBE = 'ua newSubscribe',
	NOTIFIER_SUBSCRIBE = 'notifier subscribe',
	NOTIFIER_UNSUBSCRIBE = 'notifier unsubscribe',
	NOTIFIER_TERMINATED = 'notifier terminated',
	SUBSCRIBER_ACCEPTED = 'subscriber accepted',
	SUBSCRIBER_ACTIVE = 'subscriber active',
	SUBSCRIBER_NOTIFY = 'subscriber notify',
	SUBSCRIBER_TERMINATED = 'subscriber terminated',
}

// Expires header of every SUBSCRIBE sent through the socket.
function sentSubscribeExpires(socket: TestSocket): string[] {
	return socket
		.requests('SUBSCRIBE')
		.map(message => header(message, 'Expires'));
}

describe('subscriber/notifier communication', () => {
	const TARGET = 'ikq';
	const REQUEST_URI = 'sip:ikq@example.com';
	const CONTACT_URI = 'sip:ikq@abcdefabcdef.invalid;transport=ws';
	const SUBSCRIBE_ACCEPT = 'application/text, text/plain';
	const EVENT_NAME = 'weather';
	const CONTENT_TYPE = 'text/plain';
	const WEATHER_REQUEST = 'Please report the weather condition';
	const WEATHER_REPORT = '+20..+24°C, no precipitation, light wind';
	const EXPIRES = 3600;

	// What the notifier made of a SUBSCRIBE it received.
	type SubscribeSeen = {
		isUnsubscribe: boolean;
		method: string;
		contact?: string;
		accept?: string;
		body?: string;
		contentType?: string;
	};

	// What the subscriber made of a NOTIFY it received.
	type NotifySeen = {
		isFinal: boolean;
		method: string;
		contact?: string;
		state?: string;
		body?: string;
		contentType?: string;
	};

	type Result = {
		/**
		 * The subscriber. The termination codes live on it, as a plain object
		 * in the implementation, and are not reachable statically.
		 */
		subscriber: Subscriber;
		// Everything that happened, in order.
		events: EVENT[];
		// The initial SUBSCRIBE, as the notifier side of the UA saw it.
		initialSubscribe: { ruri: string; event?: string };
		subscribes: SubscribeSeen[];
		notifies: NotifySeen[];
		termination: {
			code: number;
			reason?: string;
			retryAfter?: number;
		};
		// Expires of every SUBSCRIBE that left the UA.
		sentExpires: string[];
	};

	/**
	 * A UA subscribing to itself over a loop socket: it answers its own
	 * SUBSCRIBE as a notifier, reports the weather once, and the subscriber
	 * then unsubscribes.
	 */
	async function runSubscription(
		terminate: { reason?: string; retryAfter?: number } = {}
	): Promise<Result> {
		const socket = new LoopSocket();

		const ua = new UA({
			sockets: socket,
			uri: REQUEST_URI,
			contactUri: CONTACT_URI,
			register: false,
		});

		const events: EVENT[] = [];
		const subscribes: SubscribeSeen[] = [];
		const notifies: NotifySeen[] = [];

		let initialSubscribe!: Result['initialSubscribe'];
		let termination!: Result['termination'];

		// The notifier side.
		ua.on('newSubscribe', ({ request }) => {
			events.push(EVENT.UA_NEW_SUBSCRIBE);

			initialSubscribe = {
				ruri: request.ruri.toString(),
				event: request.parseHeader('event')?.event,
			};

			const notifier = ua.notify({
				subscribe: request,
				contentType: CONTENT_TYPE,
				pending: false,
			});

			notifier.on(
				'subscribe',
				({ isUnsubscribe, request: subscribe, body, contentType }) => {
					events.push(
						isUnsubscribe
							? EVENT.NOTIFIER_UNSUBSCRIBE
							: EVENT.NOTIFIER_SUBSCRIBE
					);

					subscribes.push({
						isUnsubscribe,
						method: subscribe.method,
						contact: subscribe.getHeader('contact'),
						accept: subscribe.getHeader('accept'),
						body,
						contentType,
					});

					if (isUnsubscribe) {
						notifier.terminate({ body: WEATHER_REPORT, ...terminate });
					} else {
						notifier.notify(WEATHER_REPORT);
					}
				}
			);

			notifier.on('terminated', () => events.push(EVENT.NOTIFIER_TERMINATED));

			notifier.start();
		});

		await startUA(ua);
		events.push(EVENT.UA_CONNECTED);

		// The subscriber side.
		const subscriber = ua.subscribe({
			target: TARGET,
			eventName: EVENT_NAME,
			accept: SUBSCRIBE_ACCEPT,
			expires: EXPIRES,
			contentType: CONTENT_TYPE,
		});

		subscriber.on('accepted', () => events.push(EVENT.SUBSCRIBER_ACCEPTED));
		subscriber.on('active', () => events.push(EVENT.SUBSCRIBER_ACTIVE));

		subscriber.on(
			'notify',
			({ isFinal, request: notify, body, contentType }) => {
				events.push(EVENT.SUBSCRIBER_NOTIFY);

				notifies.push({
					isFinal,
					method: notify.method,
					contact: notify.getHeader('contact'),
					state: notify.parseHeader('subscription-state')?.state,
					body,
					contentType,
				});

				// The weather is in: unsubscribe.
				if (!isFinal) {
					subscriber.terminate(WEATHER_REQUEST);
				}
			}
		);

		subscriber.on('terminated', ({ terminationCode, reason, retryAfter }) => {
			events.push(EVENT.SUBSCRIBER_TERMINATED);

			termination = { code: terminationCode, reason, retryAfter };

			ua.stop();
		});

		subscriber.subscribe(WEATHER_REQUEST);
		events.push(EVENT.SUBSCRIBE_SENT);

		await untilDisconnected(ua);

		return {
			subscriber,
			events,
			initialSubscribe,
			subscribes,
			notifies,
			termination,
			sentExpires: sentSubscribeExpires(socket),
		};
	}

	test('a subscription from the initial SUBSCRIBE to the final NOTIFY', async () => {
		const result = await runSubscription();

		expect(result.events).toEqual([
			EVENT.UA_CONNECTED,
			EVENT.SUBSCRIBE_SENT,
			EVENT.UA_NEW_SUBSCRIBE,
			EVENT.NOTIFIER_SUBSCRIBE,
			EVENT.SUBSCRIBER_ACCEPTED,
			EVENT.SUBSCRIBER_ACTIVE,
			EVENT.SUBSCRIBER_NOTIFY,
			EVENT.NOTIFIER_UNSUBSCRIBE,
			EVENT.NOTIFIER_TERMINATED,
			EVENT.SUBSCRIBER_NOTIFY,
			EVENT.SUBSCRIBER_TERMINATED,
		]);

		expect(result.initialSubscribe).toEqual({
			ruri: REQUEST_URI,
			event: EVENT_NAME,
		});

		const subscribe = {
			method: 'SUBSCRIBE',
			contact: `<${CONTACT_URI}>`,
			accept: SUBSCRIBE_ACCEPT,
			body: WEATHER_REQUEST,
			contentType: CONTENT_TYPE,
		};

		expect(result.subscribes).toEqual([
			{ ...subscribe, isUnsubscribe: false },
			// The un-SUBSCRIBE carries the same body as the initial one here,
			// because terminate() was given that body.
			{ ...subscribe, isUnsubscribe: true },
		]);

		const notify = {
			method: 'NOTIFY',
			contact: `<${CONTACT_URI}>`,
			body: WEATHER_REPORT,
			contentType: CONTENT_TYPE,
		};

		expect(result.notifies).toEqual([
			{ ...notify, isFinal: false, state: 'active' },
			{ ...notify, isFinal: true, state: 'terminated' },
		]);

		expect(result.termination).toEqual({
			code: TerminationCode.FINAL_NOTIFY_RECEIVED,
			reason: undefined,
			retryAfter: undefined,
		});

		// The initial SUBSCRIBE and the un-SUBSCRIBE, with no refresh in between.
		expect(result.sentExpires).toEqual([`${EXPIRES}`, '0']);
	});

	// RFC 6665 section 8.2.1.
	test('the reason and the retry-after of the final NOTIFY are reported', async () => {
		const result = await runSubscription({
			reason: 'probation',
			retryAfter: 42,
		});

		expect(result.termination).toEqual({
			code: TerminationCode.FINAL_NOTIFY_RECEIVED,
			reason: 'probation',
			retryAfter: 42,
		});
	});

	test('subscriber refuses a target that is not a SIP URI', () => {
		const ua = new UA({
			sockets: new LoopSocket(),
			uri: 'sip:ikq@example.com',
			register: false,
		});

		expect(() =>
			ua.subscribe({
				target: 'sip:',
				eventName: 'weather',
				accept: 'text/plain',
			})
		).toThrow(TypeError);
	});

	test('subscriber gets the final response with "terminated"', async () => {
		const ua = new UA({
			sockets: new LoopSocket(),
			uri: 'sip:ikq@example.com',
			register: false,
		});

		ua.on('newSubscribe', e => {
			e.request.reply(489); // "Bad Event"
		});

		await startUA(ua);

		const subscriber = ua.subscribe({
			target: 'ikq',
			eventName: 'weather',
			accept: 'text/plain',
		});

		let termination!: {
			code: number;
			reason?: string;
			retryAfter?: number;
			status?: number;
		};

		subscriber.on(
			'terminated',
			({ terminationCode, reason, retryAfter, response }) => {
				termination = {
					code: terminationCode,
					reason,
					retryAfter,
					status: response?.statusCode,
				};

				ua.stop();
			}
		);

		subscriber.subscribe();

		await untilDisconnected(ua);

		expect(termination).toEqual({
			code: TerminationCode.SUBSCRIBE_NON_OK_RESPONSE,
			reason: undefined,
			retryAfter: undefined,
			status: 489,
		});
	});

	test('UA.stop() unsubscribes', async () => {
		// A stopped UA drops incoming requests, so it cannot be its own
		// notifier: the subscriber and the notifier are two UAs.
		const [subscriberSocket, notifierSocket] = LoopSocket.pair();

		const subscriberUA = new UA({
			sockets: subscriberSocket,
			uri: 'sip:alice@example.com',
			contactUri: 'sip:alice@abcdefabcdef.invalid;transport=ws',
			register: false,
		});

		const notifierUA = new UA({
			sockets: notifierSocket,
			uri: 'sip:ikq@example.com',
			contactUri: 'sip:ikq@abcdefabcdef.invalid;transport=ws',
			register: false,
		});

		notifierUA.on('newSubscribe', e => {
			const notifier = notifierUA.notify({
				subscribe: e.request,
				contentType: 'text/plain',
				pending: false,
			});

			notifier.on('subscribe', ({ isUnsubscribe }) => {
				if (isUnsubscribe) {
					notifier.terminate();
				} else {
					notifier.notify();
				}
			});

			notifier.start();
		});

		await Promise.all([startUA(notifierUA), startUA(subscriberUA)]);

		const subscriber = subscriberUA.subscribe({
			target: 'sip:ikq@example.com',
			eventName: 'weather',
			accept: 'text/plain',
			expires: EXPIRES,
		});

		// What the subscriber had sent by the time its UA was stopped.
		let sentOnStop: string[] = [];
		let terminationCode: number | undefined;

		subscriber.on('active', () => {
			subscriberUA.stop();

			sentOnStop = sentSubscribeExpires(subscriberSocket);
		});

		subscriber.on('terminated', event => {
			terminationCode = event.terminationCode;

			notifierUA.stop();
		});

		subscriber.subscribe();

		await Promise.all([
			untilDisconnected(subscriberUA),
			untilDisconnected(notifierUA),
		]);

		// The un-SUBSCRIBE left before the UA closed.
		expect(sentOnStop).toEqual([`${EXPIRES}`, '0']);
		expect(terminationCode).toBe(TerminationCode.UA_STOPPED);
	});
});

// RFC 6665 4.1.2.4: the NOTIFY that creates the subscription dialog may reach
// the subscriber before the 2xx response to the initial SUBSCRIBE.
describe('subscriber receiving the initial NOTIFY', () => {
	const EVENT_NAME = 'weather';
	const CONTENT_TYPE = 'text/plain';
	const WEATHER_REPORT = '+20..+24C, no precipitation, light wind';
	const SUBSCRIBER_URI = 'sip:alice@example.com';
	const SUBSCRIBER_CONTACT_URI = 'sip:alice@abcdefabcdef.invalid;transport=ws';
	const NOTIFIER_URI = 'sip:ikq@example.com';
	const NOTIFIER_CONTACT_URI = 'sip:ikq@fedcbafedcba.invalid;transport=ws';
	const NOTIFIER_TAG = 'notifiertag';
	const EXPIRES = 3600;

	/**
	 * A socket that plays the notifier role by itself, so that the test decides
	 * whether the initial NOTIFY travels before or after the 2xx response to the
	 * initial SUBSCRIBE.
	 */
	class NotifierSocket extends TestSocket {
		private notifyCount = 0;

		constructor(
			private readonly notifyFirst: boolean,
			// How the notifier spells the active state. RFC 6665 makes it a
			// token, so any case is legal.
			private readonly activeState = 'active'
		) {
			super();
		}

		protected override onRequest(request: string): void {
			if (method(request) !== 'SUBSCRIBE') {
				return;
			}

			const expires = header(request, 'Expires');
			const initial = !tag(header(request, 'To'));
			const unsubscribe = expires === '0';

			const ok = buildResponse(request, 200, {
				toTag: NOTIFIER_TAG,
				extraHeaders: [
					`Contact: <${NOTIFIER_CONTACT_URI}>`,
					`Expires: ${expires}`,
				],
			});

			// The notifier only sends the initial and the final NOTIFY.
			if (!initial && !unsubscribe) {
				this.receive(ok);

				return;
			}

			const to = header(request, 'To');

			const notify = buildRequest('NOTIFY', SUBSCRIBER_CONTACT_URI, {
				from: initial ? `${to};tag=${NOTIFIER_TAG}` : to,
				to: header(request, 'From'),
				callId: header(request, 'Call-ID'),
				cseq: ++this.notifyCount,
				extraHeaders: [
					`Event: ${EVENT_NAME}`,
					unsubscribe
						? 'Subscription-State: terminated;reason=timeout'
						: `Subscription-State: ${this.activeState};expires=${EXPIRES}`,
					`Contact: <${NOTIFIER_CONTACT_URI}>`,
				],
				contentType: CONTENT_TYPE,
				body: unsubscribe ? '' : WEATHER_REPORT,
			});

			this.receive(
				...(initial && this.notifyFirst ? [notify, ok] : [ok, notify])
			);
		}
	}

	type Result = {
		accepted: number;
		active: number;
		notifies: (string | undefined)[];
		notifyResponses: string[];
		terminatedByFinalNotify: boolean;
		// The SUBSCRIBE sent to refresh the subscription. Within the subscription
		// dialog it is addressed to the notifier Contact, carries the remote tag
		// and continues the CSeq of the initial SUBSCRIBE.
		refreshRequestUri: string;
		refreshToTag?: string;
		refreshCseqIncrement: number;
	};

	const ESTABLISHED_SUBSCRIPTION: Result = {
		accepted: 1,
		active: 1,
		notifies: [WEATHER_REPORT],
		// The initial and the final NOTIFY, both accepted.
		notifyResponses: ['SIP/2.0 200 OK', 'SIP/2.0 200 OK'],
		terminatedByFinalNotify: true,
		refreshRequestUri: NOTIFIER_CONTACT_URI,
		refreshToTag: NOTIFIER_TAG,
		refreshCseqIncrement: 1,
	};

	async function runSubscription(
		notifyFirst: boolean,
		activeState?: string
	): Promise<Result> {
		const socket = new NotifierSocket(notifyFirst, activeState);

		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contactUri: SUBSCRIBER_CONTACT_URI,
			register: false,
		});

		let accepted = 0;
		let active = 0;
		let terminatedByFinalNotify = false;
		const notifies: (string | undefined)[] = [];

		await startUA(ua);

		const subscriber = ua.subscribe({
			target: NOTIFIER_URI,
			eventName: EVENT_NAME,
			accept: CONTENT_TYPE,
			expires: EXPIRES,
		});

		subscriber.on('accepted', () => accepted++);
		subscriber.on('active', () => active++);
		subscriber.on('notify', ({ body }) => {
			notifies.push(body);
		});
		subscriber.on('terminated', ({ terminationCode }) => {
			terminatedByFinalNotify =
				terminationCode === TerminationCode.FINAL_NOTIFY_RECEIVED;

			// Let the pending transactions die before closing the UA.
			setTimeout(() => ua.stop(), 50);
		});

		subscriber.subscribe();

		// Both the 2xx and the initial NOTIFY are delivered by then.
		await delay(50);

		// Refresh. It must travel within the subscription dialog.
		subscriber.subscribe();

		await delay(50);

		subscriber.terminate();

		await untilDisconnected(ua);

		const subscribes = socket.requests('SUBSCRIBE');
		const initialSubscribe = subscribes[0]!;
		const refresh = subscribes[1]!;

		return {
			accepted,
			active,
			notifies,
			notifyResponses: socket.responses('NOTIFY').map(startLine),
			terminatedByFinalNotify,
			refreshRequestUri: ruri(refresh),
			refreshToTag: tag(header(refresh, 'To')),
			refreshCseqIncrement:
				cseq(refresh).number - cseq(initialSubscribe).number,
		};
	}

	test('after the 2xx response to the initial SUBSCRIBE', async () => {
		expect(await runSubscription(false)).toEqual(ESTABLISHED_SUBSCRIPTION);
	});

	test('before the 2xx response to the initial SUBSCRIBE', async () => {
		expect(await runSubscription(true)).toEqual(ESTABLISHED_SUBSCRIPTION);
	});

	// RFC 6665 section 8.2.3: the state is a token, so it is case
	// insensitive.
	test('whatever case the notifier writes the state in', async () => {
		expect(await runSubscription(false, 'Active')).toEqual(
			ESTABLISHED_SUBSCRIPTION
		);
	});

	// Everything a notifier sends travels in the dialog `start()` creates.
	// `notify()` used to send `expires=NaN` and then throw a bare `TypeError`
	// on the dialog, and `terminate()` threw the same.
	test('a notifier refuses to send before it has started', async () => {
		class SubscribeSocket extends TestSocket {
			protected override onRequest(): void {
				// Nothing answers here. The notifier is never started.
			}
		}

		const socket = new SubscribeSocket();

		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contactUri: SUBSCRIBER_CONTACT_URI,
			register: false,
		});

		let notifier: Notifier | undefined;

		ua.on('newSubscribe', ({ request }) => {
			notifier = ua.notify({
				subscribe: request,
				contentType: CONTENT_TYPE,
				pending: false,
			});
		});

		await startUA(ua);

		socket.receive(
			buildRequest('SUBSCRIBE', SUBSCRIBER_CONTACT_URI, {
				from: `<${NOTIFIER_URI}>;tag=${NOTIFIER_TAG}`,
				to: `<${SUBSCRIBER_URI}>`,
				callId: 'a-call-of-its-own',
				cseq: 1,
				extraHeaders: [
					`Event: ${EVENT_NAME}`,
					`Expires: ${EXPIRES}`,
					`Accept: ${CONTENT_TYPE}`,
					`Contact: <${NOTIFIER_CONTACT_URI}>`,
				],
			})
		);

		await delay(50);

		const sent = socket.requests('NOTIFY').length;

		await stopUA(ua);

		expectDefined(notifier);

		// A `let` widens again inside a closure, so the narrowing is kept here.
		const unstarted = notifier;

		expect(() => unstarted.notify('too early')).toThrow(InvalidStateError);
		expect(() => unstarted.terminate()).toThrow(InvalidStateError);
		expect(sent).toBe(0);
	});

	// RFC 6665 section 4.1.3 defines pending, active and terminated. `init`
	// and `notifyWait` are states of the subscriber itself, and a notifier
	// that sends one must not push the subscription back to them.
	test('a state of our own is refused', async () => {
		const socket = new NotifierSocket(false, 'init');

		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contactUri: SUBSCRIBER_CONTACT_URI,
			register: false,
		});

		await startUA(ua);

		const subscriber = ua.subscribe({
			target: NOTIFIER_URI,
			eventName: EVENT_NAME,
			accept: CONTENT_TYPE,
			expires: EXPIRES,
		});

		let terminationCode: TerminationCode | undefined;

		subscriber.on('terminated', event => {
			terminationCode = event.terminationCode;
		});

		subscriber.subscribe();

		await delay(50);

		const answers = socket.responses('NOTIFY').map(startLine);
		const subscribes = socket.requests('SUBSCRIBE').length;

		await stopUA(ua);

		expect(answers).toEqual(['SIP/2.0 400 Bad Request']);
		expect(terminationCode).toBe(TerminationCode.WRONG_NOTIFY_RECEIVED);
		expect(subscribes).toBe(1);
	});
});

describe('a SIP UA answering a SUBSCRIBE it cannot serve', () => {
	const URI = 'sip:alice@example.com';
	const CONTACT_URI = 'sip:alice@abcdefabcdef.invalid;transport=ws';
	const REMOTE = 'sip:bob@example.com';
	const CALL_ID = 'the-call-id';

	/**
	 * Answers every request the UA sends, so that the final NOTIFY of a
	 * notifier does not keep the UA waiting as it stops.
	 */
	class PlainSocket extends TestSocket {
		protected override onRequest(request: string): void {
			this.receive(buildResponse(request, 200, { toTag: 'remotetag' }));
		}
	}

	/**
	 * Feeds a UA a SUBSCRIBE carrying the given header fields and returns the
	 * status line it is answered with.
	 *
	 * @param fields - Header fields of the SUBSCRIBE, on top of the From, the
	 *   To and the Call-ID.
	 * @param listening - Whether the application listens for 'newSubscribe'.
	 */
	async function subscribeAnswer({
		fields,
		listening = true,
	}: {
		fields: string[];
		listening?: boolean;
	}): Promise<string | undefined> {
		const socket = new PlainSocket();
		const ua = new UA({
			sockets: socket,
			uri: URI,
			contactUri: CONTACT_URI,
			register: false,
		});

		if (listening) {
			ua.on('newSubscribe', ({ request }) => {
				ua.notify({ subscribe: request, contentType: 'text/plain' }).start();
			});
		}

		await startUA(ua);

		socket.receive(
			buildRequest('SUBSCRIBE', URI, {
				from: `<${REMOTE}>;tag=remotetag`,
				to: `<${URI}>`,
				callId: CALL_ID,
				cseq: 1,
				extraHeaders: fields,
			})
		);

		await delay(50);

		const answer = socket.responses('SUBSCRIBE').map(startLine)[0];

		await stopUA(ua);

		return answer;
	}

	// The whole SUBSCRIBE, so that only the one field under test is missing.
	const WELL_FORMED = [
		'Event: weather',
		'Expires: 3600',
		`Contact: <${REMOTE}>`,
	];

	// RFC 6665 section 4.2.1: a notifier that does not support the event
	// package answers 489. An application with no listener supports none, and
	// 405 contradicted the Allow header of that very response, which lists
	// SUBSCRIBE.
	test('an application that serves no subscription answers 489', async () => {
		await expect(
			subscribeAnswer({ fields: WELL_FORMED, listening: false })
		).resolves.toBe('SIP/2.0 489 Bad Event');
	});

	// RFC 6665 section 8.2.1: a SUBSCRIBE with no Event header field is
	// answered 400.
	test('a SUBSCRIBE with no Event is answered 400', async () => {
		await expect(
			subscribeAnswer({
				fields: ['Expires: 3600', `Contact: <${REMOTE}>`],
			})
		).resolves.toBe('SIP/2.0 400 Bad Request');
	});

	test('a SUBSCRIBE with no Contact is answered 400', async () => {
		await expect(
			subscribeAnswer({ fields: ['Event: weather', 'Expires: 3600'] })
		).resolves.toBe('SIP/2.0 400 Bad Request');
	});

	test('a SUBSCRIBE whose Expires is not a number is answered 400', async () => {
		await expect(
			subscribeAnswer({
				fields: ['Event: weather', 'Expires: soon', `Contact: <${REMOTE}>`],
			})
		).resolves.toBe('SIP/2.0 400 Bad Request');
	});

	// The SUBSCRIBE passes `checkSubscribe()` and still forms no dialog, so
	// the notifier is left with nothing to send in.
	test('a SUBSCRIBE that forms no dialog leaves the notifier terminated', async () => {
		const socket = new PlainSocket();
		const ua = new UA({
			sockets: socket,
			uri: URI,
			contactUri: CONTACT_URI,
			register: false,
		});

		let notifier: Notifier | undefined;

		ua.on('newSubscribe', ({ request }) => {
			notifier = ua.notify({ subscribe: request, contentType: 'text/plain' });
			notifier.start();
		});

		await startUA(ua);

		// No From tag, so there is no remote tag to build the dialog id with.
		socket.receive(
			buildRequest('SUBSCRIBE', URI, {
				from: `<${REMOTE}>`,
				to: `<${URI}>`,
				callId: CALL_ID,
				cseq: 1,
				extraHeaders: WELL_FORMED,
			})
		);

		await delay(50);

		const answer = socket.responses('SUBSCRIBE').map(startLine)[0];

		await stopUA(ua);

		expectDefined(notifier);

		// A `let` widens again inside a closure, so the narrowing is kept here.
		const dialogless = notifier;

		expect(answer).toBe('SIP/2.0 400 Bad Request');

		// The subscription is over, and the notifier says so instead of
		// failing on the dialog it never got.
		expect(() => dialogless.notify('nowhere to send')).toThrow(
			InvalidStateError
		);
		expect(socket.requests('NOTIFY')).toHaveLength(0);
	});

	// The control: the very same SUBSCRIBE, well formed and listened for.
	test('a well formed SUBSCRIBE is accepted', async () => {
		await expect(subscribeAnswer({ fields: WELL_FORMED })).resolves.toBe(
			'SIP/2.0 200 OK'
		);
	});
});

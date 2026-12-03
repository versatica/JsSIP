import { setTimeout as delay } from 'timers/promises';

import './include/common';
import LoopSocket from './include/LoopSocket';
import TestSocket from './include/TestSocket';
import {
	buildRequest,
	buildResponse,
	cseq,
	header,
	method,
	ruri,
	startLine,
	tag,
} from './include/sipMessage';

import { startUA, untilDisconnected } from './include/ua';

import type { Subscriber } from '../Subscriber';
import { UA } from '../JsSIP';
import type { EventHeader, SubscriptionStateHeader } from '../Grammar';

/**
 * The values are strings so that a mismatch shows the names rather than the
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
		contact: string | undefined;
		accept: string | undefined;
		body: string | undefined;
		contentType: string | undefined;
	};

	// What the subscriber made of a NOTIFY it received.
	type NotifySeen = {
		isFinal: boolean;
		method: string;
		contact: string | undefined;
		state: string | undefined;
		body: string | undefined;
		contentType: string | undefined;
	};

	type Result = {
		/**
		 * The subscriber, which is where the termination codes live: they are
		 * a plain object in the implementation, not reachable statically.
		 */
		subscriber: Subscriber;
		// Everything that happened, in order.
		events: EVENT[];
		// The initial SUBSCRIBE, as the notifier side of the UA saw it.
		initialSubscribe: { ruri: string; event: string | undefined };
		subscribes: SubscribeSeen[];
		notifies: NotifySeen[];
		termination: {
			code: number;
			reason: string | undefined;
			retryAfter: number | undefined;
		};
		// Expires of every SUBSCRIBE that left the UA.
		sentExpires: string[];
	};

	/**
	 * A UA subscribing to itself over a loop socket: it answers its own
	 * SUBSCRIBE as a notifier, reports the weather once, and the subscriber
	 * then unsubscribes.
	 */
	async function runSubscription(): Promise<Result> {
		const socket = new LoopSocket();

		const ua = new UA({
			sockets: socket,
			uri: REQUEST_URI,
			contact_uri: CONTACT_URI,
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
				event: request.parseHeader<EventHeader>('event')?.event,
			};

			const notifier = ua.notify(request, CONTENT_TYPE, { pending: false });

			notifier.on(
				'subscribe',
				(isUnsubscribe, subscribe, body, contentType) => {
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
						notifier.terminate(WEATHER_REPORT);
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
		const subscriber = ua.subscribe(TARGET, EVENT_NAME, SUBSCRIBE_ACCEPT, {
			expires: EXPIRES,
			contentType: CONTENT_TYPE,
		});

		subscriber.on('accepted', () => events.push(EVENT.SUBSCRIBER_ACCEPTED));
		subscriber.on('active', () => events.push(EVENT.SUBSCRIBER_ACTIVE));

		subscriber.on('notify', (isFinal, notify, body, contentType) => {
			events.push(EVENT.SUBSCRIBER_NOTIFY);

			notifies.push({
				isFinal,
				method: notify.method,
				contact: notify.getHeader('contact'),
				state:
					notify.parseHeader<SubscriptionStateHeader>('subscription-state')
						?.state,
				body,
				contentType,
			});

			// The weather is in: unsubscribe.
			if (!isFinal) {
				subscriber.terminate(WEATHER_REQUEST);
			}
		});

		subscriber.on('terminated', (code, reason, retryAfter) => {
			events.push(EVENT.SUBSCRIBER_TERMINATED);

			termination = { code, reason, retryAfter };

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
			// because that is what terminate() was given.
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
			code: result.subscriber.C.FINAL_NOTIFY_RECEIVED,
			reason: undefined,
			retryAfter: undefined,
		});

		// The initial SUBSCRIBE and the un-SUBSCRIBE, with no refresh in between.
		expect(result.sentExpires).toEqual([`${EXPIRES}`, '0']);
	});

	test('subscriber refuses a target that is not a SIP URI', () => {
		const ua = new UA({
			sockets: new LoopSocket(),
			uri: 'sip:ikq@example.com',
			register: false,
		});

		expect(() => ua.subscribe('sip:', 'weather', 'text/plain', {})).toThrow(
			TypeError
		);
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

		const subscriber = ua.subscribe('ikq', 'weather', 'text/plain', {});

		let termination!: {
			code: number;
			reason: string | undefined;
			retryAfter: number | undefined;
			status: number | undefined;
		};

		subscriber.on('terminated', (code, reason, retryAfter, response) => {
			termination = { code, reason, retryAfter, status: response?.status_code };

			ua.stop();
		});

		subscriber.subscribe();

		await untilDisconnected(ua);

		expect(termination).toEqual({
			code: subscriber.C.SUBSCRIBE_NON_OK_RESPONSE,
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
			contact_uri: 'sip:alice@abcdefabcdef.invalid;transport=ws',
			register: false,
		});

		const notifierUA = new UA({
			sockets: notifierSocket,
			uri: 'sip:ikq@example.com',
			contact_uri: 'sip:ikq@abcdefabcdef.invalid;transport=ws',
			register: false,
		});

		notifierUA.on('newSubscribe', e => {
			const notifier = notifierUA.notify(e.request, 'text/plain', {
				pending: false,
			});

			notifier.on('subscribe', isUnsubscribe => {
				if (isUnsubscribe) {
					notifier.terminate();
				} else {
					notifier.notify();
				}
			});

			notifier.start();
		});

		await Promise.all([startUA(notifierUA), startUA(subscriberUA)]);

		const subscriber = subscriberUA.subscribe(
			'sip:ikq@example.com',
			'weather',
			'text/plain',
			{ expires: EXPIRES }
		);

		// What the subscriber had sent by the time its UA was stopped.
		let sentOnStop: string[] = [];
		let terminationCode: number | undefined;

		subscriber.on('active', () => {
			subscriberUA.stop();

			sentOnStop = sentSubscribeExpires(subscriberSocket);
		});

		subscriber.on('terminated', code => {
			terminationCode = code;

			notifierUA.stop();
		});

		subscriber.subscribe();

		await Promise.all([
			untilDisconnected(subscriberUA),
			untilDisconnected(notifierUA),
		]);

		// The un-SUBSCRIBE left before the UA closed.
		expect(sentOnStop).toEqual([`${EXPIRES}`, '0']);
		expect(terminationCode).toBe(subscriber.C.UA_STOPPED);
	});

	test('notifier answers 489 when nobody listens to "newSubscribe"', async () => {
		const socket = new LoopSocket();

		const ua = new UA({
			sockets: socket,
			uri: 'sip:ikq@example.com',
			register: false,
		});

		await startUA(ua);

		const subscriber = ua.subscribe('ikq', 'weather', 'text/plain', {});

		let terminationCode: number | undefined;

		subscriber.on('terminated', code => {
			terminationCode = code;

			ua.stop();
		});

		subscriber.subscribe();

		await untilDisconnected(ua);

		expect(terminationCode).toBe(subscriber.C.SUBSCRIBE_NON_OK_RESPONSE);
		expect(socket.responses('SUBSCRIBE').map(startLine)).toEqual([
			'SIP/2.0 489 Bad Event',
		]);
	});

	test('notifier answers 400 to a SUBSCRIBE without Event header', async () => {
		// The Event header is removed from the SUBSCRIBE on its way.
		class NoEventSocket extends LoopSocket {
			protected override onRequest(message: string): void {
				super.onRequest(message.replace(/\r\nEvent:[^\r]*/i, ''));
			}
		}

		const socket = new NoEventSocket();

		const ua = new UA({
			sockets: socket,
			uri: 'sip:ikq@example.com',
			register: false,
		});

		const newSubscribe = jest.fn();

		ua.on('newSubscribe', newSubscribe);

		await startUA(ua);

		const subscriber = ua.subscribe('ikq', 'weather', 'text/plain', {});

		let terminationCode: number | undefined;

		subscriber.on('terminated', code => {
			terminationCode = code;

			ua.stop();
		});

		subscriber.subscribe();

		await untilDisconnected(ua);

		expect(terminationCode).toBe(subscriber.C.SUBSCRIBE_NON_OK_RESPONSE);
		expect(socket.responses('SUBSCRIBE').map(startLine)).toEqual([
			'SIP/2.0 400 Bad Request',
		]);
		// A malformed SUBSCRIBE does not reach the application.
		expect(newSubscribe).not.toHaveBeenCalled();
	});

	test('UA.stop() sends the final NOTIFY', async () => {
		// A stopped UA drops incoming requests, so it cannot be its own
		// subscriber: the subscriber and the notifier are two UAs.
		const [subscriberSocket, notifierSocket] = LoopSocket.pair();

		const subscriberUA = new UA({
			sockets: subscriberSocket,
			uri: 'sip:alice@example.com',
			contact_uri: 'sip:alice@abcdefabcdef.invalid;transport=ws',
			register: false,
		});

		const notifierUA = new UA({
			sockets: notifierSocket,
			uri: 'sip:ikq@example.com',
			contact_uri: 'sip:ikq@abcdefabcdef.invalid;transport=ws',
			register: false,
		});

		const terminated: string[] = [];
		let notifierTerminationCode: number | undefined;
		let finalNotifyCode: number | undefined;

		notifierUA.on('newSubscribe', e => {
			const notifier = notifierUA.notify(e.request, 'text/plain', {
				pending: false,
			});

			notifier.on('subscribe', isUnsubscribe => {
				if (!isUnsubscribe) {
					notifier.notify();
				}
			});

			notifier.on('terminated', code => {
				terminated.push('notifier');
				notifierTerminationCode = code;
				finalNotifyCode = notifier.C.FINAL_NOTIFY_SENT;
			});

			notifier.start();
		});

		await Promise.all([startUA(notifierUA), startUA(subscriberUA)]);

		const subscriber = subscriberUA.subscribe(
			'sip:ikq@example.com',
			'weather',
			'text/plain',
			{ expires: EXPIRES }
		);

		let subscriberTerminationCode: number | undefined;

		subscriber.on('active', () => {
			notifierUA.stop();
		});

		subscriber.on('terminated', code => {
			terminated.push('subscriber');
			subscriberTerminationCode = code;

			subscriberUA.stop();
		});

		subscriber.subscribe();

		await Promise.all([
			untilDisconnected(subscriberUA),
			untilDisconnected(notifierUA),
		]);

		expect(terminated).toEqual(['notifier', 'subscriber']);
		expect(notifierTerminationCode).toBe(finalNotifyCode);
		expect(subscriberTerminationCode).toBe(subscriber.C.FINAL_NOTIFY_RECEIVED);
		expect(
			notifierSocket
				.requests('NOTIFY')
				.map(message => header(message, 'Subscription-State'))
				.at(-1)
		).toMatch(/^terminated/);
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

		constructor(private readonly notifyFirst: boolean) {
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
						: `Subscription-State: active;expires=${EXPIRES}`,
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
		refreshToTag: string | undefined;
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

	async function runSubscription(notifyFirst: boolean): Promise<Result> {
		const socket = new NotifierSocket(notifyFirst);

		const ua = new UA({
			sockets: socket,
			uri: SUBSCRIBER_URI,
			contact_uri: SUBSCRIBER_CONTACT_URI,
			register: false,
		});

		let accepted = 0;
		let active = 0;
		let terminatedByFinalNotify = false;
		const notifies: (string | undefined)[] = [];

		await startUA(ua);

		const subscriber = ua.subscribe(NOTIFIER_URI, EVENT_NAME, CONTENT_TYPE, {
			expires: EXPIRES,
		});

		subscriber.on('accepted', () => accepted++);
		subscriber.on('active', () => active++);
		subscriber.on('notify', (_isFinal, _request, body) => notifies.push(body));
		subscriber.on('terminated', code => {
			terminatedByFinalNotify = code === subscriber.C.FINAL_NOTIFY_RECEIVED;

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
});

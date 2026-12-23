// Turns the UA lifecycle events into promises, so that tests read as a
// sequence of steps instead of nested callbacks.

import type { UA } from '../../UA.js';

/**
 * Starts the UA and resolves once it is connected.
 */
export function startUA(ua: UA): Promise<void> {
	const connected = untilConnected(ua);

	ua.start();

	return connected;
}

/**
 * Stops the UA and resolves once it is disconnected.
 */
export function stopUA(ua: UA): Promise<void> {
	const disconnected = untilDisconnected(ua);

	ua.stop();

	return disconnected;
}

/**
 * Resolves when the UA connects.
 */
export function untilConnected(ua: UA): Promise<void> {
	return new Promise(resolve => {
		ua.on('connected', () => resolve());
	});
}

/**
 * Resolves when the UA gets its first binding registered.
 */
export function untilRegistered(ua: UA): Promise<void> {
	return new Promise(resolve => {
		ua.on('registered', () => resolve());
	});
}

/**
 * Resolves when the UA disconnects, whoever stopped it.
 */
export function untilDisconnected(ua: UA): Promise<void> {
	return new Promise(resolve => {
		ua.on('disconnected', () => resolve());
	});
}

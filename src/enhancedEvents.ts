/* eslint-disable @typescript-eslint/no-explicit-any */

// NOTE: In Node.js `events` is always the native module, even if the npm
// `events` package (in `dependencies`) is installed. Bundlers for the browser
// resolve it to that npm package instead.
import { EventEmitter as RuntimeEventEmitter } from 'events';
// NOTE: Types are taken from the npm `events` package (via the
// `@types/events-alias` alias in `dependencies`) so the generated TypeScript
// declarations don't depend on Node.js types.
import type { EventEmitter as EventEmitterType, Listener } from 'events-alias';

const EventEmitter = RuntimeEventEmitter as unknown as typeof EventEmitterType;

type Events = Record<string, any[]>;

/**
 * @internal
 */
export class EnhancedEventEmitter<
	E extends Events = Events,
> extends EventEmitter {
	constructor() {
		super();

		this.setMaxListeners(Infinity);
	}

	/**
	 * @internal
	 */
	override emit<K extends keyof E & string>(
		eventName: K,
		...args: E[K]
	): boolean {
		return super.emit(eventName, ...args);
	}

	/**
	 * @internal
	 */
	override on<K extends keyof E & string>(
		eventName: K,
		listener: (...args: E[K]) => void
	): this {
		super.on(eventName, listener as (...args: any[]) => void);

		return this;
	}

	/**
	 * @internal
	 */
	override off<K extends keyof E & string>(
		eventName: K,
		listener: (...args: E[K]) => void
	): this {
		super.off(eventName, listener as (...args: any[]) => void);

		return this;
	}

	/**
	 * @internal
	 */
	override addListener<K extends keyof E & string>(
		eventName: K,
		listener: (...args: E[K]) => void
	): this {
		super.on(eventName, listener as (...args: any[]) => void);

		return this;
	}

	/**
	 * @internal
	 */
	override prependListener<K extends keyof E & string>(
		eventName: K,
		listener: (...args: E[K]) => void
	): this {
		super.prependListener(eventName, listener as (...args: any[]) => void);

		return this;
	}

	/**
	 * @internal
	 */
	override once<K extends keyof E & string>(
		eventName: K,
		listener: (...args: E[K]) => void
	): this {
		super.once(eventName, listener as (...args: any[]) => void);

		return this;
	}

	/**
	 * @internal
	 */
	override prependOnceListener<K extends keyof E & string>(
		eventName: K,
		listener: (...args: E[K]) => void
	): this {
		super.prependOnceListener(eventName, listener as (...args: any[]) => void);

		return this;
	}

	/**
	 * @internal
	 */
	override removeListener<K extends keyof E & string>(
		eventName: K,
		listener: (...args: E[K]) => void
	): this {
		super.off(eventName, listener as (...args: any[]) => void);

		return this;
	}

	/**
	 * @internal
	 */
	override removeAllListeners<K extends keyof E & string>(eventName?: K): this {
		// NOTE: The parent only removes the listeners of all events if called
		// without arguments, not if called with `undefined`.
		if (eventName === undefined) {
			super.removeAllListeners();
		} else {
			super.removeAllListeners(eventName);
		}

		return this;
	}

	/**
	 * @internal
	 */
	override listenerCount<K extends keyof E & string>(eventName: K): number {
		return super.listenerCount(eventName);
	}

	/**
	 * @internal
	 */
	override eventNames(): (keyof E & string)[] {
		return super.eventNames() as (keyof E & string)[];
	}

	/**
	 * @internal
	 */
	override listeners<K extends keyof E & string>(eventName: K): Listener[] {
		return super.listeners(eventName);
	}

	/**
	 * @internal
	 */
	override rawListeners<K extends keyof E & string>(eventName: K): Listener[] {
		return super.rawListeners(eventName);
	}
}

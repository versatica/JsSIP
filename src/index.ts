/**
 * The entry point of the library.
 *
 * What an application builds itself is here, and each of those names also has
 * a module of its own: `import { UA } from 'jssip'` gives the same class as
 * `import { UA } from 'jssip/UA'`.
 *
 * Everything else is reached through the module that owns it. A `Subscriber`,
 * a `Message` or a `DTMF` is built by the library and handed over, so an
 * application only names it to write a type: `import type { Subscriber } from
 * 'jssip/Subscriber'`.
 *
 * @module JsSIP
 */

import debug from 'debug';

// `__JSSIP_VERSION__` is a placeholder that `npm-scripts.mjs` rewrites in
// `lib/` with what `package.json` holds, so that nothing has to read the
// manifest at run time. `constants.ts` carries it too, in `USER_AGENT`.

/**
 * Expose the version of the library.
 */
export const version: string = '__JSSIP_VERSION__';

/**
 * Expose `Cause`, `Originator` and `Direction`, the values events and errors
 * report with.
 */
export * as common from './common.js';

/**
 * Expose the errors we throw.
 */
export * as errors from './errors.js';

/**
 * Expose the SIP grammar as a tool: parse a header field, a URI, etc.
 */
export * as grammar from './grammar.js';

/**
 * Expose the UA class, which is where an application starts.
 */
export { UA } from './UA.js';

/**
 * Expose the NameAddrHeader class, a header field that carries a URI.
 */
export { NameAddrHeader } from './NameAddrHeader.js';

/**
 * Expose the URI class.
 */
export { URI } from './URI.js';

/**
 * Expose the WebSocketHandler class, the transport handler we ship. The
 * application builds one per server and gives it to the UA in `sockets`.
 */
export { WebSocketHandler } from './WebSocketHandler.js';

/**
 * Expose the WebRTCMediaHandler class, the media handler we ship. The
 * application builds one per call and gives it to {@link UA.call} or to
 * {@link RTCSession!RTCSession.answer}.
 */
export { WebRTCMediaHandler } from './RTCSession/WebRTCMediaHandler.js';

/**
 * Expose the `debug` module we log through, so that an application can turn
 * the logging on and off.
 *
 * @example
 * ```ts
 * JsSIP.debug.enable('JsSIP:*');
 * ```
 */
export { debug };

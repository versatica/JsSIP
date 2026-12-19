import debug from 'debug';
import { Cause } from './constants.js';
import * as exceptions from './exceptions.js';
import * as grammar from './grammar.js';
import { NameAddrHeader } from './NameAddrHeader.js';
import { RTCSession } from './RTCSession.js';
import { UA } from './UA.js';
import { URI } from './URI.js';
import * as utils from './utils.js';
import { WebSocketHandler } from './WebSocketHandler.js';

export { exceptions, grammar, utils };
export { NameAddrHeader, RTCSession, UA, URI, WebSocketHandler };
export type { Direction, Originator } from './constants.js';
export type { SocketHandler, WeightedSocket } from './SocketHandler.js';

/**
 * The constants an application reads.
 */
export const constants = { Cause };

/**
 * The `debug` module we log through, so that an application can turn the
 * logging on and off.
 *
 * @example
 * ```ts
 * JsSIP.debug.enable('JsSIP:*');
 * ```
 */
export { debug };

// `__JSSIP_NAME__` and `__JSSIP_VERSION__` are placeholders that
// `npm-scripts.mjs` rewrites in `lib/` with what `package.json` holds, so that
// nothing has to read the manifest at run time. They are used below and in
// `C.USER_AGENT`.

/**
 * Name of the library.
 */
export const name: string = '__JSSIP_NAME__';

/**
 * Version of the library.
 */
export const version: string = '__JSSIP_VERSION__';

debug('JsSIP')('version %s', version);

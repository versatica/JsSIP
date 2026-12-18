import debug from 'debug';
import * as C from './Constants';
import * as Exceptions from './Exceptions';
import * as Grammar from './Grammar';
import { NameAddrHeader } from './NameAddrHeader';
import { RTCSession } from './RTCSession';
import { UA } from './UA';
import { URI } from './URI';
import * as Utils from './Utils';
import { WebSocketHandler } from './WebSocketHandler';

export { C, Exceptions, Grammar, Utils };
export { NameAddrHeader, RTCSession, UA, URI, WebSocketHandler };
export type { SocketHandler, WeightedSocket } from './SocketHandler';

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

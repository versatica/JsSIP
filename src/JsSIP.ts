import debug from 'debug';
import { Cause, DTMF_TRANSPORT } from './constants';
import * as exceptions from './exceptions';
import * as grammar from './grammar';
import { NameAddrHeader } from './NameAddrHeader';
import { RTCSession } from './RTCSession';
import { UA } from './UA';
import { URI } from './URI';
import * as utils from './utils';
import { WebSocketHandler } from './WebSocketHandler';

export { exceptions, grammar, utils };
export { NameAddrHeader, RTCSession, UA, URI, WebSocketHandler };
export type { Direction, Originator } from './constants';
export type { SocketHandler, WeightedSocket } from './SocketHandler';

/**
 * The constants an application reads.
 */
export const constants = { Cause, DTMF_TRANSPORT };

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

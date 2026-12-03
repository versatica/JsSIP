import debug from 'debug';

import * as C from './Constants';
import * as Exceptions from './Exceptions';
import * as Grammar from './Grammar';
import { RTCSession } from './RTCSession';
import { UA } from './UA';
import * as Utils from './Utils';
import { WebSocketInterface } from './WebSocketInterface';
import NameAddrHeader = require('./NameAddrHeader');
import URI = require('./URI');

export { C, Exceptions, Grammar, Utils };
export { NameAddrHeader, RTCSession, UA, URI, WebSocketInterface };
export type { Socket, WeightedSocket } from './Socket';

/**
 * The `debug` module the library logs through, so that an application can
 * turn the logging on and off.
 *
 * @example
 * ```ts
 * JsSIP.debug.enable('JsSIP:*');
 * ```
 */
export { debug };

// The two values below are placeholders that `npm-scripts.mjs` rewrites in
// `lib/` with what `package.json` holds, so that nothing has to read the
// manifest at run time. Renaming one here without renaming it there would
// ship the literal text as the value, so the build fails when a placeholder
// is found in no built file.

/**
 * Name of the library.
 */
export const name: string = '__JSSIP_NAME__';

/**
 * Version of the library.
 */
export const version: string = '__JSSIP_VERSION__';

debug('JsSIP')('version %s', version);

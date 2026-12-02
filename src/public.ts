/**
 * The JavaScript SIP library.
 *
 * ```ts
 * import * as JsSIP from 'jssip';
 * ```
 *
 * @remarks
 * - This is the API reference generated from the sources. It currently covers
 *   the modules already ported to TypeScript. The rest are added here as the
 *   port advances.
 *
 * @packageDocumentation
 */

import NameAddrHeader = require('./NameAddrHeader');
import URI = require('./URI');

export { URI, NameAddrHeader };

/**
 * The SIP messages the library sends and receives, and the types they are
 * built from.
 *
 * @remarks
 * - These are not exported by the package. The application gets them in the
 *   events that report a message.
 */
export * as SIPMessage from './SIPMessage';

export { type Socket, type WeightedSocket } from './Socket';

export { WebSocketInterface } from './WebSocketInterface';

export { type Configuration } from './Configuration';

/**
 * SIP constants, response reason phrases and the causes reported in the
 * `failed` and `ended` events.
 *
 * @remarks
 * - Reachable as `JsSIP.C` at runtime.
 */
export * as Constants from './Constants';

/**
 * The errors the library throws.
 *
 * @remarks
 * - Reachable as `JsSIP.Exceptions` at runtime.
 */
export * as Exceptions from './Exceptions';

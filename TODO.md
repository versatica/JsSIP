# TODO

Loose ends noted while porting the library to TypeScript. None of them block
the port.

## Bugs

### `UA.stop()` does not terminate notifiers

`stop()` runs `terminate()` on every session and every subscriber, and `close()`
on every applicant, but it does nothing about notifiers. A notifier that got its
dialog has armed `_setExpiresTimer()`, so with the usual `Expires: 3600` a one
hour `setTimeout` outlives the UA and keeps the process alive.

Found because it hung the new `src/test/test-Dialog.ts`, which now works around
it by calling `notifier.terminate()` before stopping the UA.

### Hanging up before the ACK never sends the BYE

RFC 3261 Section 15 forbids a callee from sending a BYE on a confirmed
dialog until the ACK to its 2xx has arrived, so `RTCSession.terminate()`
defers it. Neither of the two routes it sets up can fire:

```ts
// Save the dialog for later restoration.
const dialog = this.#dialog;

this.receiveRequest = ({ method }) => { /* send the BYE on the ACK */ };
this.#incoming.server_transaction.on('stateChanged', () => { /* or on timeout */ });

this.#ended('local', null, cause);
```

`#ended()` calls `#close()`, which terminates that dialog and sets
`#dialog` to `null`. `Dialog.terminate()` takes it out of the UA table too,
so the ACK no longer matches a dialog and is absorbed by
`UA.receiveRequest()`; the reassigned `receiveRequest` is never reached.
The transaction timeout route fails the same way one step later, since
`sendRequest()` finds no dialog and only logs `no valid early dialog
found`.

The comment names an intent that nothing carries out: the dialog is saved
but never restored. Either hold the dialog open until the ACK, or send the
BYE without one.

Whichever way it is fixed, the session has to stay registered with the UA
until the BYE is sent, or `stop()` will close the transport out from under
it. `UA.#isIdle()` already treats a live session as something to wait for,
and deliberately does not wait on the INVITE server transaction: that one
holds 'accepted' for Timer L whether or not the ACK ever arrives, so it
says nothing about whether anything is outstanding.

`src/test/test-RTCSession.ts` pins the current behaviour, with the
expectation to flip once this is fixed.

### `UA.stop()` has never closed its applicants

The loop over the applicants in `stop()` could not work, on two counts:

- The table was keyed by the applicant itself, `this._applicants[message] =
  message`, so every `Message` and `Options` landed under the single key
  `'[object Object]'` and overwrote the previous one. The TypeScript port
  turned the table into a `Set`, which fixes that half.
- Neither class exposes a `close()`. Both only have a private `#close()`, so
  `applicant.close()` throws a `TypeError` straight into the empty `catch`
  that wraps it.

The second half is left as it was, since making it work is a decision about
what stopping should do to a MESSAGE or OPTIONS that is still in flight:
`#close()` marks the applicant closed and unregisters it from the UA, but the
transaction carrying the request runs to completion either way, and
`#isIdle()` does not look at applicants. Either give both classes a public
`close()` and let `stop()` call it, or drop the loop.

### `Subscription-State` is compared case sensitively

The grammar matches the state case insensitively but stores the text as the
peer wrote it, since `substate_value` ends in
`data.state = input.substring(pos, offset)`:

```js
Grammar.parse('Active;expires=60', 'Subscription_State');
// { state: 'Active', expires: 60 }
```

`Subscriber.#parseSubscriptionState()` then switches on that text against
lowercase literals, so a NOTIFY carrying `Subscription-State: Active` falls
through to `undefined`, is answered 400, and tears the subscription down with
`WRONG_NOTIFY_RECEIVED`. The value is a token, so RFC 6665 makes it case
insensitive and such a notifier is within its rights.

Fix it in whichever of the two places: lowercase in the grammar action, or
lowercase before the switch. The grammar is generated from
`src/Grammar.pegjs`, and the same pattern is worth checking on the other
rules that capture a matched literal.

### A subscriber can be pushed back to its initial state by the peer

`#parseSubscriptionState()` maps `init` and `notify_wait` to `State.INIT` and
`State.WAITING_NOTIFY`, on top of the `pending`, `active` and `terminated` of
RFC 6665. Those two are internal states of the subscriber, not values a
notifier can legitimately send, but `extension_substate = token` lets any of
them through the grammar.

A NOTIFY with `Subscription-State: init` therefore sets the subscriber back to
`INIT`, after which `subscribe()` takes the initial branch again and sends a
second out of dialog SUBSCRIBE, re-registering the subscriber with the UA.
Only the three states of the RFC should be accepted.

### A notifier is unusable before `start()`, but says nothing

Everything a `Notifier` sends goes through its dialog, which only exists once
`start()` has run. Nothing guards that:

- `terminate()` reaches `#sendNotify()`, which dereferences the dialog and
  throws a bare `TypeError`.
- `notify()` reads an expiry timestamp that is still `null`, so the remaining
  seconds come out `NaN`, `NaN <= 0` is false, and the NOTIFY goes out with
  `Subscription-State: active;expires=NaN` before failing on the dialog the
  same way.

Both are reachable from the documented API: `ua.notify()` hands back a
notifier the application is told to configure before calling `start()`. They
should throw `InvalidStateError` like the other methods do, which is what the
non-null assertions in `Notifier.ts` currently stand in for.

### `Info.send()` refuses a state that `RTCSession.sendInfo()` admits

`RTCSession.sendInfo()` lets the call through in `STATUS_CONFIRMED`,
`STATUS_WAITING_FOR_ACK` or `STATUS_1XX_RECEIVED`, then hands over to
`Info.send()`, which checks the first two only. Sending an INFO on an early
dialog therefore throws `InvalidStateError` out of a call the session had just
accepted.

`DTMF` has the same pair of checks and lists all three states, so the INFO
carrying a tone does go out in the early dialog while the one carrying
application data does not. Whichever way it is settled, the two checks should
agree.

### `'failed'` is unobservable on an early dialog creation error

`RTCSession.init_incoming()` calls `_createDialog()` around line 420, but the
session only reaches the application through the `newRTCSession` emitted around
line 463. On failure `_createDialog()` calls `_failed()`, which emits `'failed'`
on a session nobody holds and the `UA` has not registered, so nothing can be
listening. Only the `_close()` inside `_failed()` has any effect, and the 400
reply is all the peer gets.

Emitting `newRTCSession` before attempting the dialog would fix it, but it would
expose a session that is about to die. Only reachable for a malformed INVITE.

## API decisions

### No `causes` member fits a malformed request

Both dialog creation failures in `RTCSession` report
`_failed('remote', message, JsSIP_C.causes.INTERNAL_ERROR)`. The originator is
right, but `INTERNAL_ERROR` implies the fault is ours when the cause is always
the peer's message: no Contact, no Call-ID, or no From tag.

There is no better fit in `JsSIP_C.causes`, and the cause reaches applications
through the `failed` event, so adding a member (or reusing one) is an API
decision rather than a cleanup.

### Rename `C.STATUS_1XX_RECEIVED` on the next API break

Every member of `RTCSession.C` is the matching `Status` member with a
`STATUS_` prefix, except this one. `STATUS_1XX_RECEIVED` could not simply
drop its prefix, because `1XX_RECEIVED` is not a valid identifier, so the
enum member is `Status.PROVISIONAL_RESPONSE_RECEIVED` and the two names
diverge:

```ts
C.STATUS_1XX_RECEIVED === Status.PROVISIONAL_RESPONSE_RECEIVED; // 2
```

Rename the constant to `STATUS_PROVISIONAL_RESPONSE_RECEIVED` whenever a
breaking change is acceptable, so that the two agree. `C` is reachable as
both `RTCSession.C` and `session.C`, and an application comparing
`session.status` against it would break, hence the wait.

Three other sites spell it the old way and should follow:

- `RTCSession/DTMF.ts`, twice: the `DTMFSession` shim declares it, and
  `send()` compares the session status against it.
- `src/test/RTCSession/test-DTMF.ts`, in its stand-in for the session
  states.

The `DTMFSession` and `InfoSession` shims go away with the event based
rework anyway, so this may resolve itself there.

### `failed` on `Info` and `DTMF` carries neither a cause nor `'system'`

Both pages document the event as `originator: 'remote'/'system'` plus a
`cause` out of `JsSIP_C.causes` and a `response` that is `null` when the
originator is `'system'`. Neither class ever emits that: the only `failed` is
the one a final negative response produces, always `{ originator: 'remote',
response }`.

There is nothing to report a local failure with, either, because a transport
error, a timeout or a dialog error is handed straight back to the session
(`onTransportError()`, `onRequestTimeout()`, `onDialogError()`) and the `Info`
or `DTMF` the application holds never hears about it.

So either the pages are wrong or the classes are. Making them agree means
adding a `'system'` failure to both, which is an API addition.

### Most of `JsSIP.C` is reachable by accident

`JsSIP.C` is the whole `Constants` module, so `JsSIP.C.INVITE`,
`JsSIP.C.REASON_PHRASE` and the rest have always worked. The official
documentation mentions none of them: the only `JsSIP.C` it ever writes is
`JsSIP.C.causes`, which has a page of its own, and `sendDTMF()` documents its
`transportType` as the bare `'INFO'` and `'RFC2833'` strings rather than
through `DTMF_TRANSPORT`.

Everything but `causes`, `Originator`, `Direction` and `DTMF_TRANSPORT` is
therefore marked `@internal`, which keeps it out of the API reference and
leaves it reachable at run time. Narrowing what `JsSIP.C` exposes is the
follow up, and it is an API break.

## Architecture

### Stop passing parent classes down to their children

Almost every class is handed the object that owns it: `UA` goes into
`Transactions`, `RequestSender`, `SIPMessage` and `sanityCheck`, and `Dialog`
is handed both the `UA` and its owner (`RTCSession`, `Subscriber` or
`Notifier`), which `Dialog/RequestSender` then reads back out of it.

That coupling is what forced the structural shims the TypeScript port had to
invent. Most are gone now that every module is TypeScript and can name the
real type, but two are left in `SIPMessage`, where a message holds the
transaction carrying it:

- `SIPMessage.ClientTransactionLike`
- `SIPMessage.ServerTransactionLike`

Naming the real types there would close the circle, since `Transactions`
imports `SIPMessage` for the messages it carries.

Replacing a shim with a real import is only half the point, though: the
child still holds its parent in order to call back into it. The fix is to
invert that, so a child emits an event and lets the parent react.

Use the `EnhancedEventEmitter` of mediasoup-client for it, so the events are
typed and the children stop depending on their parents at all. The two shims
above then go away rather than being replaced by real imports, the
`@internal` members in the entry below lose their reason to be public, and
the `intentionallyNotExported` list in `typedoc.config.mjs` empties out.

### Members that exist only to be reached across modules

The structural shims are gone: every module that is handed the UA now says
`import type { UA } from './UA'`, and `Dialog.DialogOwner` is the
`RTCSession | Subscriber | Notifier` union it always described.

What the coupling still costs is three members that cannot be private
because something outside reaches for them. All are marked `@internal`:

- `ua` on `RTCSession`, `Subscriber` and `Notifier`, which `Dialog` reads
  out of its owner.
- `UA.transactions`, which `Transactions.checkTransaction()` destructures
  and `sanityCheck()` reads.
- `UA.applicants`, which only `src/test/test-Options.ts` reads.

The event based rework above is what removes the need for them.

### Configuration and configuration loading need rework

One concept is spread over three hand maintained types and two modules, and
`UA.#loadConfig()` holds it together by mutating as it goes.

**Three types for one thing.** `UA.UAConfiguration` is what an application
passes, `Configuration.Configuration` is what the checks produce, and
`UA.LoadedConfiguration` is what a running UA hands out. None of them is
derived from another, so they drift: `UAConfiguration` is written by hand
next to the `checks` object that actually decides what is accepted, and
nothing ties the two together.

`UAConfiguration` is the one the API reference documents, since it is what
`new JsSIP.UA()` takes, so the parameter documentation lives there now. A
derived `Configuration` would keep it in one place for good. Deriving it
mechanically was tried and dropped: Typedoc carries the comments through a
mapped type, but it renders the result as the type expression itself rather
than as a list of parameters, which is the whole page.

**`#loadConfig()` mutates rather than derives.** It starts from a copy of
`DEFAULT_CONFIGURATION` and rewrites it in place, which is what forces the
`WorkingConfiguration` to `LoadedConfiguration` cast in `UA.ts`:

- `sockets` is `delete`d once the `Transport` has taken it, so the running
  configuration does not match the type the checks filled in.
- `no_answer_timeout` is multiplied by 1000, so the same parameter means
  seconds before loading and milliseconds after.
- `display_name` accepts a number so that `0` is usable, and is turned into
  `'0'` afterwards, so its type is wider than what is ever stored.
- `instance_id`, `jssip_id`, `hostport_params`, `registrar_server`,
  `contact_uri`, `via_host` and `authorization_user` are all filled in or
  computed, so the parameters are nullable in the type and never null in
  practice.

It should build and return a value of its own instead, which removes both the
cast and the `WorkingConfiguration` type. There is a matching TODO at the top
of `Configuration.ts`.

**Three disagreeing lists of mutable parameters.** Which parameters can be
changed at runtime is stated in three places that do not match:

| | parameters |
| --- | --- |
| `UA.get()` | `authorization_user`, `realm`, `ha1`, `authorization_jwt` |
| `UA.set()` | those four, plus `password`, `display_name`, `extra_headers` |
| `writable_parameters` | those seven, plus `register` |

So `register` is left writable by the sealing but `set('register')` refuses
it, and `password`, `display_name` and `extra_headers` can be written but not
read back. There should be one list, with `get()`, `set()` and the sealing
all derived from it.

**The sealing is a runtime restatement of the type.** The loop at the end of
`#loadConfig()` walks every parameter and calls `Object.defineProperty()` to
make it writable or not. A `Readonly<>` on everything but the mutable list
would say the same thing to the compiler; the runtime seal is only worth
keeping for applications that are not using TypeScript.

### Expose entry points through `exports` and become an ES module

The package is CommonJS and everything is reached through a single index,
`src/JsSIP.js`, whose `module.exports` object names every public symbol. Do it
the way rtp.js does instead: `"type": "module"` plus an `exports` map in
`package.json` pointing at per area entry points, with `typedoc`, `types` and
`default` conditions (the `typedoc` one must come first so that the docs are
built from the sources and not from the built declarations).

This also removes a workaround the current layout needs: `typedoc.config.mjs`
has to set `entryPoints` by hand, because there is no `exports` map to read
them from.

The port to TypeScript is done and no source uses `export =` any more, so what
is left in the way is:

- `src/Grammar.js` is generated as CommonJS and would be parsed as an ES
  module. It is the one source that stays JavaScript, so it has to be
  either regenerated in another form or wrapped.
- `src/Constants.ts` and `src/SIPMessage.ts` call `require()` at runtime.
  `src/JsSIP.ts` used to read the package manifest the same way, and now
  takes the name and version from placeholders the build fills in, the way
  mediasoup-client does.
- Relative imports would all need explicit `.js` extensions.

It is a breaking change for applications on Node.js older than 22.12, which is
the first version that can `require()` an ES module, so it belongs in a major
release together with an `engines` field.

### Three declarations of the same accept and reject options

`Message.AcceptOptions` and `Options.AcceptOptions` are the same declaration
written twice, and so are `Message.RejectOptions` and `Options.RejectOptions`.
`RTCSession.RejectOptions` says the same thing again, with the two extra
headers fields coming from `ExtraHeaders` instead of being written out.

The three are what an application passes to `accept()` and `reject()` on an
incoming request, so they are the same concept in every case. Declaring them
once, where `ExtraHeaders` already lives, would leave one page in the API
reference instead of five and one place to document the defaults.

The shapes are identical, so a type alias per module keeps every current name
working. Worth doing before the modules reach the API reference.

## Style

### Comment lines over the print width

Fifteen comment lines exceed 80 columns, the worst being 109 in
`Subscriber.js` `_scheduleSubscribe()`. They are verbatim from the original
sources. Prettier does not reflow comments and ESLint has no `max-len` rule, so
they pass; wrapping them means rewording someone else's prose. The clusters are:

- `Subscriber.js`, the Chrome timer throttling explanation, 6 lines.
- `RTCSession.js`, the RFC 3261 section 15 CANCEL note, 4 lines.
- `Dialog.ts`, the `RFC3261 12.2.2` and `RFC6665 3.2` remote target notes.

### Two conventions for the event type of a class

The ported modules declare their events in one of two ways:

- `UA.ts`, `RTCSession.ts`, `Notifier.ts`, `Subscriber.ts`, `Message.ts`,
  `Options.ts` and `RTCSession/ReferSubscriber.ts` give the `EventMap`
  tuples of arguments. The ones whose class takes an `eventHandlers` option
  derive an `EventHandlers` from it with a mapped type.
- `RTCSession/Info.ts` and `RTCSession/DTMF.ts` give the `EventMap` function
  types directly, since nothing derives from it.

So only the two smallest are left on the other form.

Both read fine on their own, but the same name means two different shapes
depending on the module, which shows in the API reference. Settle on the
tuple form everywhere once the typed event surface is reworked with
`EnhancedEventEmitter`, since that is what decides the shape in the end.

### `typedoc.config.mjs` has the one remaining single line JSDoc

```js
/** @type {Partial<import('typedoc').TypeDocOptions>} */
```

Everywhere else `/**` sits alone on its line. This one is the canonical way to
type a config export, and the file is outside the ESLint paths
(`eslint.config.mjs`, `npm-scripts.mjs`, `src`), so it was left as is.

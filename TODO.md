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

### `stop()` closes before a deferred BYE can be sent

RFC 3261 Section 15 forbids a callee from sending a BYE on a confirmed
dialog until the ACK to its 2xx has arrived, so `RTCSession.terminate()`
defers it: it reassigns `receiveRequest` to send the BYE when the ACK
arrives, hooks the server transaction to send it on timeout instead, and
keeps the dialog alive through the teardown that follows (`#close()` leaves
it alone while `#byeDeferred` is set).

That much works. An ACK arriving while the UA is running reaches the
reassigned `receiveRequest` through that dialog, and the BYE goes out.

What defeats it is `stop()` in between, which is what an application does
right after hanging up. `#ended()` has already taken the session out of the
UA, so `UA.#isIdle()` sees nothing outstanding and the UA closes at once;
`UA.receiveRequest()` then drops the ACK, since it ignores incoming
requests once the status is `USER_CLOSED`. The timeout route is lost the
same way, with the transport gone before Timer H.

The session has to stay registered with the UA until the BYE is sent.
`UA.#isIdle()` already treats a live session as something to wait for, and
deliberately does not wait on the INVITE server transaction: that one holds
'accepted' for Timer L whether or not the ACK ever arrives, so it says
nothing about whether anything is outstanding.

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
`src/Grammar.peggy`, and the same pattern is worth checking on the other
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

### `'failed'` is unobservable on an early dialog creation error

`RTCSession.init_incoming()` calls `_createDialog()` around line 420, but the
session only reaches the application through the `newRTCSession` emitted around
line 463. On failure `_createDialog()` calls `_failed()`, which emits `'failed'`
on a session nobody holds and the `UA` has not registered, so nothing can be
listening. Only the `_close()` inside `_failed()` has any effect, and the 400
reply is all the peer gets.

Emitting `newRTCSession` before attempting the dialog would fix it, but it would
expose a session that is about to die. Only reachable for a malformed INVITE.

### A dialog is not formed when the peer omits its tag

RFC 3261 Section 12.1.1 says a UAS "MUST be prepared to receive a request
without a tag in the From field, in which case the tag is considered to have a
value of null", for backwards compatibility with RFC 2543. Section 12.1.2 says
the same of a UAC and a response with no To tag. JsSIP forms neither dialog:
`Dialog.Create()` throws `NO_ID` without a remote tag, and
`RTCSession.init_incoming()` turns the request away with a 400 before that.

Supporting it is more than dropping the checks. A dialog id has to be able to
hold a null remote tag and stay distinct from one holding the text `'null'`,
and Section 12.2.1.1 requires the tag parameter to be omitted from the To or
From header field of the requests sent within such a dialog.

Only peers predating RFC 3261 omit the tag, which is why it has gone unnoticed.

## API decisions

### No `causes` member fits a malformed request

Both dialog creation failures in `RTCSession` report
`_failed('remote', message, JsSIP_C.causes.INTERNAL_ERROR)`. The originator is
right, but `INTERNAL_ERROR` implies the fault is ours when the cause is always
the peer's message: no Contact, no Call-ID, or no From tag.

There is no better fit in `JsSIP_C.causes`, and the cause reaches applications
through the `failed` event, so adding a member (or reusing one) is an API
decision rather than a cleanup.

### Make `Cause` the only name on the next API break

`Constants.ts` declares `enum causes` and re-exports it as `Cause`, which is
the name the library uses internally:

```ts
export { causes as Cause };
```

`Cause` is the better of the two. It is singular, where each member is one
cause, and it is named after the `cause` field of the `failed` and `ended`
events it is read from. `causes` also reads as a collection, which is what
kept `ErrorCause` from being right either: `BYE`, `CANCELED`, `NO_ANSWER` and
`EXPIRES` are ordinary outcomes rather than errors.

Drop the `causes` name whenever a breaking change is acceptable. It is
reachable as `JsSIP.C.causes`, and as `RTCSession.causes` and
`session.causes`, whose getter is typed with it on purpose so that the
declarations match the documentation. An application comparing a reported
cause against any of those would break, hence the wait.

### Two namings for the type of a class's events

The event maps the applications see are named `<Thing>EventMap`:

- `UAEventMap`, `RTCSessionEventMap`, `MessageEventMap`, `OptionsEventMap`,
  `SubscriberEventMap`, `NotifierEventMap`, `DTMFEventMap`, `InfoEventMap`
  and `ReferSubscriberEventMap`.

The ones that came with the move to events are named the way
mediasoup-client and rtp.js name theirs, `<Thing>Events`:

- `ClientTransactionEvents`, `ServerTransactionEvents`,
  `RequestSenderEvents` and `DialogRequestSenderEvents`.

`<Thing>Events` is the one to keep, since it is what the two sibling
projects use and `Map` says nothing a reader needs. The first group was left
alone because every one of its names is exported and documented, so renaming
them is a breaking change. Do it whenever one is acceptable.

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

`JsSIP.C` is the whole `Constants` module, so `JsSIP.C.REASON_PHRASE`,
`JsSIP.C.MAX_FORWARDS` and the rest have always worked. The official
documentation mentions none of them: the only `JsSIP.C` it ever writes is
`JsSIP.C.causes`, which has a page of its own, and `sendDTMF()` documents its
`transportType` as the bare `'INFO'` and `'RFC2833'` strings rather than
through `DTMF_TRANSPORT`.

Everything but `causes`, `Originator`, `Direction` and `DTMF_TRANSPORT` is
therefore marked `@internal`, which keeps it out of the API reference and
leaves it reachable at run time. Narrowing what `JsSIP.C` exposes is the
follow up, and it is an API break.

The twelve request methods have already been narrowed that far: they were a
loose `ACK`, `BYE`, `CANCEL` and so on at the top level of the module and are
now the `Method` object, so `JsSIP.C.INVITE` has become
`JsSIP.C.Method.INVITE`. It is an object of literals rather than an `enum`
because the methods are compared against the method of a received message,
which is whatever token arrived on the wire and so is typed `string`.

### `snake_case` on the names an application can reach

The library is written in `camelCase` everywhere it is free to be: every
private field and every local variable that is not tied to a reachable name
has been moved. What is left in `snake_case` is reachable, and changing it is
an API break:

- **Getters and properties** that the official documentation names, such as
  `call_id`, `from_tag`, `to_tag`, `status_code`, `reason_phrase`,
  `local_identity`, `remote_identity`, `start_time`, `end_time` and
  `via_branch`. These follow the SIP header fields they carry, so there is an
  argument for keeping them whatever else changes.
- **Configuration parameters**, every one of them, from `authorization_user`
  to `connection_recovery_min_interval`. They are the keys of the object
  `new JsSIP.UA()` takes, so they are as public as a name gets.
- **Members of the option objects** an application passes, such as the
  `from_tag` and `to_tag` of the dialog lookups in `UA`.
- **`Utils.str_utf8_length`**, the one exported function left. `JsSIP.Utils`
  is exported from the entry point, so it is reachable even though no
  documentation mentions it, which puts it in the same position as the
  `JsSIP.C` members above.

The local variables that are handed straight to one of those names through
object shorthand were left alone too, since renaming them means writing
`status_code: statusCode` at each site, which trades one inconsistency for
another. Worth settling together with the decision above.

### `headerize()` capitalizes URI header names

A URI parsed from `?foo=bar` is re-emitted as `?Foo=bar`: the grammar
lowercases `hname` and `setHeader()` capitalizes it again. The two are the
same URI, since a header name is a header field name and those compare case
insensitively (RFC 3261 sections 7.3.1 and 19.1.4), and case is all we
alter, so this is fidelity rather than correctness. It only bites a peer
that compares a URI we hand back byte-wise instead of by those rules.

Keeping the name verbatim costs `getHeader()` its case insensitive lookup,
which is a break. Worth weighing at the next one.

### A request we send names its method as plain text

Everything on the outgoing side types the method as `string`, even though
we are the ones choosing it: `OutgoingRequest.method` and its constructor,
`RequestSender.#method`, `Dialog.sendRequest()`, `createRequestSender()` and
`#createRequest()`, and the public `RTCSession.sendRequest()` and
`RTCSession.createRequestSender()` that anchor the chain. `Method` should be
the type of all of them.

It is nearly source compatible, since `Method` is a union of string literals
rather than an enum, so `sendRequest('MESSAGE')` still type checks. What it
rules out is a method outside the twelve we name, `PRACK` or `PUBLISH` or
anything custom, and a value typed as `string` rather than as a literal.
That is a break for an application that sends one, so it waits for the next
one.

The incoming side stays `string` whatever happens: a peer may send any
token, so `IncomingMessage.method`, `IncomingMessageBuilder` and `Grammar`
would be lying if they named `Method`.

`Method` is `@internal` today while being reachable as `JsSIP.C.Method`,
which is the entry above about `JsSIP.C`. It has to become documented in the
same move, since it would appear in a public signature.

### `null` is used where `undefined` is meant

An absent value is reported as `null` 103 times in the built declarations: 21
getters, 25 required properties and 40 optional ones. The convention to settle
on is `undefined`, as in rtp.js, which declares no `| null` at all, and in
mediasoup-client, which only does so where the WebRTC API forces it
(`MediaStreamTrack | null`).

Everything reachable only from inside has been moved already: the private
fields of `Registrator`, `RTCSession`, `WebSocketInterface`, `Message`,
`Options` and `Subscriber`, none of which reaches a declaration file. What is
left is reachable, and falls into four groups:

- **Getters**, 21 of them. All twelve of `RTCSession.id`, `dialog`, `contact`,
  `from_tag`, `to_tag`, `connection`, `request`, `direction`,
  `local_identity`, `remote_identity`, `start_time` and `end_time`, plus
  `direction`, `local_identity` and `remote_identity` on `Message` and
  `Options`, `id` on `Notifier` and `Subscriber`, and `URI.port`, which is
  `number | null | undefined`.
- **Event payloads**, such as `RegisteredEvent.response` and the `response`,
  `dialog`, `from_tag` and `to_tag` of `ReferSubscriber`.
- **Options an application passes**, such as `extraHeaders?: string[] | null`
  and `eventHandlers?: ... | null`. This is the cheap group: they accept
  `undefined` already, so narrowing the declaration only breaks a TypeScript
  caller that passes `null` on purpose.
- **`UA.get()` and `DigestAuthentication.get()`**, which both answer
  `string | null | undefined`, so three ways of saying two things. This one
  belongs with the configuration rework below, which already has to decide
  what `get()` answers for a parameter that is not set.

## Architecture

### Stop passing parent classes down to their children

No child calls into its owner any more. `Transactions`, `RequestSender`,
`Dialog/RequestSender`, `Dialog`, `DTMF`, `Info`, `Registrator`,
`Transport`, `RTCSession`, `Message`, `Options` and `Subscriber` all report
what happens through private `@` events, and whoever built them subscribes.
`Dialog` no longer knows its owner at all, and `ua` is private on
`RTCSession`, `Subscriber` and `Notifier`.

What is left is the other half: the UA is still handed down, though no
longer as itself. Every class of ours declares `UACore`, the interface `UA`
implements, so the API an application calls is out of their reach. What that
interface still bundles is what remains to be taken apart:

**Read-only context**, which is most of it: `configuration`, `contact`,
`transport`, `viaHost` and `callIdPrefix`, named by `UAContext`, which
`UACore` extends. `SIPMessage`, `Transactions`, `Parser` and
`IncomingMessageBuilder` declare that one, so writing a message no longer
reaches the UA at all. The rest hold a `UACore` for the sake of a registry
or of `status`, and read the context through it.

**`status`**, read by `RequestSender` to let a BYE or an ACK out of a UA
that is closing, and by `Subscriber` for the same reason.

**Factories**: `createClientTransaction()` and `createDialog()`. Nothing
registers itself any more. The four whose subject the UA builds itself are
inverted into events: `Message`, `Options`, `Subscriber` and `RTCSession`
emit `'@new'`, and a session that spawns another reports it through
`'@newsession'`. The two whose subject is built deep in the tree are
factories instead, which is how baresip does it (`ua_call_alloc()`,
`sip_ctrans_request()`): the UA builds the transaction or the dialog, holds
it, and hands it back, so `#transactions` and `#dialogs` are never reached
for from outside.

**Credentials**: `Credentials`, a value the UA owns and shares, which
`RequestSender` reads to answer a challenge and updates with what it taught.
Nothing writes into the UA any more; what is left is that it is reached
through `UACore` rather than handed over.

Events cannot fix any of those, since a child emitting cannot be told what
`viaHost` is. Each one has to leave `UACore` on its own terms: the context
by being handed the few values it reads, and the registries by being
reported rather than called.

The structural shims in `RTCSession/` are gone: `DTMF`, `Info`,
`ReferSubscriber` and `ReferNotifier` ask for the sender of a request through
`'@getrequestsender'` and are handed the few values they read, so none of
them holds a session at all. The ones in `SIPMessage`:

- `SIPMessage.ClientTransactionLike`
- `SIPMessage.ServerTransactionLike`

exist because `Transactions` imports `SIPMessage`, so naming the real types
would close a runtime require cycle, not because of any parent coupling.
`ReferSubscriber.ReplacedSession` is the one left, and it describes the
session a transfer replaces rather than the owner of anything.

### Members that exist only to be reached across modules

Two members of `UA` cannot be private because something outside reaches for
them. Both are marked `@internal`:

- `UA.transactions`, which `sanityCheck()` reads at four places to match an
  incoming message against the server transactions, and which
  `Transactions.checkTransaction()` destructures.
- `UA.applicants`, which only `src/test/test-Options.ts` reads, to watch the
  UA let go of a `Message` or an `Options`.

The first wants the transaction tables to be an object of their own, which
the UA owns and hands to `sanityCheck()`. The second is only a test reaching
in, and the comment there says so.

### Callback bags instead of events

The internal ones are gone: `Transactions`, `RequestSender`,
`Dialog/RequestSender`, `DTMF` and `Info` emit instead of calling back, and
`Dialog.sendRequest()` no longer takes handlers at all.

What is left is the bags an application fills in, which are API:

- `UA.CallOptions.eventHandlers`, for the `RTCSession` of an outgoing call.
- `SendMessageOptions.eventHandlers` and the `Options` one.
- `RTCSession.ReferOptions.eventHandlers`, handed to
  `ReferSubscriber.sendRefer()`.

Each is the same handful of listeners the class already emits, so replacing
them means letting the application register on the object itself. The catch
is timing rather than naming. Every one of them is built **and sent** before
the application has the object, and each has one emit that lands in that
window:

- `ua.sendMessage()` and `ua.sendOptions()` send within the call, and a
  transport error is reported synchronously from inside `send()`, so
  `'failed'` can fire before the result is returned.
- `refer()` calls `sendRefer()` before returning the subscriber.
- `connect()` emits `'peerconnection'` while creating the
  `RTCPeerConnection`, before the media step, which is where everything
  else becomes asynchronous. That one emit is the whole reason
  `CallOptions.eventHandlers` is needed at all.

The way out is the one `createRequestSender()` and `createDialog()` take
internally, pushed up to the public surface: a `createX()` that hands the
object over unsent, with the existing call kept as the one-liner that does
both.

```ts
createMessage(): Message {
	const message = new Message(this);

	this.#handleMessage(message);

	return message;
}

sendMessage(target, body, options?): Message {
	const message = this.createMessage();

	message.send(target, body, options);

	return message;
}
```

so that an application writes:

```ts
const message = ua.createMessage();

message.on('succeeded', ({ response }) => …);

message.send('sip:bob@example.com', 'Hello there');
```

Four pairs: `createMessage()`, `createOptions()`, `createCall()` (whose
second half, `RTCSession.connect()`, is already public) and
`session.createRefer()` (likewise `ReferSubscriber.sendRefer()`). Nothing
breaks: the bags keep working and become `@deprecated`, to be dropped at the
next API break. The cost is that `Message.send()` and `Options.send()`, which
say today that the application must not call them, become API with their
options.

`RTCSession.ReofferOptions.eventHandlers` is not one of these. Both sides of
it are `RTCSession` itself, so there is no child to emit: it is a
continuation between private methods, and it stays.

### Configuration

`Configuration.load()` now derives the configuration of a UA rather than
mutating the object it starts from, the parameters the UA works out for
itself are no longer part of it, and each mutable parameter has an accessor
of its own. What is left:

**Two hand maintained types for one thing.** `UA.UAConfiguration` is what an
application passes and `Configuration.Configuration` is what the checks
produce. Neither is derived from the other, so they drift: `UAConfiguration`
is written by hand next to the `checks` object that actually decides what is
accepted, and nothing ties the two together.

`UAConfiguration` is the one the API reference documents, since it is what
`new JsSIP.UA()` takes, so the parameter documentation lives there now. A
derived `Configuration` would keep it in one place for good. Deriving it
mechanically was tried and dropped: Typedoc carries the comments through a
mapped type, but it renders the result as the type expression itself rather
than as a list of parameters, which is the whole page.

**`UA.get()` and `UA.set()` are deprecated** in favour of the accessors, and
should go at the next API break.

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

The port to TypeScript is done, no source uses `export =` any more, and no
source calls `require()` at runtime either: `src/JsSIP.ts` and
`src/Constants.ts` used to read the package manifest that way and now take the
name and version from placeholders the build fills in, the way
mediasoup-client does, and `src/SIPMessage.ts` reaches `sdp-transform` through
the same `import` that `src/RTCSession.ts` always used. So what is left in the
way is:

- `src/Grammar.js` is generated as CommonJS and would be parsed as an ES
  module. It is the one source that stays JavaScript, so it has to be
  either regenerated in another form or wrapped.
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

### Two tenses in the names of the private events

The events a class reports to its owner are named either way:

- Past tense: `@closed`, `@failed`, `@statechanged`, `@authenticated`,
  `@registered`, `@unregistered`, `@registrationrefreshed`,
  `@registrationfailed`.
- Bare: `@connect`, `@connecting`, `@disconnect`, `@data`, `@request`,
  `@newdtmf`, `@newinfo`.
- Noun phrase: `@requesttimeout`, `@transporterror`, `@receiveresponse`,
  `@successresponse`, `@errorresponse`, `@dialogerror`.

Past tense is the one to settle on, even though mediasoup-client names its
own the bare way (`close`, `connect`, `transportclose`, and `trackended`
only because the DOM calls it that). The events an application sees here are
`connected`, `disconnected`, `registered`, `ended` and `failed`, so a
private `@registered` forwarded as a public `registered` reads as the same
thing, where `@register` would not.

They are all private, so renaming them breaks nothing.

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

### The configuration files carry the remaining single line JSDoc

```js
/** @type {Partial<import('typedoc').TypeDocOptions>} */
```

Everywhere else `/**` sits alone on its line. `jest.config.mjs`,
`knip.config.mjs` and `typedoc.config.mjs` each open with one, since it is the
canonical way to type a config export. No ESLint rule objects to it, as
`knip.config.mjs` shows: it is one of the ESLint paths and passes, so they were
left as is.

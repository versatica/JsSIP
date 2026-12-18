# Call example

Two UAs, alice and bob, in the same page, wired to each other by a
[`SocketHandler`](../../src/SocketHandler.ts) that hands every message straight to the other
one, so there is no SIP server in between. Useful for trying out a call and
what happens to its media on hold, unhold, mute and unmute.

```bash
cd examples && npm run call
```

It type checks the example, bundles it out of `src/` so that an edit to the
library is one reload away, and serves this directory.

For media that is the same every run, open it in a browser started with
`--use-fake-device-for-media-stream`.

## Checking it without clicking

```bash
cd examples && npm run call:check
```

This walks the same page through hold, resume, hold at both ends, muting
while held, a re-offer over UPDATE and an audio call, and checks what each
side ends up doing: the direction of every transceiver, whether media is
actually flowing each way, and the events and SDP directions each side
reported. It fails with a non-zero status if any of it disagrees.

It starts the server above, drives a headless Chrome over the DevTools
Protocol and stops both when it is done. `CHROME_PATH` says where the browser
is, for a machine that keeps it somewhere unusual.

To watch it happen instead of running it headless:

```bash
cd examples && npm run call:check -- --watch
```

The bare `--` is what makes npm pass the flag on rather than read it as one
of its own.

It needs a browser on the machine, so it is a developer tool rather than part
of `npm test`. What it covers is what the unit tests cannot: a mock peer
connection can say what direction was negotiated, but only a real one can say
whether the media stopped.

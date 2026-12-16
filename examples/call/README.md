# Call example

Two UAs, alice and bob, in the same page, wired to each other by a
[`Socket`](../../src/Socket.ts) that hands every message straight to the other
one, so there is no SIP server in between. Useful for trying out a call and
what happens to its media on hold, unhold, mute and unmute.

```bash
cd examples && npm run call
```

It type checks the example, bundles it out of `src/` so that an edit to the
library is one reload away, and serves this directory.

For media that is the same every run, open it in a browser started with
`--use-fake-device-for-media-stream`.

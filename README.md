# JsSIP

[![][npm-shield-jssip]][npm-jssip]
[![][github-actions-shield-jssip]][github-actions-jssip]
[![][github-actions-shield-docs]][github-actions-docs]

<p align="center">
	<a href="https://jssip.net">
		<img src="https://raw.githubusercontent.com/versatica/JsSIP/master/art/jssip-banner.png" />
	</a>
</p>

## Overview

- Runs in the browser and Node.js
- [SIP over WebSocket][rfc7118] (use real SIP in your web apps)
- Audio/video calls ([WebRTC](https://webrtc.org)) and instant messaging
- Lightweight!
- Easy to use and powerful user API
- Works with any SIP server supporting SIP over WebSockets.
- Written by the authors of [RFC 7118 "The WebSocket Protocol as a Transport for SIP"][rfc7118] and [mediasoup](https://mediasoup.org)

## Website

- [jssip.net][jssip-website]

## Install

```bash
$ npm install jssip
```

## Usage

- [API documentation](https://versatica.github.io/JsSIP/)

- A user agent is where everything starts. It talks SIP over the sockets it
  is given:

  ```ts
  import { UA, WebSocketHandler } from 'jssip';

  const ua = new UA({
    sockets: [new WebSocketHandler('wss://sip.example.com')],
    uri: 'sip:alice@example.com',
    password: 'superpassword',
  });

  ua.start();
  ```

- The media of a call is a handler the application builds and gives to the
  session. `WebRTCMediaHandler` is the one that ships, and an application that
  carries its media another way writes its own.

  ```ts
  import { WebRTCMediaHandler } from 'jssip/RTCSession/WebRTCMediaHandler';

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: true,
    video: true,
  });

  const mediaHandler = new WebRTCMediaHandler({ tracks: stream.getTracks() });
  ```

- A call is placed with `call()`, which returns the session it runs in.

  ```ts
  const session = ua.call({
    target: 'sip:bob@example.com',
    mediaHandler,
    eventHandlers: {
      progress: () => console.log('ringing'),
      confirmed: () => console.log('answered'),
      ended: ({ cause }) => console.log('ended:', cause),
      failed: ({ cause }) => console.log('failed:', cause),
    },
  });
  ```

- A call that comes in is reported by the UA, and answered on the session it
  carries:

  ```ts
  ua.on('newRTCSession', ({ originator, session }) => {
    if (originator === 'remote') {
      session.answer({ mediaHandler });
    }
  });
  ```

- Instant messages are sent out of dialog, and reported the same way:

  ```ts
  ua.sendMessage({ target: 'sip:bob@example.com', body: 'hello' });

  ua.on('newMessage', ({ originator, request }) => {
    if (originator === 'remote') {
      console.log('message:', request.body);
    }
  });
  ```

- [`examples/call`](https://github.com/versatica/JsSIP/tree/master/examples/call)
  runs two user agents in one page, wired to each other with no server in
  between.

## Note about TypeScript

Besides the main entry point, JsSIP exposes each of its public modules
through the `exports` field of its `package.json`, so that the types they
declare can be imported:

```ts
import { UA } from 'jssip';
import type { EndEvent } from 'jssip/RTCSession';
```

TypeScript projects importing them must have `moduleResolution` set to
"node16", "nodenext" or "bundler". `import ... from 'jssip'` works whatever
it is set to.

The `jssip/lib/RTCSession` form still works and is deprecated.

## Support

- For questions or usage problems please use [GitHub discussions](https://github.com/versatica/JsSIP/discussions).
- For bug reports or feature requests open a [GitHub issue](https://github.com/versatica/JsSIP/issues).

## Authors

- José Luis Millán [[github](https://github.com/jmillan)]
- Iñaki Baz Castillo [[website](https://inakibaz.me)|[github](https://github.com/ibc)]

[Saúl Ibarra Corretgé](https://github.com/saghul) took part in the design of
JsSIP in its early days.

## License

[MIT](./LICENSE.md)

[jssip-website]: https://jssip.net
[npm-shield-jssip]: https://img.shields.io/npm/v/jssip.svg
[npm-jssip]: https://npmjs.org/package/jssip
[github-actions-shield-jssip]: https://github.com/versatica/jssip/actions/workflows/jssip.yaml/badge.svg
[github-actions-jssip]: https://github.com/versatica/jssip/actions/workflows/jssip.yaml
[github-actions-shield-docs]: https://github.com/versatica/jssip/actions/workflows/docs.yaml/badge.svg
[github-actions-docs]: https://github.com/versatica/jssip/actions/workflows/docs.yaml
[rfc7118]: https://datatracker.ietf.org/doc/html/rfc7118

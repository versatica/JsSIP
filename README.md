# JsSIP

[![][npm-shield-jssip]][npm-jssip]
[![][github-actions-shield-jssip]][github-actions-jssip]
[![][github-actions-shield-docs]][github-actions-docs]

<p align="center"><a href="https://jssip.net"><img src="https://jssip.net/images/jssip-banner-new.png"/></a></p>

## Overview

- Runs in the browser and Node.js
- [SIP over WebSocket][rfc7118] (use real SIP in your web apps)
- Audio/video calls ([WebRTC](https://jssip.net/documentation/misc/webrtc)) and instant messaging
- Lightweight!
- Easy to use and powerful user API
- Works with any SIP server supporting SIP over WebSockets.
- Written by the authors of [RFC 7118 "The WebSocket Protocol as a Transport for SIP"][rfc7118] and [mediasoup](https://mediasoup.org)

## Website

- [jssip.net](https://jssip.net/)

## Install

```bash
$ npm install jssip
```

## Usage

- [API documentation](https://versatica.github.io/JsSIP/)

- A user agent is where everything starts. It talks SIP over the sockets it
  is given:

  ```ts
  import { UA, WebSocketInterface } from 'jssip';

  const ua = new UA({
    sockets: [new WebSocketInterface('wss://sip.example.com')],
    uri: 'sip:alice@example.com',
    password: 'superpassword',
  });

  ua.start();
  ```

- A call is placed with `call()`, which returns the session it runs in.

  ```ts
  const session = ua.call('sip:bob@example.com', {
    mediaConstraints: { audio: true, video: true },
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
      session.answer({ mediaConstraints: { audio: true, video: true } });
    }
  });
  ```

- Instant messages are sent out of dialog, and reported the same way:

  ```ts
  ua.sendMessage('sip:bob@example.com', 'hello');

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

JsSIP is released under the [MIT license](https://jssip.net/license).

[npm-shield-jssip]: https://img.shields.io/npm/v/jssip.svg
[npm-jssip]: https://npmjs.org/package/jssip
[github-actions-shield-jssip]: https://github.com/versatica/jssip/actions/workflows/jssip.yaml/badge.svg
[github-actions-jssip]: https://github.com/versatica/jssip/actions/workflows/jssip.yaml
[github-actions-shield-docs]: https://github.com/versatica/jssip/actions/workflows/docs.yaml/badge.svg
[github-actions-docs]: https://github.com/versatica/jssip/actions/workflows/docs.yaml
[rfc7118]: https://datatracker.ietf.org/doc/html/rfc7118

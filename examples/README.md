# JsSIP examples

- `call/` — two UAs in a single page, wired to each other with no server in
  between. Run it with `npm run call`.
- `docker/` — a Kamailio SIP server, for trying the same thing through a real
  proxy. NOTE: Not in use yet.

## Kamailio

```bash
cd examples/docker
docker compose up --build
```

It listens for plain WebSocket connections on `ws://localhost:9090` and for
standard SIP on `localhost:5060`, UDP and TCP, and keeps its registrations in
memory.

`dbtext/subscriber` carries three accounts, each one with its own name as the
password, in the `localhost` domain:

```
sip:alice@localhost   sip:bob@localhost   sip:carol@localhost
```

An application reaches it by swapping the socket for a WebSocket one:

```js
const socket = new JsSIP.WebSocketInterface('ws://localhost:9090');
const ua = new JsSIP.UA({
  sockets: socket,
  uri: 'sip:alice@localhost',
  password: 'alice',
});
```

### Settings

| Variable           | Default     | What it is                   |
| ------------------ | ----------- | ---------------------------- |
| `KAMAILIO_DOMAIN`  | `localhost` | SIP domain and alias         |
| `KAMAILIO_WS_PORT` | `9090`      | WebSocket port it listens on |

Override them in a `.env` file next to `docker-compose.yml`, which
`.env.example` is a template of.

### WSS

The image carries `kamailio-tls-modules`, so TLS takes a certificate in
`docker/certs/`, a `listen=tls:0.0.0.0:8443` line along with a `[server]` TLS
block in `kamailio.cfg`, and port `8443` exposed in `docker-compose.yml`.

### When it does not work

| What happens                  | What to look at                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| The transport never connects  | Whether it is running, with `docker compose ps`                                        |
| Registration fails            | The WebSocket errors in the browser console, and that the URI is `ws://localhost:9090` |
| A call is answered with a 404 | Whether the callee is registered at all                                                |
| The port is taken             | `KAMAILIO_WS_PORT` in `.env`, and the URI the application uses                         |

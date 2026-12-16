FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    kamailio \
    kamailio-extra-modules \
    kamailio-outbound-modules \
    kamailio-tls-modules \
    kamailio-websocket-modules \
    kamailio-sqlite-modules \
    netbase \
    # DEV tooling.
    vim \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /etc/kamailio
COPY kamailio.cfg ./
COPY dbtext ./dbtext

EXPOSE 5060/udp
EXPOSE 9090/tcp

CMD ["kamailio", "-f", "/etc/kamailio/kamailio.cfg", "-DD", "-E"]

#!KAMAILIO
#
# Kamailio configuration for local JsSIP e2e testing.
#
# Features:
#   - Listens on UDP/TCP :5060 (standard SIP) and plain WS :9090
#   - In-memory registrar (usrloc, no database)
#   - No authentication (open mode — test use only)
#   - Basic SIP proxy / registrar
#   - NAT handling via rtpproxy-less fix_nated_* helpers
#
# Connect JsSIP with:   ws://localhost:9090
# SIP domain:           localhost   (or whatever $KAMAILIO_DOMAIN resolves to)
#

####### Global parameters #######

debug=3
log_stderror=yes
log_facility=LOG_LOCAL0

fork=yes
children=2

# ---- Listen sockets ----
# Standard SIP
listen=udp:0.0.0.0:5060
listen=tcp:0.0.0.0:5060

# WebSocket  (JsSIP connects here)
listen=tcp:0.0.0.0:9090

# SIP domain — override with env var KAMAILIO_DOMAIN
alias=localhost

# Increase SIP message size for WebSocket-encapsulated SDP
tcp_max_connections=2048
tcp_connection_lifetime=3605

# Allow CRLF keepalives (WebSocket clients send \r\n pings)
tcp_crlf_ping=yes
# Maximum SIP message size on TCP/WS
# (default 65535 is fine; set explicitly for clarity)
# tcp_rd_buf_size=65535

####### Modules section #######

mpath="/usr/lib/x86_64-linux-gnu/kamailio/modules/"

loadmodule "tm.so"
loadmodule "tmx.so"
loadmodule "sl.so"
loadmodule "rr.so"
loadmodule "pv.so"
loadmodule "maxfwd.so"
loadmodule "usrloc.so"
loadmodule "registrar.so"
loadmodule "textops.so"
loadmodule "siputils.so"
loadmodule "xlog.so"
loadmodule "sanitycheck.so"
loadmodule "ctl.so"
loadmodule "cfg_rpc.so"
loadmodule "mi_rpc.so"

# WebSocket
loadmodule "xhttp.so"
loadmodule "websocket.so"

# NAT helpers
loadmodule "nathelper.so"
loadmodule "path.so"

####### Module parameters #######

# ----- tm -----
modparam("tm", "failure_reply_mode", 3)
modparam("tm", "fr_timer", 30000)
modparam("tm", "fr_inv_timer", 120000)

# ----- rr -----
# Add a second Via so we stay in the path for all in-dialog requests
modparam("rr", "enable_full_lr", 1)
modparam("rr", "append_fromtag", 1)

# ----- usrloc -----
# Pure in-memory — no database required
modparam("usrloc", "db_mode", 0)
modparam("usrloc", "use_domain", 0)

# ----- registrar -----
modparam("registrar", "method_filtering", 1)
modparam("registrar", "max_expires", 3600)
modparam("registrar", "gruu_enabled", 0)

# ----- nathelper -----
modparam("nathelper", "natping_interval", 30)
modparam("nathelper", "ping_nated_only", 1)
modparam("nathelper", "sipping_bflag", 7)
modparam("nathelper", "set_rport", 0)

# ----- websocket -----
modparam("websocket", "keepalive_mechanism", 1)
modparam("websocket", "keepalive_timeout", 30)
modparam("websocket", "ping_application_data", "Ping")
# Allow connections from any origin (test only)
modparam("websocket", "cors_mode", 2)

####### Flags #######

# Flag 1 – request comes from / goes to a NAT'd client
#flags
#  FLAG_NAT     = 1
#  FLAG_NATSIP  = 2

####### Routing logic #######

request_route {

    # --- Sanity checks ---
    if (!mf_process_maxfwd_header(10)) {
        sl_send_reply("483", "Too Many Hops");
        exit;
    }

    if (!sanity_check("1511", "7")) {
        xlog("L_WARN", "Sanity check failed from $si:$sp\n");
        exit;
    }

    # --- WebSocket upgrade (HTTP → WS) handled in event_route ---
    # Plain TCP/UDP traffic carries on normally here.

    # --- Handle CANCEL ---
    if (is_method("CANCEL")) {
        if (t_check_trans()) {
            route(RELAY);
        }
        exit;
    }

    # --- Pre-process retransmissions ---
    if (!is_method("ACK")) {
        if (t_precheck_trans()) {
            t_check_trans();
            exit;
        }
        t_check_trans();
    }

    # --- Record route for non-REGISTER dialogs ---
    if (!is_method("REGISTER|MESSAGE")) {
        if (loose_route()) {
            route(DLGURI);
            if (is_method("BYE")) {
                # Nothing extra needed
            } else if (is_method("NOTIFY")) {
                record_route();
            }
            route(RELAY);
            exit;
        }
    }

    # --- Dispatch to specific handlers ---
    if (is_method("REGISTER")) {
        route(REGISTRAR);
        exit;
    }

    if ($rU == $null) {
        sl_send_reply("484", "Address Incomplete");
        exit;
    }

    route(LOCATION);
}

# ----------------------------------------------------------------
# REGISTRAR — handle SIP REGISTER requests
# ----------------------------------------------------------------
route[REGISTRAR] {
    if (!is_method("REGISTER")) {
        sl_send_reply("405", "Method Not Allowed");
        exit;
    }

    # For WebSocket clients we need to record the Path header so that
    # subsequent in-dialog requests can be routed back through the WS conn.
    if (nat_uac_test(64)) {
        # Request came in over WebSocket transport
        if (!add_path()) {
            sl_send_reply("500", "Internal Server Error (path)");
            exit;
        }
    }

    # Save the contact — no auth in test mode
    if (!save("location")) {
        sl_reply_error();
    }

    exit;
}

# ----------------------------------------------------------------
# LOCATION — look up the callee and forward
# ----------------------------------------------------------------
route[LOCATION] {
    if (!lookup("location")) {
        $var(rc) = $rc;
        t_newtran();
        if ($var(rc) == -1 || $var(rc) == -3) {
            send_reply("404", "Not Found");
            exit;
        } else if ($var(rc) == -2) {
            send_reply("405", "Method Not Allowed");
            exit;
        }
    }

    # For any in-dialog request we may need Path/Route fixup
    if ($du != $null) {
        route(RELAY);
        exit;
    }

    route(RELAY);
    exit;
}

# ----------------------------------------------------------------
# DLGURI — fix dialog URIs for loose-routed requests
# ----------------------------------------------------------------
route[DLGURI] {
    if (!isdsturiset()) {
        handle_ruri_alias();
    }
}

# ----------------------------------------------------------------
# RELAY — transaction-stateful forwarding
# ----------------------------------------------------------------
route[RELAY] {
    if (is_method("INVITE|BYE|SUBSCRIBE|UPDATE")) {
        if (!t_is_set("branch_route")) {
            t_on_branch("BRANCH_ONE");
        }
    }

    if (is_method("INVITE")) {
        if (!t_is_set("onreply_route")) {
            t_on_reply("REPLY_ONE");
        }
    }

    if (is_method("INVITE")) {
        if (!t_is_set("failure_route")) {
            t_on_failure("FAIL_ONE");
        }
    }

    if (!t_relay()) {
        sl_reply_error();
    }

    exit;
}

# ----------------------------------------------------------------
# Branch route
# ----------------------------------------------------------------
branch_route[BRANCH_ONE] {
    xlog("L_DBG", "New branch to $ru\n");
}

# ----------------------------------------------------------------
# Reply route
# ----------------------------------------------------------------
onreply_route[REPLY_ONE] {
    xlog("L_DBG", "Incoming reply $rs $rr\n");
}

# ----------------------------------------------------------------
# Failure route
# ----------------------------------------------------------------
failure_route[FAIL_ONE] {
    if (t_is_canceled()) {
        exit;
    }
}

# ----------------------------------------------------------------
# WebSocket upgrade — HTTP GET → WS handshake
# ----------------------------------------------------------------
event_route[xhttp:request] {
    set_reply_close();
    set_reply_no_connect();

    if ($hdr(Upgrade) =~ "websocket"
            && $hdr(Connection) =~ "Upgrade"
            && $rm == "GET") {

        # Optional: log the connecting origin
        xlog("L_INFO", "WebSocket handshake from $si:$sp (Origin: $hdr(Origin))\n");

        if (ws_handle_handshake()) {
            exit;
        }
    }

    xhttp_reply("404", "Not Found", "text/plain", "");
}

# ----------------------------------------------------------------
# WebSocket frame events
# ----------------------------------------------------------------
event_route[websocket:closed] {
    xlog("L_INFO", "WebSocket connection closed from $si:$sp\n");
}

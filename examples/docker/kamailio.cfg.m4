################# jssip.net ################
# Modern Kamailio 5.7 configuration with WS/WSS support
#################

####### Global Parameters #########

debug=2
memdbg=4
memlog=4

log_stderror=yes
log_facility=LOG_LOCAL7
log_name="kamailio"

fork=yes
children=8

auto_aliases=no

alias=DOMAIN1
alias=DOMAIN2

# Needed for WebSocket support
tcp_accept_no_cl=yes

# Listening interfaces using macros
listen=udp:MY_IP:MY_PORT
listen=tcp:MY_IP:MY_PORT
listen=tcp:MY_IP:WS_PORT
#listen=wss:MY_IP:WSS_PORT

enable_tls=no

server_header="Server: Versatica Registrar (Kamailio 5.7)"

####### Modules Section ########

loadpath="/usr/lib/aarch64-linux-gnu/kamailio/modules/"

# Core SIP modules
loadmodule "tm.so"
loadmodule "sl.so"
loadmodule "outbound.so"
loadmodule "kex.so"
loadmodule "tmx.so"
loadmodule "pv.so"
loadmodule "siputils.so"
loadmodule "rr.so"
loadmodule "maxfwd.so"
loadmodule "usrloc.so"
loadmodule "registrar.so"
loadmodule "auth.so"
loadmodule "auth_db.so"
loadmodule "textops.so"
loadmodule "xlog.so"
loadmodule "ctl.so"
loadmodule "stun.so"

# DB text
loadmodule "db_text.so"

# WebSocket & TLS support
loadmodule "websocket.so"
loadmodule "nathelper"
loadmodule "xhttp.so"
loadmodule "tls.so"

######################## Module Parameters ########################

# ----- tm -----
modparam("tm", "fr_timer", 12000)
modparam("tm", "fr_inv_timer", 400000)
modparam("tm", "disable_6xx_block", 1)
modparam("tm", "local_cancel_reason", 1)

# ----- rr -----
modparam("rr", "append_fromtag", 0)
modparam("rr", "enable_full_lr", 1)

# ----- usrloc -----
modparam("usrloc", "db_mode", 0)
modparam("usrloc", "use_domain", 1)
modparam("usrloc", "matching_mode", 2)

# ----- registrar -----
modparam("registrar", "use_path", 1)
modparam("registrar", "path_mode", 1)
modparam("registrar", "path_use_received", 1)
modparam("registrar", "max_expires", 3600)
modparam("registrar", "gruu_enabled", ENABLE_GRUU)

# ----- db_text -----
#modparam("db_text", "db_url", "DB_URL")

# ----- auth -----
modparam("auth", "nonce_count", 1)
modparam("auth", "qop", "auth")

# ----- auth_db -----
modparam("auth_db", "calculate_ha1", 1)
modparam("auth_db", "db_url", "DB_URL")
modparam("auth_db", "password_column", "password")
modparam("auth_db", "user_column", "username")
modparam("auth_db", "domain_column", "domain")

# ----- websocket -----
modparam("websocket", "keepalive_mechanism", 2)
modparam("websocket", "keepalive_timeout", 180)

# ----- nathelper -----
modparam("nathelper|registrar", "received_avp", "$avp(RECEIVED)")

# ----- ctl -----
modparam("ctl", "binrpc", "unix:/run/kamailio/kamailio_ctl") # default

########################## Routing Logic ##############################

request_route {

    xlog("L_INFO", "request $rm arrives from $si : $sp\n");

    ### Routine Checks ###
    if (!mf_process_maxfwd_header(MAX_FORWARDS)) {
        sl_send_reply("483","Too Many Hops");
        exit;
    }

    if (msg:len >= MAX_MESSAGE_LEN) {
        sl_send_reply("513", "Message too big");
        exit;
    }

    if (nat_uac_test(64)) {
		# Do NAT traversal stuff for requests from a WebSocket
		# connection - even if it is not behind a NAT!
		# This won't be needed in the future if Kamailio and the
		# WebSocket client support Outbound and Path.
		force_rport();
		if (is_method("REGISTER")) {
			fix_nated_register();
		} else {
			if (!add_contact_alias()) {
				xlog("L_ERR", "Error aliasing contact <$ct>\n");
				sl_send_reply("400", "Bad Request");
				exit;
			}
		}
	}

    # Sequential Request (in-dialog)
    route(IN_DIALOG);

    # Cancel processing
    if (is_method("CANCEL")) {
        if (t_check_trans()) {
            t_relay();
        }
        exit;
    }

    t_check_trans();

	# record routing for dialog forming requests (in case they are routed)
	# - remove preloaded route headers
	remove_hf("Route");
	if (is_method("INVITE")) {
		record_route();

        if (!auth_check("$fd", "subscriber", "1")) {
            auth_challenge("$fd", "0");
            exit;
        }
	}

    # Handle Registrations
    route(ROUTE_REGISTRAR);

    # TODO: handle SUBSCRIBE.
    if (is_method("SUBSCRIBE")) {
        exit;
    }

    if (!is_method("INVITE|MESSAGE|OPTIONS")) {
        sl_send_reply("405", "Method Not Allowed");
        exit;
    }

    setflag(FLAG_INITIAL_INVITE);

    $var(access_log) = "s:" + $si + " | n:" + $(var(rU)) + "/" + $(var(fU));

    xlog("L_INFO", "routing $rm to LOCATION\n");

    route(LOCATION);

    exit;
}

######################## Default Message Handler ####################

route[ROUTE_DEFAULT] {

    xlog("L_INFO", "INTO ROUTE DEFAULT");
    t_on_reply("ONREPLY_DEFAULT");

    if (!t_relay()) {
        sl_reply_error();
    }
}

onreply_route[ONREPLY_DEFAULT] {

    setflag(FLAG_REPLY_RECEIVED);

    if (isflagset(FLAG_INITIAL_INVITE) && status =~ "1[0-9][0-9]") {
        setflag(FLAG_1XX_RECEIVED);
    }

    if (isflagset(FLAG_INITIAL_INVITE) && status =~ "2[0-9][0-9]") {
        xlog("L_INFO", "_INFO_ $rs from $si:$sp | $var(access_log) | =>$rs\n");
    }
}

######################## Handle SIP Registrations ####################

route[ROUTE_REGISTRAR] {
    if (is_method("REGISTER")) {
        if (!auth_check("$fd", "subscriber", "1")) {
            auth_challenge("$fd", "0");
            exit;
        }

        if (!save("location"))
            sl_reply_error();

        exit;
    }
}

######################## User Location ###############################

route[LOCATION] {

    xlog("L_INFO", "in router LOCATION+++\n");

    if (!lookup("location")) {
        switch ($rc) {
            case -1:
            case -3:
                t_newtran();
                t_reply("404", "Not Found");
                exit;
            case -2:
                sl_send_reply("405", "Contact Found but Method Not Allowed");
                exit;
        }
    }

    route(RELAY);
}

######################## In Dialog ######################################

route[IN_DIALOG] {
    if (has_totag()) {

        xlog("L_INFO", "in route IN_DIALOG +++\n");

        if (is_method("INVITE")) {
            if (!auth_check("$fd", "subscriber", "1")) {
                auth_challenge("$fd", "0");
                exit;
            }
        }

        if (loose_route()) {

            if (is_method("BYE")) {
                xlog("L_INFO","_INFO_ BYE received from $si:$sp\n");
            }

            if (is_gruu()) {
                remove_hf("Route");
                if (!lookup("location")) {
                    switch ($rc) {
                        case -1:
                        case -3:
                            t_newtran();
                            t_reply("404", "Not Found");
                            exit;
                        case -2:
                            sl_send_reply("405", "Contact Found but Method Not Allowed");
                            exit;
                    }
                }
            }

            route(ROUTE_DEFAULT);
            exit;
        } else {
            if (is_method("ACK")) {
                if (t_check_trans()) {
                    route(ROUTE_DEFAULT);
                    exit;
                } else {
                    xlog("L_INFO", "_INFO_ ACK without matching transaction, ignore and discard\n");
                    exit;
                }
            } else {
                xlog("L_INFO", "_INFO_ $rm with To_tag but no loose routing -> 403\n");
                send_reply("403", "$rm with To_tag but no loose routing, not here!");
                exit;
            }
        }
    }
}

######################## Relay ######################################

route[RELAY] {

    xlog("L_INFO", "in route RELAY+++\n");

    t_on_failure("ROUTE_FAILURE");
    route(ROUTE_DEFAULT);
    exit;
}

######################## Failure Route ################################

failure_route[ROUTE_FAILURE] {

    if (t_is_canceled()) {
        xlog("L_INFO", "_INFO_ CANCEL received | $var(access_log) | => canceled\n");
        exit;
    }
}

######################## WebSocket HTTP Handling #####################

event_route[xhttp:request] {

    set_reply_close();
    set_reply_no_connect();

    if ($hdr(Upgrade)=~"websocket" && $rm=="GET") {
        if (!ws_handle_handshake()) {
            xlog("L_ERR", "WebSocket handshake failed\n");
        }
        exit;
    }

    xhttp_reply("404", "Not Found", "", "");
}

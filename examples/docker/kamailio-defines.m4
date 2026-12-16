########################
# kamailio-defines.m4
# Modern JsSIP / Kamailio 5.7
########################

# Network / Listening IPs
define(`MY_IP', `0.0.0.0')dnl
define(`MY_PORT', `5060')dnl
define(`WS_PORT', `9090')dnl
#define(`WSS_PORT', `8443')dnl

# Aliases / Domains (Not Used)
define(`DOMAIN1', `jssip.net')dnl
define(`DOMAIN2', `versatica.com')dnl

# DB
define(`DB_URL', `text:///etc/kamailio/dbtext')dnl

# Flags
define(`FLAG_INITIAL_INVITE', `1')dnl
define(`FLAG_REPLY_RECEIVED', `2')dnl
define(`FLAG_1XX_RECEIVED', `3')dnl

# Misc / Feature Toggles
define(`ENABLE_GRUU', `1')dnl
define(`NAT_PING_INTERVAL', `30')dnl
define(`MAX_FORWARDS', `10')dnl
define(`MAX_MESSAGE_LEN', `18192')dnl

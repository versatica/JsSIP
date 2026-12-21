{{
  import { URI } from './URI.js';
  import { NameAddrHeader } from './NameAddrHeader.js';
}}

{
  // The parser reports what it read through `data` rather than through the
  // value of the start rule, so `parse()` hands it back on the options
  // object it was given. Actions replacing it whole go through `setData()`,
  // so that the two stay the same object.
  var data = {};

  options.data = data;

  function setData(value) {
    data = options.data = value;
  }
}



// ABNF BASIC

CRLF    = "\r\n"
DIGIT   = [0-9]
ALPHA   = [a-zA-Z]
HEXDIG  = [0-9a-fA-F]
WSP     = SP / HTAB
OCTET   = [\u0000-\u00FF]
DQUOTE  = ["]
SP      = " "
HTAB    = "\t"


// BASIC RULES

alphanum    = [a-zA-Z0-9]
reserved    = ";" / "/" / "?" / ":" / "@" / "&" / "=" / "+" / "$" / ","
unreserved  = alphanum / mark
mark        = "-" / "_" / "." / "!" / "~" / "*" / "'" / "(" / ")"
escaped     = escaped: ("%" HEXDIG HEXDIG) {return escaped.join(''); }

/* RFC3261 25: A recipient MAY replace any linear white space with a single SP
 * before interpreting the field value or forwarding the message downstream
 */
LWS = ( WSP* CRLF )? WSP+ {return " "; }

SWS = LWS?

HCOLON  = ( SP / HTAB )* ":" SWS {return ':'; }

TEXT_UTF8_TRIM  = TEXT_UTF8char+ ( LWS* TEXT_UTF8char)* {
                    return text(); }

TEXT_UTF8char   = [\x21-\x7E] / UTF8_NONASCII

UTF8_NONASCII   = [\u0080-\uFFFF]

UTF8_CONT       = [\x80-\xBF]

LHEX            = DIGIT / [\x61-\x66]

token           = (alphanum / "-" / "." / "!" / "%" / "*"
                  / "_" / "+" / "`" / "'" / "~" )+ {
                  return text(); }

token_nodot     = ( alphanum / "-"  / "!" / "%" / "*"
                  / "_" / "+" / "`" / "'" / "~" )+ {
                  return text(); }

separators      = "(" / ")" / "<" / ">" / "@" / "," / ";" / ":" / "\\"
                  / DQUOTE / "/" / "[" / "]" / "?" / "=" / "{" / "}"
                  / SP / HTAB

word            = (alphanum / "-" / "." / "!" / "%" / "*" /
                  "_" / "+" / "`" / "'" / "~" /
                  "(" / ")" / "<" / ">" /
                  ":" / "\\" / DQUOTE /
                  "/" / "[" / "]" / "?" /
                  "{" / "}" )+ {
                  return text(); }

STAR        = SWS "*" SWS   {return "*"; }
SLASH       = SWS "/" SWS   {return "/"; }
EQUAL       = SWS "=" SWS   {return "="; }
LPAREN      = SWS "(" SWS   {return "("; }
RPAREN      = SWS ")" SWS   {return ")"; }
RAQUOT      = ">" SWS       {return ">"; }
LAQUOT      = SWS "<"       {return "<"; }
COMMA       = SWS "," SWS   {return ","; }
SEMI        = SWS ";" SWS   {return ";"; }
COLON       = SWS ":" SWS   {return ":"; }
LDQUOT      = SWS DQUOTE    {return "\""; }
RDQUOT      = DQUOTE SWS    {return "\""; }

comment     = LPAREN (ctext / quoted_pair / comment)* RPAREN

ctext       = [\x21-\x27] / [\x2A-\x5B] / [\x5D-\x7E] / UTF8_NONASCII / LWS

quoted_string = SWS DQUOTE ( qdtext / quoted_pair )* DQUOTE {
                  return text(); }

quoted_string_clean = SWS DQUOTE ( qdtext / quoted_pair )* DQUOTE {
                  var trimmed = text()
                      .trim();

                  return trimmed
                      .substring(1, trimmed.length - 1) // remove outer quotes
                      .replace(/\\([\x00-\x09\x0b-\x0c\x0e-\x7f])/g, '$1'); } // unquote contents

qdtext  = LWS / "\x21" / [\x23-\x5B] / [\x5D-\x7E] / UTF8_NONASCII

quoted_pair = "\\" ( [\x00-\x09] / [\x0B-\x0C] / [\x0E-\x7F] )


//=======================
// SIP URI
//=======================

SIP_URI_noparams  = uri_scheme ":"  userinfo ? hostport {
                    try {
                        data.uri = new URI(data.scheme, data.user, data.host, data.port);
                        delete data.scheme;
                        delete data.user;
                        delete data.host;
                        delete data.hostType;
                        delete data.port;
                      } catch(e) {
                        setData(-1);
                      }}

SIP_URI         = uri_scheme ":"  userinfo ? hostport uri_parameters headers ? {
                    var header;
                    try {
                        data.uri = new URI(data.scheme, data.user, data.host, data.port, data.uriParams, data.uriHeaders);
                        delete data.scheme;
                        delete data.user;
                        delete data.host;
                        delete data.hostType;
                        delete data.port;
                        delete data.uriParams;

                        if (options.startRule === 'SIP_URI') { setData(data.uri);}
                      } catch(e) {
                        setData(-1);
                      }}

uri_scheme      = uri_scheme_sips / uri_scheme_sip

uri_scheme_sips = scheme: "sips"i {
                    data.scheme = scheme.toLowerCase(); }

uri_scheme_sip = scheme: "sip"i {
                    data.scheme = scheme.toLowerCase(); }

userinfo        = user pass: ( ":" password )? "@" {
                    data.user = decodeURIComponent(text().slice(0, -1));

                    // NOTE: Reported from here rather than from `password`,
                    // which also matches while an authority that turns out
                    // to have no userinfo at all is being tried. An action
                    // that has run is not undone when the rule it belongs to
                    // is backtracked over.
                    if (pass !== null) {
                      data.password = pass[1];
                    }}

user            = ( unreserved / escaped / user_unreserved )+

user_unreserved = "&" / "=" / "+" / "$" / "," / ";" / "?" / "/"

password        = ( unreserved / escaped / "&" / "=" / "+" / "$" / "," )* {
                    return text(); }

hostport        = host ( ":" port )?

// NOTE: `host` and `via_host` are the only rules that record the host of a
// message. A parameter that carries a host, such as `maddr`, matches
// `host_value` instead, so that it does not overwrite them.

host            = host: hostname      { data.host = host.toLowerCase();
                                        data.hostType = 'domain';
                                        return data.host; }
                / host: IPv4address   { data.host = host.toLowerCase();
                                        data.hostType = 'IPv4';
                                        return data.host; }
                / host: IPv6reference { data.host = host.toLowerCase();
                                        data.hostType = 'IPv6';
                                        return data.host; }

// A host read as the value of something else. Nothing is collected.
host_value      = host: ( hostname / IPv4address / IPv6reference ) {
                    return host.toLowerCase(); }

// 'hostname' grammar is relaxed from RFC 3261:
// 'domainlabel' and 'toplabel' can end with dash or hypen

hostname        = ( domainlabel "." )* toplabel  "." ? {
                  return text(); }

domainlabel     = alphanum ( alphanum / "-" / "_" )*

toplabel        = ALPHA ( alphanum / "-" / "_" )*

IPv6reference   = "[" IPv6address "]" {
                    return text(); }

IPv6address     = ( h16 ":" h16 ":" h16 ":" h16 ":" h16 ":" h16 ":" ls32
                  / "::" h16 ":" h16 ":" h16 ":" h16 ":" h16 ":" ls32
                  / "::" h16 ":" h16 ":" h16 ":" h16 ":" ls32
                  / "::" h16 ":" h16 ":" h16 ":" ls32
                  / "::" h16 ":" h16 ":" ls32
                  / "::" h16 ":" ls32
                  / "::" ls32
                  / "::" h16
                  / h16 "::" h16 ":" h16 ":" h16 ":" h16 ":" ls32
                  / h16 (":" h16)? "::" h16 ":" h16 ":" h16 ":" ls32
                  / h16 (":" h16)? (":" h16)? "::" h16 ":" h16 ":" ls32
                  / h16 (":" h16)? (":" h16)? (":" h16)? "::" h16 ":" ls32
                  / h16 (":" h16)? (":" h16)? (":" h16)? (":" h16)? "::" ls32
                  / h16 (":" h16)? (":" h16)? (":" h16)? (":" h16)? (":" h16)? "::" h16
                  / h16 (":" h16)? (":" h16)? (":" h16)? (":" h16)? (":" h16)? (":" h16)? "::"
                  ) {
                  return text(); }


h16             = HEXDIG HEXDIG? HEXDIG? HEXDIG?

ls32            = ( h16 ":" h16 ) / IPv4address


IPv4address     = dec_octet "." dec_octet "." dec_octet "." dec_octet {
                    return text(); }

dec_octet       = "25" [\x30-\x35]          // 250-255
                / "2" [\x30-\x34] DIGIT     // 200-249
                / "1" DIGIT DIGIT           // 100-199
                / [\x31-\x39] DIGIT         // 10-99
                / DIGIT                     // 0-9

port            = port: (DIGIT ? DIGIT ? DIGIT ? DIGIT ? DIGIT ?) {
                    port = parseInt(port.join(''));
                    data.port = port;
                    return port; }

// URI PARAMETERS

uri_parameters    = ( ";" uri_parameter)*

uri_parameter     = transport_param / user_param / method_param
                    / ttl_param / maddr_param / lr_param / other_param

transport_param   = "transport="i transport: ( "udp"i / "tcp"i / "sctp"i
                    / "tls"i / other_transport) {
                      if(!data.uriParams) data.uriParams = new Map();
                      data.uriParams.set('transport', transport.toLowerCase()); }

other_transport   = token

user_param        = "user="i user:( "phone"i / "ip"i / other_user) {
                      if(!data.uriParams) data.uriParams = new Map();
                      data.uriParams.set('user', user.toLowerCase()); }

other_user        = token

method_param      = "method="i method: Method {
                      if(!data.uriParams) data.uriParams = new Map();
                      data.uriParams.set('method', method); }

ttl_param         = "ttl="i ttl: ttl {
                      if(!data.params) data.params = new Map();
                      data.params.set('ttl', ttl); }

maddr_param       = "maddr="i maddr: host_value {
                      if(!data.uriParams) data.uriParams = new Map();
                      data.uriParams.set('maddr', maddr); }

lr_param          = "lr"i ('=' token)? {
                      if(!data.uriParams) data.uriParams = new Map();
                      data.uriParams.set('lr', undefined); }

other_param       = param: pname value: ( "=" pvalue )? {
                      if(!data.uriParams) data.uriParams = new Map();
                      // A parameter with no value matches the optional as null.
                      data.uriParams.set(param.toLowerCase(),
                        value === null ? undefined : value[1]);}

pname             = pname: paramchar + {return pname.join(''); }

pvalue            = pvalue: paramchar + {return pvalue.join(''); }

paramchar         = param_unreserved / unreserved / escaped

param_unreserved  = "[" / "]" / "/" / ":" / "&" / "+" / "$"


// HEADERS

headers           = "?" header ( "&" header )*

header            = hname: hname "=" hvalue: hvalue  {
                      hname = hname.join('').toLowerCase();
                      hvalue = hvalue.join('');
                      if(!data.uriHeaders) data.uriHeaders = new Map();
                      var values = data.uriHeaders.get(hname);
                      if (values) {
                        values.push(hvalue);
                      } else {
                        data.uriHeaders.set(hname, [hvalue]);
                      }}

hname             = ( hnv_unreserved / unreserved / escaped )+

hvalue            = ( hnv_unreserved / unreserved / escaped )*

hnv_unreserved    = "[" / "]" / "/" / "?" / ":" / "+" / "$"


// FIRST LINE

Request_Response  = Status_Line / Request_Line


// REQUEST LINE

Request_Line      = Method SP Request_URI SP SIP_Version

Request_URI       = SIP_URI / absoluteURI

absoluteURI       = scheme ":" ( hier_part / opaque_part )

hier_part         = ( net_path / abs_path ) ( "?" query )?

net_path          = "//" authority  abs_path ?

abs_path          = "/" path_segments

opaque_part       = uric_no_slash uric *

uric              = reserved / unreserved / escaped

uric_no_slash     = unreserved / escaped / ";" / "?" / ":" / "@" / "&" / "="
                    / "+" / "$" / ","

path_segments     = segment ( "/" segment )*

segment           = pchar * ( ";" param )*

param             = pchar *

pchar             = unreserved / escaped /
                    ":" / "@" / "&" / "=" / "+" / "$" / ","

scheme            = ( ALPHA ( ALPHA / DIGIT / "+" / "-" / "." )* ){
                    data.scheme= text(); }

// NOTE: This is `authority = [ userinfo "@" ] host [ ":" port ]` of RFC 3986
// 3.2, which removed the `srvr / reg-name` alternation RFC 3261 25.1 took
// from RFC 2396. RFC 5954 already updated the `IPv6address` and `IPv4address`
// of this grammar to the ones of RFC 3986.
//
// NOTE: The `"@"` is part of the `userinfo` rule here, which is why it does
// not appear below.
authority         = srvr

srvr              = userinfo? hostport?

query             = uric *

SIP_Version       = "SIP"i "/" DIGIT + "." DIGIT + {
                    data.sipVersion = text(); }

// SIP METHODS

INVITEm           = "\x49\x4E\x56\x49\x54\x45" // INVITE in caps

ACKm              = "\x41\x43\x4B" // ACK in caps

OPTIONSm          = "\x4F\x50\x54\x49\x4F\x4E\x53" // OPTIONS in caps

BYEm              = "\x42\x59\x45" // BYE in caps

CANCELm           = "\x43\x41\x4E\x43\x45\x4C" // CANCEL in caps

REGISTERm         = "\x52\x45\x47\x49\x53\x54\x45\x52" // REGISTER in caps

SUBSCRIBEm        = "\x53\x55\x42\x53\x43\x52\x49\x42\x45" // SUBSCRIBE in caps

NOTIFYm           = "\x4E\x4F\x54\x49\x46\x59" // NOTIFY in caps

REFERm            = "\x52\x45\x46\x45\x52" // REFER in caps

Method            = ( INVITEm / ACKm / OPTIONSm / BYEm / CANCELm / REGISTERm
                    / SUBSCRIBEm / NOTIFYm / REFERm / extension_method ){
                    data.method = text();
                    return data.method; }

extension_method  = token


// STATUS LINE

Status_Line     = SIP_Version SP Status_Code SP Reason_Phrase

Status_Code     = status_code: extension_code {
                  data.statusCode = parseInt(status_code.join('')); }

extension_code  = DIGIT DIGIT DIGIT

Reason_Phrase   = (reserved / unreserved / escaped
                  / UTF8_NONASCII / UTF8_CONT / SP / HTAB)* {
                  data.reasonPhrase = text(); }


//=======================
// HEADERS
//=======================

// Allow-Events

Allow_Events = event_type (COMMA event_type)*


// CALL-ID

Call_ID  =  word ( "@" word )? {
              setData(text()); }

// CONTACT

Contact             = ( STAR / (contact_param (COMMA contact_param)*) ) {
                        var idx, length;
                        // A lone STAR matches no contact_param, so there is
                        // nothing to collect and nothing to turn down.
                        if (!data.multiHeader) data.multiHeader = [];
                        length = data.multiHeader.length;
                        for (idx = 0; idx < length; idx++) {
                          if (data.multiHeader[idx].parsed === null) {
                            setData(null);
                            break;
                          }
                        }
                        if (data !== null) {
                          setData(data.multiHeader);
                        } else {
                          setData(-1);
                        }}

contact_param       = (addr_spec / name_addr) (SEMI contact_params)* {
                        var header;
                        if(!data.multiHeader) data.multiHeader = [];
                        try {
                          header = new NameAddrHeader(data.uri, data.displayName, data.params);
                          delete data.uri;
                          delete data.displayName;
                          delete data.params;
                        } catch(e) {
                          header = null;
                        }
                        data.multiHeader.push( { 'possition': location().end.offset,
                                                  'offset': location().start.offset,
                                                  'parsed': header
                                                });}

name_addr           = ( display_name )? LAQUOT SIP_URI RAQUOT

addr_spec           = SIP_URI_noparams

display_name        = display_name: (token ( LWS token )* / quoted_string_clean) {
                        if (typeof display_name === 'string') { // quoted_string_clean
                            data.displayName = display_name;
                        } else { // token ( LWS token )*
                            data.displayName = display_name[1].reduce(function(acc, cur) {
                                return acc + cur[0] + cur[1];
                            }, display_name[0]);
                        }}
                        // The previous rule is corrected from RFC3261
                        // See https://www.rfc-editor.org/errata/eid5598

contact_params      = c_p_q / c_p_expires / contact_extension

c_p_q               = "q"i EQUAL q: qvalue {
                        if(!data.params) data.params = new Map();
                        data.params.set('q', q); }

c_p_expires         = "expires"i EQUAL expires: delta_seconds {
                        if(!data.params) data.params = new Map();
                        data.params.set('expires', expires); }

contact_extension   = generic_param

delta_seconds       = delta_seconds: DIGIT+ {
                        return parseInt(delta_seconds.join('')); }

qvalue              = "0" ( "." DIGIT? DIGIT? DIGIT? )? {
                        return parseFloat(text()); }

generic_param       = param: token  value: ( EQUAL gen_value )? {
                        if(!data.params) data.params = new Map();
                        // A parameter with no value matches the optional as null.
                        data.params.set(param.toLowerCase(),
                          value === null ? undefined : value[1]);}

gen_value           = token / host_value / quoted_string


// CONTENT-DISPOSITION

Content_Disposition     = disp_type ( SEMI disp_param )*

disp_type               = "render"i / "session"i / "icon"i / "alert"i / disp_extension_token

disp_param              = handling_param / generic_param

handling_param          = "handling"i EQUAL ( "optional"i / "required"i / other_handling )

other_handling          = token

disp_extension_token    = token


// CONTENT-ENCODING

Content_Encoding    = content_coding (COMMA content_coding)*

content_coding      = token


// CONTENT-LENGTH

Content_Length      = length: (DIGIT +) {
                        setData(parseInt(length.join(''))); }

// CONTENT-TYPE

Content_Type        = media_type {
                        setData(text()); }

media_type          = m_type SLASH m_subtype (SEMI m_parameter)*

m_type              = discrete_type / composite_type

discrete_type       = "text"i / "image"i / "audio"i / "video"i / "application"i
                    / extension_token

composite_type      = "message"i / "multipart"i / extension_token

extension_token     = ietf_token / x_token

ietf_token          = token

x_token             = "x-"i token

m_subtype           = extension_token / iana_token

iana_token          = token

m_parameter         = m_attribute EQUAL m_value

m_attribute         = token

m_value             = token / quoted_string


// CSEQ

CSeq          = CSeq_value LWS CSeq_method

CSeq_value    = cseq_value: DIGIT + {
                  data.value=parseInt(cseq_value.join('')); }

CSeq_method   = Method


// EXPIRES

Expires     = expires: delta_seconds {setData(expires); }


Event             = event_type: event_type ( SEMI event_param )* {
                       data.event = event_type.join('').toLowerCase(); }

event_type        = event_package ( "." event_template )*

event_package     = token_nodot

event_template    = token_nodot

event_param       = generic_param

// FROM

From        = ( addr_spec / name_addr ) ( SEMI from_param )* {
                var tag = data.tag;
                try {
                  setData(new NameAddrHeader(data.uri, data.displayName, data.params));
                  if (tag) {data.setParam('tag',tag)}
                } catch(e) {
                  setData(-1);
                }}

from_param  = tag_param / generic_param

tag_param   = "tag"i EQUAL tag: token {data.tag = tag; }


// MAX-FORWARDS

Max_Forwards  = forwards: DIGIT+ {
                  setData(parseInt(forwards.join(''))); }


// MIN-EXPIRES

Min_Expires  = min_expires: delta_seconds {setData(min_expires); }

// Name_Addr

Name_Addr_Header =  ( display_name )* LAQUOT SIP_URI RAQUOT ( SEMI generic_param )* {
                      try {
                        setData(new NameAddrHeader(data.uri, data.displayName, data.params));
                      } catch(e) {
                        setData(-1);
                      }}

// PROXY-AUTHENTICATE

Proxy_Authenticate  = proxy_authenticate: challenge

challenge           = ("Digest"i LWS digest_cln (COMMA digest_cln)*)
                      / other_challenge

other_challenge     = auth_scheme LWS auth_param (COMMA auth_param)*

auth_scheme         = token

auth_param          = auth_param_name EQUAL ( token / quoted_string )

auth_param_name     = token

digest_cln          = realm / domain / nonce / opaque / stale / algorithm
                      / qop_options / auth_param

realm               = "realm"i EQUAL realm_value

realm_value         = realm: quoted_string_clean { data.realm = realm; }

domain              = "domain"i EQUAL LDQUOT URI ( SP+ URI )* RDQUOT

URI                 = absoluteURI / abs_path

nonce               = "nonce"i EQUAL nonce_value

nonce_value         = nonce: quoted_string_clean { data.nonce=nonce; }

opaque              = "opaque"i EQUAL opaque: quoted_string_clean { data.opaque=opaque; }

stale               = "stale"i EQUAL ( "true"i { data.stale=true; } / "false"i { data.stale=false; } )

algorithm           = "algorithm"i EQUAL algorithm: ( "MD5"i / "MD5-sess"i
                      / token ) {
                      data.algorithm=algorithm.toUpperCase(); }

qop_options         = "qop"i EQUAL LDQUOT (qop_value ("," qop_value)*) RDQUOT

qop_value           = qop_value: ( "auth-int"i / "auth"i / token ) {
                        data.qop || (data.qop=[]);
                        data.qop.push(qop_value.toLowerCase()); }


// PROXY-REQUIRE

Proxy_Require  = option_tag (COMMA option_tag)*

option_tag     = token


// RECORD-ROUTE

Record_Route  = rec_route (COMMA rec_route)* {
                  var idx, length;
                  length = data.multiHeader.length;
                  for (idx = 0; idx < length; idx++) {
                    if (data.multiHeader[idx].parsed === null) {
                      setData(null);
                      break;
                    }
                  }
                  if (data !== null) {
                    setData(data.multiHeader);
                  } else {
                    setData(-1);
                  }}

rec_route     = name_addr ( SEMI rr_param )* {
                  var header;
                  if(!data.multiHeader) data.multiHeader = [];
                  try {
                    header = new NameAddrHeader(data.uri, data.displayName, data.params);
                    delete data.uri;
                    delete data.displayName;
                    delete data.params;
                  } catch(e) {
                    header = null;
                  }
                  data.multiHeader.push( { 'possition': location().end.offset,
                                            'offset': location().start.offset,
                                            'parsed': header
                                          });}

rr_param      = generic_param


// REASON

//Reason        = ( "SIP"i / token ) ( SEMI "cause" EQUAL cause: DIGIT + )? ( SEMI "text" EQUAL text:  )? {
//  data.cause = cause;
//  data.text = text;
//}


// Reason        = ( "SIP"i / token ) ( SEMI generic_param )*;


Reason        = protocol: ( "SIP"i / token ) ( SEMI reason_param )* {
                  data.protocol = protocol.toLowerCase();

                  if (!data.params) data.params = new Map();

                  var text = data.params.get('text');

                  if (text && text[0] === '"') {
                    data.text = text.substring(1, text.length-1);
                    data.params.delete('text');
                  }
                }

reason_param  = ( reason_cause / generic_param );

reason_cause  = "cause"i EQUAL cause: DIGIT + {
                  data.cause = parseInt(cause.join(''));
                }


// REQUIRE

Require       = option_tag (COMMA option_tag)*


// ROUTE

Route        = route_param (COMMA route_param)*

route_param  = name_addr ( SEMI rr_param )*


// SUBSCRIPTION-STATE

Subscription_State   = substate_value ( SEMI subexp_params )*

substate_value       = ( "active"i / "pending"i / "terminated"i
                       / extension_substate ) {
                        data.state = text(); }

extension_substate   = token

// NOTE: The labels are outside the parentheses they used to be in, since an
// action only sees the labels of its own sequence.
subexp_params        = "reason"i EQUAL reason: event_reason_value {
                        if (typeof reason !== 'undefined') data.reason = reason; }
                       / "expires"i EQUAL expires: delta_seconds {
                        if (typeof expires !== 'undefined') data.expires = expires; }
                       / "retry-after"i EQUAL retry_after: delta_seconds {
                        if (typeof retry_after !== 'undefined') data.retryAfter = retry_after; }
                       / generic_param

event_reason_value   = "deactivated"i
                       / "probation"i
                       / "rejected"i
                       / "timeout"i
                       / "giveup"i
                       / "noresource"i
                       / "invariant"i
                       / event_reason_extension

event_reason_extension = token


// SUBJECT

Subject  = ( TEXT_UTF8_TRIM )?


// SUPPORTED

Supported  = ( option_tag (COMMA option_tag)* )?


// TO

To         = ( addr_spec / name_addr ) ( SEMI to_param )* {
              var tag = data.tag;
              try {
                setData(new NameAddrHeader(data.uri, data.displayName, data.params));
                if (tag) {data.setParam('tag',tag)}
              } catch(e) {
                setData(-1);
              }}

to_param   = tag_param / generic_param

// VIA

Via               = via_param (COMMA via_param)*

via_param         = sent_protocol LWS sent_by ( SEMI via_params )*

via_params        = via_ttl / via_maddr / via_received / via_branch / response_port / via_extension

via_ttl           = "ttl"i EQUAL via_ttl_value: ttl {
                      data.ttl = via_ttl_value; }

via_maddr         = "maddr"i EQUAL via_maddr: host_value {
                      data.maddr = via_maddr; }

via_received      = "received"i EQUAL via_received: (IPv4address / IPv6address) {
                      data.received = via_received; }

via_branch        = "branch"i EQUAL via_branch: token {
                      data.branch = via_branch; }

response_port     = "rport"i rport: ( EQUAL rport )?

rport             = rport: (DIGIT ? DIGIT ? DIGIT ? DIGIT ? DIGIT ?) {
                      data.rport = parseInt(rport.join('')); }

via_extension     = generic_param

sent_protocol     = protocol_name SLASH protocol_version SLASH transport

protocol_name     = via_protocol: ( "SIP"i / token ) {
                      data.protocol = via_protocol; }

protocol_version  = token

transport         = via_transport: ("UDP"i / "TCP"i / "TLS"i / "SCTP"i / other_transport) {
                      data.transport = via_transport; }

sent_by           = via_host ( COLON via_port )?

via_host          = host: IPv4address   { data.host = host;
                                          data.hostType = 'IPv4'; }
                  / host: IPv6reference { data.host = host;
                                          data.hostType = 'IPv6'; }
                  / host: hostname      { data.host = host;
                                          data.hostType = 'domain'; }

via_port          = via_sent_by_port: (DIGIT ? DIGIT ? DIGIT ? DIGIT ? DIGIT ?) {
                      data.port = parseInt(via_sent_by_port.join('')); }

ttl               = ttl: (DIGIT DIGIT ? DIGIT ?) {
                      return parseInt(ttl.join('')); }


// WWW-AUTHENTICATE

WWW_Authenticate  = www_authenticate: challenge


// SESSION-EXPIRES

Session_Expires   = s_e_expires ( SEMI s_e_params )*

s_e_expires       = expires: delta_seconds { data.expires = expires; }

s_e_params        = s_e_refresher / s_e_extension

s_e_refresher     = "refresher"i EQUAL s_e_refresher_value: ( "uac"i / "uas"i ) { data.refresher = s_e_refresher_value.toLowerCase(); }

s_e_extension     = generic_param


// EXTENSION-HEADER

extension_header  = extension_header: header_name HCOLON header_value: header_value

header_name       = token

header_value      = (TEXT_UTF8char / UTF8_CONT / LWS)*

message_body      = OCTET*


// UUID URI

uuid_URI      = "uuid:" uuid
uuid          = uuid: hex8 "-" hex4 "-" hex4 "-" hex4 "-" hex12 {
                  setData(text()); }
hex4          = HEXDIG HEXDIG HEXDIG HEXDIG
hex8          = hex4 hex4
hex12         = hex4 hex4 hex4


// Refer-To

Refer_To        = ( addr_spec / name_addr ) ( SEMI generic_param )* {
                try {
                  setData(new NameAddrHeader(data.uri, data.displayName, data.params));
                } catch(e) {
                  setData(-1);
                }}

// Replaces
Replaces        = call_id: call_id (SEMI replaces_param)*

call_id          =  word ( "@" word )? {
                  data.callId = text(); }

replaces_param  = to_tag / from_tag / early_flag / generic_param

to_tag          = "to-tag" EQUAL to_tag: token {
                    data.toTag = to_tag; }

from_tag        = "from-tag" EQUAL from_tag: token {
                    data.fromTag = from_tag; }

early_flag      = "early-only" {
                    data.earlyOnly = true; }

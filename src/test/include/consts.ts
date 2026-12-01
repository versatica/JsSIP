import type { UAConfiguration } from '../../UA';

export const SOCKET_DESCRIPTION = {
	via_transport: 'WS',
	sip_uri: 'sip:localhost:12345;transport=ws',
	url: 'ws://localhost:12345',
};

/**
 * What the application configures. A function, so that each test gets its own
 * object to hand to a UA, which mutates the configuration it is given.
 */
export function uaConfiguration(
	overrides: Partial<UAConfiguration> & Pick<UAConfiguration, 'sockets'>
): UAConfiguration {
	return {
		uri: 'sip:f%61keUA@jssip.net',
		password: '1234ññññ',
		display_name: 'Fake UA ð→€ł !!!',
		authorization_user: 'fakeUA',
		instance_id: 'uuid:8f1fa16a-1165-4a96-8341-785b1ef24f12',
		registrar_server: 'registrar.jssip.NET:6060;TRansport=TCP',
		register_expires: 600,
		register: false,
		connection_recovery_min_interval: 2,
		connection_recovery_max_interval: 30,
		use_preloaded_route: true,
		no_answer_timeout: 60000,
		session_timers: true,
		...overrides,
	};
}

/**
 * What the UA makes of the configuration above once started. Values the UA
 * turns into objects are compared as strings.
 */
export const UA_CONFIGURATION_AFTER_START = {
	uri: 'sip:fakeUA@jssip.net',
	password: '1234ññññ',
	display_name: 'Fake UA ð→€ł !!!',
	authorization_user: 'fakeUA',
	instance_id: '8f1fa16a-1165-4a96-8341-785b1ef24f12', // Without 'uuid:'.
	registrar_server: 'sip:registrar.jssip.net:6060;transport=tcp',
	register_expires: 600,
	register: false,
	use_preloaded_route: true,
	no_answer_timeout: 60000 * 1000, // Internally converted to miliseconds.
	session_timers: true,
};

export const UA_TRANSPORT_AFTER_START = {
	sockets: [{ socket: SOCKET_DESCRIPTION, weight: 0 }],
	recovery_options: {
		min_interval: 2,
		max_interval: 30,
	},
};

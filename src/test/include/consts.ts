import type { UAConfiguration } from '../../UA.js';

export const SOCKET_DESCRIPTION = {
	viaTransport: 'WS',
	sipUri: 'sip:localhost:12345;transport=ws',
	url: 'ws://localhost:12345',
};

/**
 * What the application configures. A function, so that each test gets an
 * object of its own to pass to a UA. The UA mutates the configuration it is
 * given.
 */
export function uaConfiguration(
	overrides: Partial<UAConfiguration> & Pick<UAConfiguration, 'sockets'>
): UAConfiguration {
	return {
		uri: 'sip:f%61keUA@jssip.net',
		password: '1234ññññ',
		displayName: 'Fake UA ð→€ł !!!',
		authorizationUser: 'fakeUA',
		instanceId: 'uuid:8f1fa16a-1165-4a96-8341-785b1ef24f12',
		registrarServer: 'registrar.jssip.NET:6060;TRansport=TCP',
		registerExpires: 600,
		register: false,
		connectionRecoveryMinInterval: 2,
		connectionRecoveryMaxInterval: 30,
		usePreloadedRoute: true,
		noAnswerTimeout: 60000,
		sessionTimers: true,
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
	displayName: 'Fake UA ð→€ł !!!',
	authorizationUser: 'fakeUA',
	instanceId: '8f1fa16a-1165-4a96-8341-785b1ef24f12', // Without 'uuid:'.
	registrarServer: 'sip:registrar.jssip.net:6060;transport=tcp',
	registerExpires: 600,
	register: false,
	usePreloadedRoute: true,
	noAnswerTimeout: 60000,
	sessionTimers: true,
};

export const UA_TRANSPORT_AFTER_START = {
	sockets: [{ socket: SOCKET_DESCRIPTION, weight: 0 }],
	recoveryOptions: {
		minInterval: 2,
		maxInterval: 30,
	},
};

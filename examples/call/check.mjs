// Drives the call example through the hold, mute and renegotiation paths in a
// real browser, and checks what each side ends up doing.
//
// Run it with `npm run call:check` from examples/. To keep the browser on
// screen instead of running it headless:
//
//   npm run call:check -- --watch
//
// The `--` is needed. Without it npm reads the flag itself.
//
// This is a developer tool, not a test. It needs Chrome on the machine and
// it starts the example server, so it is not part of `npm test`. It covers
// what the unit tests cannot: a mock peer connection cannot tell us whether
// the media really stops.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { open } from './cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function log(...parts) {
	// eslint-disable-next-line no-console
	console.log(...parts);
}

// Colour only on a terminal, and never when NO_COLOR is set.
const coloured = Boolean(process.stdout.isTTY) && !process.env['NO_COLOR'];

const paint = (code, text) =>
	coloured ? `\u001b[${code}m${text}\u001b[0m` : text;

const PASS = '\u2713';
const FAIL = '\u2717';

/** Log lines we check: the SIP events and the SDP directions. */
const REPORTED =
	/^(hold|unhold|muted|unmuted) |^(local|remote) (offer|answer) /;

// The page counts the bytes every half second, so a readout is only about
// the step once a whole sample has been counted with the step done.
const SETTLE_MIN = 700;

// How long a step is given to reach what it should. A step that gets there
// sooner costs only what it needs, and one that never does fails here. A
// step that waits for something slower says so, with `patience`.
const SETTLE_MAX = 5000;

// How often the page is read while waiting for it.
const POLL = 200;

const SIDES = ['alice', 'bob'];

/**
 * Start the example server and read the address it serves on.
 */
async function serve() {
	const server = spawn(process.execPath, [path.join(here, 'serve.mjs')], {
		stdio: ['ignore', 'pipe', 'inherit'],
	});

	const url = await new Promise((resolve, reject) => {
		let output = '';

		server.stdout.on('data', chunk => {
			output += chunk;

			const match = /http:\/\/127\.0\.0\.1:\d+/.exec(output);

			if (match) {
				resolve(`${match[0]}/`);
			}
		});

		server.once('exit', code =>
			reject(new Error(`the server exited with ${code}`))
		);
	});

	return { url, stop: () => server.kill() };
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The codec each side lists first in the SDP it created last. */
const FIRST_CODEC = `
	const codec = name => {
		const sdp = window.handlers[name].connection.localDescription.sdp;
		const lines = sdp.split(/\\r?\\n/);
		const media = lines.find(line => line.startsWith('m=audio'));
		const first = media.split(' ')[3];
		const rtpmap = lines.find(line => line.startsWith('a=rtpmap:' + first + ' '));

		return rtpmap.split(' ')[1];
	};

	return JSON.stringify({ alice: codec('alice'), bob: codec('bob') });
`;

/** What alice's audio is doing: the mute she reports, and her track. */
const ALICE_AUDIO = `
	const audio = window.handlers.alice.connection
		.getSenders()
		.find(sender => sender.track && sender.track.kind === 'audio');

	return JSON.stringify({
		muted: window.sessions.alice.isMuted().audio,
		enabled: audio ? audio.track.enabled : 'no audio sender',
	});
`;

/**
 * The scenarios: the buttons to click and the expected result of each click.
 *
 * `directions` is the readout of the side, one entry per transceiver, as
 * `kind direction/currentDirection`. `sending` and `receiving` are `idle`
 * for no media or `flowing` for some. `log` is what the side added to its
 * box, only the lines matched by REPORTED. A step may ask for more
 * `patience` than the default, in milliseconds.
 */
const SCENARIOS = [
	{
		title: 'hold and resume',
		established: {
			alice: {
				directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: [
					'local offer sendrecv sendrecv',
					'remote answer sendrecv sendrecv',
				],
			},
			bob: {
				directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: [
					'remote offer sendrecv sendrecv',
					'local answer sendrecv sendrecv',
				],
			},
		},
		steps: [
			{
				click: 'aliceHold',
				alice: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'hold (local)',
						'local offer sendonly sendonly',
						'remote answer recvonly recvonly',
					],
				},
				// Bob still asks for `sendrecv` and still has its tracks, but it
				// sends nothing. The negotiated direction stops the media.
				bob: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendonly sendonly',
						'hold (remote)',
						'local answer recvonly recvonly',
					],
				},
			},
			{
				click: 'aliceUnhold',
				alice: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'unhold (local)',
						'local offer sendrecv sendrecv',
						'remote answer sendrecv sendrecv',
					],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'remote offer sendrecv sendrecv',
						'unhold (remote)',
						'local answer sendrecv sendrecv',
					],
				},
			},
		],
	},

	{
		title: 're-offering while the peer holds us',
		steps: [
			{
				click: 'bobHold',
				alice: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendonly sendonly',
						'hold (remote)',
						'local answer recvonly recvonly',
					],
				},
				bob: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'hold (local)',
						'local offer sendonly sendonly',
						'remote answer recvonly recvonly',
					],
				},
			},
			{
				// A hold of the peer must not change what we offer. A smaller
				// offer would say that we stopped sending, and the call would
				// stay like that. The smaller answer is not a hold.
				click: 'aliceRenegotiate',
				alice: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'local offer sendrecv sendrecv',
						'remote answer sendonly sendonly',
					],
				},
				bob: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendrecv sendrecv',
						'local answer sendonly sendonly',
					],
				},
			},
			{
				click: 'bobUnhold',
				alice: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'remote offer sendrecv sendrecv',
						'unhold (remote)',
						'local answer sendrecv sendrecv',
					],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'unhold (local)',
						'local offer sendrecv sendrecv',
						'remote answer sendrecv sendrecv',
					],
				},
			},
		],
	},

	{
		title: 'both sides hold',
		steps: [
			{
				click: 'aliceHold',
				alice: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'hold (local)',
						'local offer sendonly sendonly',
						'remote answer recvonly recvonly',
					],
				},
				bob: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendonly sendonly',
						'hold (remote)',
						'local answer recvonly recvonly',
					],
				},
			},
			{
				// No side offers `inactive`. Two `sendonly` offers give it.
				click: 'bobHold',
				alice: {
					directions: 'audio sendonly/inactive video sendonly/inactive',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendonly sendonly',
						'hold (remote)',
						'local answer inactive inactive',
					],
				},
				bob: {
					directions: 'audio sendonly/inactive video sendonly/inactive',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'hold (local)',
						'local offer sendonly sendonly',
						'remote answer inactive inactive',
					],
				},
			},
			{
				click: 'aliceUnhold',
				alice: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'unhold (local)',
						'local offer sendrecv sendrecv',
						'remote answer sendonly sendonly',
					],
				},
				bob: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendrecv sendrecv',
						'unhold (remote)',
						'local answer sendonly sendonly',
					],
				},
			},
			{
				click: 'bobUnhold',
				alice: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'remote offer sendrecv sendrecv',
						'unhold (remote)',
						'local answer sendrecv sendrecv',
					],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'unhold (local)',
						'local offer sendrecv sendrecv',
						'remote answer sendrecv sendrecv',
					],
				},
			},
		],
	},

	{
		title: 'muting while held',
		steps: [
			{
				click: 'aliceHold',
				alice: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'hold (local)',
						'local offer sendonly sendonly',
						'remote answer recvonly recvonly',
					],
				},
				bob: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendonly sendonly',
						'hold (remote)',
						'local answer recvonly recvonly',
					],
				},
			},
			{
				// The senders have no track now, so the mute is only remembered.
				click: 'aliceMute',
				alice: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: ['muted (audio)'],
				},
				bob: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [],
				},
			},
			{
				// Resume puts the tracks back as they were. The mute stays.
				click: 'aliceUnhold',
				alice: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'unhold (local)',
						'local offer sendrecv sendrecv',
						'remote answer sendrecv sendrecv',
					],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'remote offer sendrecv sendrecv',
						'unhold (remote)',
						'local answer sendrecv sendrecv',
					],
				},
				inspect: {
					what: 'the audio alice muted while held is still muted',
					expression: ALICE_AUDIO,
					expected: '{"muted":true,"enabled":false}',
				},
			},
		],
	},

	{
		title: 'hold and resume over UPDATE',
		useUpdate: true,
		steps: [
			{
				click: 'aliceHold',
				alice: {
					directions: 'audio sendonly/sendonly video sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'hold (local)',
						'local offer sendonly sendonly',
						'remote answer recvonly recvonly',
					],
				},
				bob: {
					directions: 'audio sendrecv/recvonly video sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendonly sendonly',
						'hold (remote)',
						'local answer recvonly recvonly',
					],
				},
			},
			{
				click: 'aliceUnhold',
				alice: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'unhold (local)',
						'local offer sendrecv sendrecv',
						'remote answer sendrecv sendrecv',
					],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv video sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'remote offer sendrecv sendrecv',
						'unhold (remote)',
						'local answer sendrecv sendrecv',
					],
				},
			},
		],
	},

	{
		title: 'hold and resume on an audio call',
		video: false,
		established: {
			alice: {
				directions: 'audio sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: ['local offer sendrecv', 'remote answer sendrecv'],
			},
			bob: {
				directions: 'audio sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: ['remote offer sendrecv', 'local answer sendrecv'],
			},
		},
		steps: [
			{
				click: 'aliceHold',
				alice: {
					directions: 'audio sendonly/sendonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'hold (local)',
						'local offer sendonly',
						'remote answer recvonly',
					],
				},
				bob: {
					directions: 'audio sendrecv/recvonly',
					sending: 'idle',
					receiving: 'idle',
					log: [
						'remote offer sendonly',
						'hold (remote)',
						'local answer recvonly',
					],
				},
			},
			{
				click: 'aliceUnhold',
				alice: {
					directions: 'audio sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'unhold (local)',
						'local offer sendrecv',
						'remote answer sendrecv',
					],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [
						'remote offer sendrecv',
						'unhold (remote)',
						'local answer sendrecv',
					],
				},
			},
		],
	},

	{
		title: 'a call alice starts muted',
		video: false,
		startMuted: true,
		established: {
			alice: {
				directions: 'audio sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: ['local offer sendrecv', 'remote answer sendrecv'],
			},
			bob: {
				directions: 'audio sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: ['remote offer sendrecv', 'local answer sendrecv'],
			},
		},
		// The microphone alice handed over was muted already. The call leaves
		// it off and says that she is muted.
		inspect: {
			what: 'the call comes up muted',
			expression: ALICE_AUDIO,
			expected: '{"muted":true,"enabled":false}',
		},
		steps: [
			{
				click: 'aliceUnmute',
				alice: {
					directions: 'audio sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: ['unmuted (audio)'],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: [],
				},
				// Unmuting is what opens the microphone.
				inspect: {
					what: 'the microphone is open once alice unmutes',
					expression: ALICE_AUDIO,
					expected: '{"muted":false,"enabled":true}',
				},
			},
		],
	},

	// The application owns the peer connection, so it picks the codecs itself.
	// Nothing in the library stands between it and `setCodecPreferences()`.
	// Both sides here ask for PCMU first, in the 'sdp:creating' event of
	// their handler.
	{
		title: 'codecs the application asks for',
		video: false,
		pcmuFirst: true,
		established: {
			alice: {
				directions: 'audio sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: ['local offer sendrecv', 'remote answer sendrecv'],
			},
			bob: {
				directions: 'audio sendrecv/sendrecv',
				sending: 'flowing',
				receiving: 'flowing',
				log: ['remote offer sendrecv', 'local answer sendrecv'],
			},
		},
		// The first offer and the first answer, so the call starts on PCMU.
		inspect: {
			what: 'the call comes up on PCMU',
			expression: FIRST_CODEC,
			expected: '{"alice":"PCMU/8000","bob":"PCMU/8000"}',
		},
		steps: [
			{
				// Every later SDP is reported too, so the choice holds.
				click: 'aliceRenegotiate',
				alice: {
					directions: 'audio sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: ['local offer sendrecv', 'remote answer sendrecv'],
				},
				bob: {
					directions: 'audio sendrecv/sendrecv',
					sending: 'flowing',
					receiving: 'flowing',
					log: ['remote offer sendrecv', 'local answer sendrecv'],
				},
				inspect: {
					what: 'the re-offer and its answer stay on PCMU',
					expression: FIRST_CODEC,
					expected: '{"alice":"PCMU/8000","bob":"PCMU/8000"}',
				},
			},
		],
	},

	// Both sides hold in the same turn, so each answers the re-offer of the
	// other with a 491 Request Pending. RFC 3261 section 14.1: each waits and
	// offers again, and the call carries on.
	{
		title: 'both sides hold at once',
		video: false,
		steps: [
			{
				click: 'glare',
				// The side that owns the Call-ID waits up to four seconds
				// before offering again, so this step is given longer.
				patience: 12000,
				// Where the two of them end up. In which order they get there
				// is not fixed: it depends on whether both offers crossed or
				// only one of them did, so the logs are left out here.
				alice: {
					directions: 'audio sendonly/inactive',
					sending: 'idle',
					receiving: 'idle',
				},
				bob: {
					directions: 'audio sendonly/inactive',
					sending: 'idle',
					receiving: 'idle',
				},
				// Each side is on hold and the call carries on. Whether a side
				// also knows that the other holds depends on the race: an
				// offer refused with a 491 never reaches it, and an answer
				// alone never reports a hold.
				inspect: {
					what: 'both sides are on hold, and the call carries on',
					expression: `
						const state = name => ({
							held: window.sessions[name].isOnHold().local,
							ended: window.sessions[name].isEnded(),
						});

						return JSON.stringify({ alice: state('alice'), bob: state('bob') });
					`,
					expected:
						'{"alice":{"held":true,"ended":false},' +
						'"bob":{"held":true,"ended":false}}',
				},
			},
		],
	},
];

const server = await serve();

const page = await open(server.url, {
	headless: !process.argv.includes('--watch'),
}).catch(error => {
	server.stop();

	throw error;
});

// The server and the browser are child processes. An abort must stop them.
// `process.exit()` runs the handler below, so the signals call it.
process.on('exit', () => {
	page.kill();
	server.stop();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => process.exit(130));
}

const failures = [];

/** Same value with sorted keys, so that two can be compared. */
function stable(value) {
	if (Array.isArray(value)) {
		return value.map(stable);
	}

	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map(key => [key, stable(value[key])])
		);
	}

	return value;
}

const alike = (one, other) =>
	JSON.stringify(stable(one)) === JSON.stringify(stable(other));

/**
 * The fields of the state a step names. What it leaves out is not checked,
 * which is how a step says that something is not of its business: the glare
 * one cares where the two sides end up, not in which order they got there.
 */
const named = (got, expected) =>
	expected && typeof expected === 'object' && got && typeof got === 'object'
		? Object.fromEntries(Object.keys(expected).map(key => [key, got[key]]))
		: got;

/**
 * One transceiver. When the negotiated direction is the same as the one we
 * asked for, print it once. The two are only printed together when they
 * differ. That is what hold does.
 */
function transceiver({ asked, settled }) {
	if (asked === settled) {
		return asked;
	}

	// The page writes this when there is no `currentDirection` yet.
	return settled === '-'
		? `${asked} (not negotiated yet)`
		: `${asked} (settled ${settled})`;
}

/**
 * The media of a side. The kinds are joined while they agree, which is
 * almost always, to say it only once.
 */
function media(directions) {
	const transceivers = [...directions.matchAll(/(\w+) (\S+)\/(\S+)/g)].map(
		([, kind, asked, settled]) => ({ kind, asked, settled })
	);

	const [first] = transceivers;

	if (!first) {
		return '(no media)';
	}

	const agree = transceivers.every(
		one => one.asked === first.asked && one.settled === first.settled
	);

	return agree
		? `${transceivers.map(one => one.kind).join('+')} ${transceiver(first)}`
		: transceivers.map(one => `${one.kind} ${transceiver(one)}`).join(', ');
}

/**
 * One log line, shortened. Say who sent it, and say the direction once
 * instead of once per media line.
 */
function reported(line) {
	const match = /^(local|remote) (offer|answer) (.+)$/.exec(line);

	if (!match) {
		return line;
	}

	const [, originator, type, directions] = match;
	const each = directions.split(' ');
	const same = each.every(one => one === each[0]);

	return `${originator === 'local' ? 'sent' : 'got'} ${type} ${
		same ? each[0] : directions
	}`;
}

/** The state of a side, in two lines for a human. */
function describe(state) {
	if (typeof state !== 'object' || state === null) {
		return [String(state)];
	}

	const flow =
		state.sending === state.receiving
			? `${state.sending} both ways`
			: `sending ${state.sending}, receiving ${state.receiving}`;

	return [
		`${media(state.directions)}   ${flow}`,
		state.log.length > 0
			? state.log.map(reported).join(' · ')
			: '(reported nothing)',
	];
}

/**
 * Compare two values. A check that passes prints what it saw, so a green run
 * can be read. A check that fails prints only the fields that differ.
 */
function compare(what, got, expected) {
	const parts =
		got && expected && typeof got === 'object' && typeof expected === 'object'
			? Object.keys(expected).filter(key => !alike(got[key], expected[key]))
			: [];

	const same = parts.length === 0 && alike(named(got, expected), expected);
	// Measured without the colour codes. They take no space on screen.
	const width = `    ${PASS} ${what.padEnd(5)}`.length;
	const label = `    ${
		same ? paint(32, PASS) : paint(31, FAIL)
	} ${what.padEnd(5)}`;

	if (same) {
		const [first, ...rest] = describe(got);

		log(`${label}  ${first}`);

		for (const line of rest) {
			log(`${' '.repeat(width)}  ${line}`);
		}

		return;
	}

	log(label);
	failures.push({ what, got, expected });

	if (parts.length === 0) {
		log(`         expected ${JSON.stringify(expected)}`);
		log(`         got      ${JSON.stringify(got)}`);

		return;
	}

	for (const key of parts) {
		log(`         ${key}: expected ${JSON.stringify(expected[key])}`);
		log(
			`         ${' '.repeat(key.length)}  got      ${JSON.stringify(got[key])}`
		);
	}
}

const click = id =>
	page.evaluate(`document.getElementById(${JSON.stringify(id)}).click();`);

const value = id =>
	page.evaluate(`return document.getElementById(${JSON.stringify(id)}).value;`);

async function tick(id, on) {
	await page.evaluate(`
		const box = document.getElementById(${JSON.stringify(id)});

		if (box.checked !== ${on}) {
			box.click();
		}
	`);
}

/** The state of a side, as the page shows it. */
async function readouts(name) {
	const [directions, receiving, sending] = await Promise.all([
		value(`${name}Directions`),
		value(`${name}Receiving`),
		value(`${name}Sending`),
	]);

	const rate = text => {
		const match = /(-?\d+) kB\/s/.exec(text);

		return match && Number(match[1]) > 0 ? 'flowing' : 'idle';
	};

	return {
		directions: directions.replace(/\s+/g, ' ').trim(),
		receiving: rate(receiving),
		sending: rate(sending),
	};
}

async function logLines(name) {
	const box = await value(`${name}Log`);

	return box.split('\n').filter(line => REPORTED.test(line));
}

async function snapshot(seen) {
	const state = {};

	for (const name of SIDES) {
		const lines = await logLines(name);

		state[name] = {
			...(await readouts(name)),
			log: lines.slice(seen[name]),
		};
	}

	return state;
}

/**
 * The state of both sides once it is what is expected of them, or once the
 * wait is over. The lines it reports are not reported again.
 *
 * @param seen - How many lines of each side have been reported already.
 * @param expected - The state each side should reach.
 */
async function reached(seen, expected, patience = SETTLE_MAX) {
	const until = Date.now() + patience;

	// Until a whole sample has been counted, the readouts still say what the
	// page saw before the step.
	await delay(SETTLE_MIN);

	let state = await snapshot(seen);

	while (
		Date.now() < until &&
		!SIDES.every(
			name =>
				!expected[name] ||
				alike(named(state[name], expected[name]), expected[name])
		)
	) {
		await delay(POLL);

		state = await snapshot(seen);
	}

	for (const name of SIDES) {
		seen[name] += state[name].log.length;
	}

	return state;
}

/** Read something out of the page, if the scenario or the step asks for it. */
async function inspect({ inspect: wanted }) {
	if (!wanted) {
		return;
	}

	compare(wanted.what, await page.evaluate(wanted.expression), wanted.expected);
}

/** Reload the page and set up a call between the two sides. */
async function establish({
	video = true,
	useUpdate = false,
	startMuted = false,
	pcmuFirst = false,
}) {
	await page.reload();

	// They are read when the media is captured, when the handler is built
	// and when a re-offer is sent, so set them first.
	await tick('video', video);
	await tick('useUpdate', useUpdate);
	await tick('aliceStartMuted', startMuted);
	await tick('alicePcmuFirst', pcmuFirst);
	await tick('bobPcmuFirst', pcmuFirst);

	await click('start');
	await page.waitFor('the media', 'window.mediaStream');

	await click('aliceCall');
	await page.waitFor('the call to arrive', 'window.sessions.bob');

	await click('bobAnswer');
	await page.waitFor(
		'the call to be up',
		`window.sessions.alice.isEstablished() &&
			window.sessions.bob.isEstablished()`
	);
}

log(`
 Each scenario puts a fresh call up, clicks through it, and checks what both
 sides are left doing. Every step reads like this:

   aliceHold
     ok   bob   audio+video sendrecv (settled recvonly)   idle both ways
                got offer sendonly · hold (remote) · sent answer recvonly

 First comes the button that was clicked, then a line per side.

 The first line of a side is its media. Here bob asked both of its
 transceivers for sendrecv and the two sides settled on recvonly, which is
 what the bracket says. A direction is named once where the two agree, so a
 bracket is always the interesting part. The rates behind "idle" and
 "flowing" are counted from the bytes on the wire, so idle means the media
 really stopped rather than that it was asked to.

 The second line is what the side reported, in the order it happened: its
 events, and each SDP with the direction it carried. "sent" is one we
 offered or answered with, "got" is one that arrived.
`);

try {
	for (const scenario of SCENARIOS) {
		log(`\n${scenario.title}`);

		await establish(scenario);

		const seen = { alice: 0, bob: 0 };
		const started = await reached(seen, scenario.established ?? {});

		if (scenario.established) {
			log('  the call is up');

			for (const name of SIDES) {
				compare(name, started[name], scenario.established[name]);
			}
		}

		await inspect(scenario);

		for (const step of scenario.steps) {
			log(`  ${step.click}`);

			await click(step.click);

			const state = await reached(seen, step, step.patience);

			for (const name of SIDES) {
				compare(name, state[name], step[name]);
			}

			await inspect(step);
		}
	}
} finally {
	// The result of the run matters more than a clean exit.
	await page
		.close()
		.catch(error => log(`\ncould not close the browser: ${error}`));
	server.stop();
}

if (failures.length > 0) {
	const many = failures.length === 1 ? 'check' : 'checks';

	log(paint(31, `\n${FAIL} ${failures.length} ${many} failed`));
	process.exitCode = 1;
} else {
	log(paint(32, `\n${PASS} every check passed`));
}

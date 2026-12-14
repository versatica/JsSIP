import typedocConfig from './typedoc.config.mjs';

/**
 * Configuration for Knip, which reports unused files, dependencies and
 * exports.
 *
 * NOTE: The entry points are the modules whose exports an application can
 * reach. Most of them are taken from `typedoc.config.mjs`, so that the two
 * lists cannot drift: a module that is documented is a module whose exports
 * are public, and Knip does not report the exports of an entry point.
 *
 * NOTE: `src/JsSIP.ts` and `npm-scripts.mjs` are not listed, since Knip
 * already takes them from `main` and `scripts` in `package.json`.
 *
 * NOTE: `project` is narrowed to the sources and the configuration files, so
 * that whatever a working copy happens to carry outside them is not reported
 * as an unused file.
 */

/** @type {import('knip').KnipConfig} */
const config = {
	$schema: 'https://unpkg.com/knip@6/schema.json',
	project: ['src/**/*.ts', '*.mjs'],
	entry: [
		...typedocConfig.entryPoints,
		// Public, but not documented yet, so not in the list above. Each one
		// goes away from here as it is added there.
		'src/RTCSession.ts',
		'src/RTCSession/DTMF.ts',
		'src/RTCSession/Info.ts',
		'src/RTCSession/ReferSubscriber.ts',
	],
	ignoreDependencies: [
		// Imported as `events`, which Knip takes as the Node.js built-in module,
		// but bundlers for the browser resolve it to this npm package.
		'events',
		// Run as binaries by `npm-scripts.mjs` rather than imported, from inside
		// the command strings it builds, which Knip does not read.
		'cpx',
		'open-cli',
		'pegjs',
	],
	typescript: {
		config: ['tsconfig.json', 'tsconfig.build.json', 'tsconfig.eslint.json'],
	},
	jest: {
		config: ['jest.config.mjs'],
		entry: ['src/test/**/*.ts'],
	},
};

export default config;

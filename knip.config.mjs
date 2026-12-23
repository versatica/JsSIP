/**
 * Configuration for Knip. It reports unused files, dependencies and exports.
 *
 * NOTE: No entry points are listed. Knip takes them from the `exports` of
 * `package.json`, so from what an application can import, and it does not
 * report the exports of an entry point.
 *
 * NOTE: `project` is only the sources and the configuration files, so that
 * whatever a working copy happens to carry outside them is not reported as
 * an unused file.
 */

/** @type {import('knip').KnipConfig} */
const config = {
	$schema: 'https://unpkg.com/knip@6/schema.json',
	project: ['src/**/*.ts', '*.mjs'],
	// NOTE: The `peggy` binary reads it through the `-c` option of the
	// `grammar` task. Nothing imports it.
	ignore: ['peggy.config.mjs'],
	ignoreDependencies: [
		// Imported as `events`. Knip reads that as the Node.js built-in
		// module, but bundlers for the browser resolve it to this npm
		// package.
		'events',
		// Run as binaries by `npm-scripts.mjs` and never imported. They are
		// named inside the command strings it builds, and Knip does not read
		// those.
		'cpx',
		'open-cli',
		'peggy',
	],
	typescript: {
		config: ['tsconfig.json', 'tsconfig.build.json'],
	},
	jest: {
		config: ['jest.config.mjs'],
		entry: ['src/test/**/*.ts'],
	},
};

export default config;

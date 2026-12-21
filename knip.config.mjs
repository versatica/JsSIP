/**
 * Configuration for Knip, which reports unused files, dependencies and
 * exports.
 *
 * NOTE: No entry points are listed. Knip takes them from the `exports` of
 * `package.json`, which is what an application can import, and does not
 * report the exports of an entry point. That is also why the deprecated
 * `./lib/x` entries name each public module rather than being a `./lib/*`
 * pattern: the pattern would make every internal module an entry point, and
 * nothing would ever be reported as unused again.
 *
 * NOTE: `project` is narrowed to the sources and the configuration files, so
 * that whatever a working copy happens to carry outside them is not reported
 * as an unused file.
 */

/** @type {import('knip').KnipConfig} */
const config = {
	$schema: 'https://unpkg.com/knip@6/schema.json',
	project: ['src/**/*.ts', '*.mjs'],
	// NOTE: The `peggy` binary reads it through the `-c` option of the
	// `grammar` task. Nothing imports it.
	ignore: ['peggy.config.mjs'],
	ignoreDependencies: [
		// Imported as `events`, which Knip takes as the Node.js built-in module,
		// but bundlers for the browser resolve it to this npm package.
		'events',
		// Run as binaries by `npm-scripts.mjs` rather than imported, from inside
		// the command strings it builds, which Knip does not read.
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

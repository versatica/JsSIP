// Type checks the example, bundles it out of src/ rather than out of lib/, so
// that an edit to the sources is one reload away, and serves this directory.
//
// Run it with `npm run call` from examples/.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));

execFileSync('npx', ['tsc', '-p', path.join(here, 'tsconfig.json')], {
	stdio: 'inherit',
});

const context = await esbuild.context({
	entryPoints: [path.join(here, 'main.ts')],
	outdir: path.join(here, 'dist'),
	bundle: true,
	format: 'esm',
	sourcemap: 'inline',
	platform: 'browser',
	target: ['es2022'],
	logLevel: 'info',
});

await context.watch();

const { hosts, port } = await context.serve({
	servedir: here,
	host: '127.0.0.1',
});

log(`\n  http://${hosts[0]}:${port}\n`);
log(
	'  For media that is the same every run, open it in a browser started\n' +
		'  with --use-fake-device-for-media-stream.\n'
);

function log(...args) {
	// eslint-disable-next-line no-console
	console.log(...args);
}

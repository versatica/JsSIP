import { execSync } from 'child_process';
import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import process from 'process';
import pkg from './package.json' with { type: 'json' };

const task = process.argv.slice(2).join(' ');
const taskArgs = process.argv.slice(3).join(' ');

// Paths for ESLint to check. Converted to string for convenience.
const ESLINT_PATHS = [
	'eslint.config.mjs',
	'jest.config.mjs',
	'knip.config.mjs',
	'npm-scripts.mjs',
	'src',
].join(' ');

// NOTE: What ESLint leaves out is declared in `eslint.config.mjs`, rather
// than passed here as `--ignore-pattern`, so that the editor leaves it out
// too.

// Paths for Prettier to check/write. Converted to string for convenience.
// NOTE: Prettier ignores paths in .gitignore and .prettierignore, the latter
// holding the generated `src/Grammar.js`.
const PRETTIER_PATHS = [
	'.github',
	'*.md',
	'eslint.config.mjs',
	'jest.config.mjs',
	'knip.config.mjs',
	'npm-scripts.mjs',
	'package.json',
	'src',
	'tsconfig*.json',
	'typedoc.config.mjs',
].join(' ');

logInfo(`running task "${task}"`);
logInfo(taskArgs ? `[args:"${taskArgs}"]` : '');

void run();

async function run() {
	switch (task) {
		// As per the NPM documentation, the `prepare` script runs when the
		// package is installed from a git URL and when `npm install` is run in
		// this directory, but not when it is installed from the registry, which
		// already carries lib/. So this is what builds the library for a git
		// install, and why `npm-scripts.mjs` is in the `files` list.
		case 'prepare': {
			buildTypescript({ force: false });

			break;
		}

		case 'grammar': {
			grammar();

			break;
		}

		case 'lint': {
			lint();

			break;
		}

		case 'lint:fix': {
			lint(true);

			break;
		}

		case 'format': {
			format();

			break;
		}

		case 'test': {
			test();

			break;
		}

		case 'coverage': {
			coverage();

			break;
		}

		case 'build': {
			buildTypescript();
			await build(true /* minify */);
			await build(false /* minify */);

			break;
		}

		case 'typescript:build': {
			buildTypescript({ force: true });

			break;
		}

		case 'typescript:watch': {
			watchTypescript();

			break;
		}

		case 'publish:dry-run': {
			publishDryRun();

			break;
		}

		case 'release:check': {
			checkRelease();

			break;
		}

		case 'release': {
			checkRelease();
			executeCmd(`git commit -am '${pkg.version}'`);
			executeCmd(`git tag -a ${pkg.version} -m '${pkg.version}'`);
			executeCmd('git push origin master && git push origin --tags');
			executeCmd('npm publish');

			logInfo('update tryit-jssip and JsSIP website');

			break;
		}

		case 'docs': {
			generateDocs();

			break;
		}

		case 'docs:watch': {
			generateDocs();

			executeCmd('open-cli docs/index.html');
			executeCmd('typedoc --watch');

			break;
		}

		case 'docs:check': {
			checkDocs();

			break;
		}

		default: {
			throw new TypeError(`unknown task "${task}"`);
		}
	}
}

function lint(fix = false) {
	logInfo(`lint() [fix:${fix}]`);

	// Ensure there are no rules that are unnecessary or conflict with Prettier
	// rules.
	executeCmd('eslint-config-prettier eslint.config.mjs');

	executeCmd(
		`eslint -c eslint.config.mjs --max-warnings 0 ${fix ? '--fix' : ''} ${ESLINT_PATHS}`
	);

	executeCmd(`prettier ${fix ? '--write' : '--check'} ${PRETTIER_PATHS}`);

	// Report unused files, dependencies and exports.
	executeCmd('knip --config knip.config.mjs --treat-config-hints-as-errors');
}

function format() {
	logInfo('format()');

	executeCmd(`prettier --write ${PRETTIER_PATHS}`);
}

function test() {
	logInfo('test()');

	// NOTE: ts-jest does not type check (`isolatedModules`), so do it here.
	executeCmd('tsc --noEmit');

	executeCmd(`jest --silent false --detectOpenHandles ${taskArgs}`);
}

function coverage() {
	logInfo('coverage()');

	executeCmd(`jest --coverage ${taskArgs}`);
	executeCmd('open-cli coverage/lcov-report/index.html');
}

function grammar() {
	logInfo('grammar()');

	const local_pegjs = path.resolve('./node_modules/.bin/pegjs');
	const Grammar_pegjs = path.resolve('src/Grammar.pegjs');
	const Grammar_js = path.resolve('src/Grammar.js');

	logInfo('compiling Grammar.pegjs into Grammar.js...');

	executeCmd(`${local_pegjs} ${Grammar_pegjs} ${Grammar_js}`);

	logInfo('grammar compiled');

	// Modify the generated Grammar.js file with custom changes.
	logInfo('applying custom changes to Grammar.js...');

	const current_grammar = fs.readFileSync('src/Grammar.js').toString();
	let modified_grammar = current_grammar.replace(
		/throw new this\.SyntaxError\(([\s\S]*?)\);([\s\S]*?)}([\s\S]*?)return result;/,
		'new this.SyntaxError($1);\n        return -1;$2}$3return data;'
	);

	modified_grammar = modified_grammar.replace(/\s+$/gm, '');
	fs.writeFileSync('src/Grammar.js', modified_grammar);

	logInfo('grammar done');
}

// Build sources into a file for publishing.
async function build(minify = true) {
	const entry = path.resolve('lib/JsSIP.js');
	const outfile = path.resolve('./dist', `jssip${minify ? '.min' : ''}.js`);
	const banner = `
 /*
  * JsSIP ${pkg.version}
  * ${pkg.description}
  * Copyright: 2012-${new Date().getFullYear()} ${pkg.contributors.join(' ')}
  * Homepage: ${pkg.homepage}
  * License: ${pkg.license}
  */`;

	await esbuild.build({
		entryPoints: [entry],
		outfile,
		bundle: true,
		minify,
		sourcemap: false,
		// https://esbuild.github.io/api/#global-name.
		format: 'iife',
		globalName: 'JsSIP',
		platform: 'browser',
		target: ['es2015'],
		// Make the generated output a single line.
		supported: {
			'template-literal': false,
		},
		// Add banner.
		banner: {
			js: banner,
		},
	});
}

/**
 * Everything `release` does before the first step that cannot be undone, so
 * that a release can be rehearsed.
 */
function checkRelease() {
	logInfo('checkRelease()');

	lint();
	test();
	buildTypescript();
	publishDryRun();
}

/**
 * Assembles the tarball exactly as a publish would and reports what it holds,
 * which is what validates the `files` list in `package.json`.
 *
 * NOTE: `npm pack --dry-run` rather than `npm publish --dry-run`, since the
 * latter contacts the registry and fails whenever the version in
 * `package.json` is already published, which is the usual state between
 * releases.
 */
function publishDryRun() {
	logInfo('publishDryRun()');

	executeCmd('npm pack --dry-run');
}

function watchTypescript() {
	logInfo('watchTypescript()');

	deleteLib();

	executeCmd(`tsc --watch -p tsconfig.build.json ${taskArgs}`);
}

function buildTypescript({ force = true } = {}) {
	logInfo(`buildTypescript() [force:${force}]`);

	if (!force && fs.existsSync('lib')) {
		logInfo('lib/ is already there, skipping');

		return;
	}

	deleteLib();

	// Type check everything, tests included, without generating anything.
	executeCmd('tsc --noEmit');

	// Generate .js CommonJS files in lib/.
	// NOTE: tsconfig.build.json excludes the tests, so they don't end in lib/.
	executeCmd(`tsc -p tsconfig.build.json ${taskArgs}`);

	// Copy manual .d.ts files to lib/ until code is moved to TS and declaration files
	// are automatically created.
	executeCmd("cpx 'src/**/**.d.ts' lib/");

	replacePlaceholders();
}

/**
 * Writes what `package.json` holds into the built output, in place of the
 * placeholders `src/JsSIP.ts` declares. This is what keeps the library from
 * having to read the manifest at run time, which neither an ES module nor a
 * bundle can do as easily as CommonJS can.
 */
function replacePlaceholders() {
	logInfo('replacePlaceholders()');

	const values = {
		__JSSIP_NAME__: pkg.title,
		__JSSIP_VERSION__: pkg.version,
	};

	const replaced = new Set();

	const files = fs.readdirSync('lib', {
		withFileTypes: true,
		recursive: true,
	});

	for (const file of files) {
		if (!file.isFile()) {
			continue;
		}

		// NOTE: dirent.parentPath is only available in Node >= 20.
		const filePath = path.join(file.parentPath ?? 'lib', file.name);
		const text = fs.readFileSync(filePath, { encoding: 'utf8' });

		let result = text;

		for (const [placeholder, value] of Object.entries(values)) {
			if (result.includes(placeholder)) {
				replaced.add(placeholder);
				result = result.split(placeholder).join(value);
			}
		}

		if (result !== text) {
			fs.writeFileSync(filePath, result, { encoding: 'utf8' });
		}
	}

	// A placeholder nothing carries means it was renamed in the sources, and
	// the built library would ship the literal text in place of the value.
	for (const placeholder of Object.keys(values)) {
		if (!replaced.has(placeholder)) {
			logError(`replacePlaceholders() | no built file carries ${placeholder}`);

			exitWithError();
		}
	}
}

function deleteLib() {
	if (!fs.existsSync('lib')) {
		return;
	}

	logInfo('deleteLib()');

	fs.rmSync('lib', { recursive: true, force: true });
}

function generateDocs() {
	logInfo('generateDocs()');

	executeCmd('typedoc');
}

function checkDocs() {
	logInfo('checkDocs()');

	executeCmd('typedoc --emit none');
}

function executeCmd(command) {
	logInfo(`executeCmd(): ${command}`);

	try {
		execSync(command, { stdio: ['ignore', process.stdout, process.stderr] });
	} catch (error) {
		logError(`executeCmd() failed, exiting: ${error}`);

		exitWithError();
	}
}

function logInfo(...args) {
	// eslint-disable-next-line no-console
	console.log(`npm-scripts.mjs \x1b[36m[INFO] [${task}]\x1b[0m`, ...args);
}

function logError(...args) {
	// eslint-disable-next-line no-console
	console.error(`npm-scripts.mjs \x1b[31m[ERROR] [${task}]\x1b[0m`, ...args);
}

function exitWithError() {
	process.exit(1);
}

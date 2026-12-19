import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import process from 'process';
import pkg from './package.json' with { type: 'json' };

const task = process.argv[2];
const taskArgs = process.argv.slice(3).join(' ');

// Branch a release is made from.
const MAIN_BRANCH = 'master';
// The sources are an ES module, so Jest needs its ESM support, which is
// still behind a flag. Node 24.9 makes it unnecessary.
const JEST_ENV = { NODE_OPTIONS: '--experimental-vm-modules' };

// Where `release:notes` writes what the GitHub release is announced with.
// NOTE: `.cache/` is gitignored.
const RELEASE_NOTES_PATH = '.cache/release-notes.md';

// Paths for ESLint to check. Converted to string for convenience.
const ESLINT_PATHS = [
	'eslint.config.mjs',
	'examples',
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
// holding the generated `src/GrammarParser.js`.
const PRETTIER_PATHS = [
	'.github',
	'*.md',
	'eslint.config.mjs',
	'examples',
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
			await lint();

			break;
		}

		case 'lint:fix': {
			await lint(true);

			break;
		}

		case 'format': {
			format();

			break;
		}

		case 'test': {
			test({ args: taskArgs });

			break;
		}

		case 'coverage': {
			coverage({ args: taskArgs });

			break;
		}

		case 'build': {
			buildTypescript();
			await build(true /* minify */);
			await build(false /* minify */);

			break;
		}

		case 'typescript:build': {
			buildTypescript({ force: true, args: taskArgs });

			break;
		}

		case 'typescript:watch': {
			watchTypescript({ args: taskArgs });

			break;
		}

		case 'publish:dry-run': {
			publishDryRun();

			break;
		}

		// NPM runs `prepublishOnly` on `npm publish` alone, and not on
		// `npm pack`, `npm install` or `npm ci`. It is what keeps the package
		// from being published by hand.
		case 'prepublishOnly': {
			prepublishOnly();

			break;
		}

		case 'release:check': {
			await checkRelease();

			break;
		}

		case 'release:notes': {
			writeReleaseNotes(taskArgs.trim());

			break;
		}

		case 'release': {
			await release(taskArgs.trim());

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

async function lint(fix = false) {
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

	await checkPublicModules();
}

/**
 * The public modules are named twice: by the `exports` of `package.json`,
 * which is what an application imports, and by the entry points of
 * `typedoc.config.mjs`, which is what gets documented. This is what keeps the
 * two from drifting.
 */
async function checkPublicModules() {
	logInfo('checkPublicModules()');

	const { default: typedocConfig } = await import('./typedoc.config.mjs');

	const documented = [...typedocConfig.entryPoints].sort();
	const exported = Object.keys(pkg.exports)
		// Neither the entry point nor the manifest is a module of its own.
		.filter(entry => entry !== '.' && entry !== './package.json')
		.map(entry => `src/${entry.replace('./', '')}.ts`)
		.sort();

	if (JSON.stringify(documented) !== JSON.stringify(exported)) {
		logError(
			'checkPublicModules() | the entry points of typedoc.config.mjs and ' +
				`the exports of package.json name different modules:\n` +
				`  documented: ${documented.join(' ')}\n` +
				`  exported:   ${exported.join(' ')}`
		);

		exitWithError();
	}
}

function format() {
	logInfo('format()');

	executeCmd(`prettier --write ${PRETTIER_PATHS}`);
}

// NOTE: Whatever a task takes for itself is passed here on purpose, rather
// than read off `taskArgs`, so that the argument of a task such as `release`
// does not reach the commands it runs.
function test({ args = '' } = {}) {
	logInfo('test()');

	// NOTE: ts-jest does not type check (`isolatedModules`), so do it here.
	executeCmd('tsc --noEmit');

	executeCmd(`jest --silent false --detectOpenHandles ${args}`, {
		env: JEST_ENV,
	});
}

function coverage({ args = '' } = {}) {
	logInfo('coverage()');

	executeCmd(`jest --coverage ${args}`, { env: JEST_ENV });
	executeCmd('open-cli coverage/lcov-report/index.html');
}

function grammar() {
	logInfo('grammar()');

	executeCmd(
		"peggy --allowed-start-rules '*' --format es -o src/GrammarParser.js src/Grammar.peggy"
	);

	logInfo('grammar done');
}

// Build sources into a file for publishing.
// NOTE: `esbuild` is imported here rather than at the top, so that a task
// that does not bundle anything runs without the dependencies installed,
// which is what `release:notes` does in GitHub Actions.
async function build(minify = true) {
	const esbuild = (await import('esbuild')).default;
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
 * Takes the given version through everything that happens here: the checks,
 * the version bump, the CHANGELOG heading and the tag.
 *
 * Publishing is not part of it. The pushed tag triggers the
 * `jssip-npm-publish` workflow, which creates the GitHub release and
 * publishes to NPM from GitHub Actions.
 */
async function release(version) {
	logInfo(`release() [version:${version}]`);

	if (!/^\d+\.\d+\.\d+$/.test(version)) {
		logError(
			`release() | a SEMVER 'x.y.z' argument is required, but got '${version}'`
		);

		exitWithError();
	}

	const branch = captureCmd('git rev-parse --abbrev-ref HEAD');

	if (branch !== MAIN_BRANCH) {
		logError(
			`release() | must be on '${MAIN_BRANCH}' branch, but it is on '${branch}' branch`
		);

		exitWithError();
	}

	checkGitClean();

	// The notes the GitHub release is announced with come from the CHANGELOG,
	// so it has to carry something before anything else runs.
	const notes = releaseNotes('NEXT');

	await checkRelease();

	// Name the entries after the version they go out in, and leave an empty
	// `### NEXT` for whatever comes after it.
	fs.writeFileSync(
		'CHANGELOG.md',
		fs
			.readFileSync('CHANGELOG.md', { encoding: 'utf8' })
			.replace('### NEXT\n', `### NEXT\n\n### ${version}\n`),
		{ encoding: 'utf8' }
	);

	logInfo(`release() | the GitHub release will say:\n\n${notes}`);

	// Bump the version in package.json and package-lock.json.
	executeCmd(`npm version ${version} --no-git-tag-version`);

	// NOTE: The version the built library carries is written by
	// `replacePlaceholders()` at build time, and lib/ is gitignored, so there
	// is nothing else to bump here.

	executeCmd(`git commit -am '${version}'`);
	executeCmd(`git tag -a ${version} -m '${version}'`);
	executeCmd(`git push origin ${MAIN_BRANCH}`);
	executeCmd(`git push origin '${version}'`);

	logInfo('release() | the jssip-npm-publish workflow takes it from here');
}

/**
 * The CHANGELOG entries collected under the given heading, which is `NEXT`
 * until the release renames it to the version.
 */
function releaseNotes(name) {
	const changelog = fs.readFileSync('CHANGELOG.md', { encoding: 'utf8' });
	const heading = `### ${name}`;

	if (!changelog.includes(`${heading}\n`)) {
		logError(`releaseNotes() | CHANGELOG.md carries no '${heading}'`);

		exitWithError();
	}

	const notes = changelog
		.slice(changelog.indexOf(`${heading}\n`) + heading.length)
		.split('\n### ')[0]
		.trim();

	if (!notes) {
		logError(`releaseNotes() | '${heading}' in CHANGELOG.md holds no entry`);

		exitWithError();
	}

	return notes;
}

/**
 * Writes the notes where the `jssip-npm-publish` workflow reads them from.
 */
function writeReleaseNotes(version) {
	logInfo(`writeReleaseNotes() [version:${version}]`);

	if (!version) {
		logError(
			"writeReleaseNotes() | a version argument is required, as in 'npm run release:notes 3.15.0'"
		);

		exitWithError();
	}

	fs.mkdirSync(path.dirname(RELEASE_NOTES_PATH), { recursive: true });
	fs.writeFileSync(RELEASE_NOTES_PATH, `${releaseNotes(version)}\n`, {
		encoding: 'utf8',
	});

	logInfo(`writeReleaseNotes() | written to ${RELEASE_NOTES_PATH}`);
}

/**
 * Refuses a publish from anywhere other than GitHub Actions, where the
 * `jssip-npm-publish` workflow does it through OIDC trusted publishing.
 */
function prepublishOnly() {
	logInfo('prepublishOnly()');

	if (process.env.GITHUB_ACTIONS !== 'true') {
		logError(
			"prepublishOnly() | refusing to 'npm publish' outside of GitHub Actions: JsSIP is published by the jssip-npm-publish workflow, which `npm run release x.y.z` triggers"
		);

		exitWithError();
	}
}

function checkGitClean() {
	logInfo('checkGitClean()');

	const dirty = captureCmd('git status --porcelain');

	if (dirty) {
		logError(`checkGitClean() | the working tree is not clean:\n${dirty}`);

		exitWithError();
	}
}

/**
 * Everything `release` does before the first step that cannot be undone, so
 * that a release can be rehearsed.
 */
async function checkRelease() {
	logInfo('checkRelease()');

	await lint();
	test();
	buildTypescript();
	checkDocs();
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

function watchTypescript({ args = '' } = {}) {
	logInfo('watchTypescript()');

	deleteLib();

	executeCmd(`tsc --watch -p tsconfig.build.json ${args}`);
}

function buildTypescript({ force = true, args = '' } = {}) {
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
	executeCmd(`tsc -p tsconfig.build.json ${args}`);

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

/**
 * Runs the command and hands back what it wrote, rather than letting it
 * through to the terminal.
 */
function captureCmd(command) {
	logInfo(`captureCmd(): ${command}`);

	try {
		return execSync(command, { encoding: 'utf8' }).trim();
	} catch (error) {
		logError(`captureCmd() failed, exiting: ${error}`);

		exitWithError();
	}
}

function executeCmd(command, { env = {} } = {}) {
	logInfo(`executeCmd(): ${command}`);

	try {
		execSync(command, {
			stdio: ['ignore', process.stdout, process.stderr],
			env: { ...process.env, ...env },
		});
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

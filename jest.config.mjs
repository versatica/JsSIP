/** @type {import('jest').Config} */
const config = {
	verbose: true,
	testEnvironment: 'node',
	testRegex: 'src/test/(.*/)?test-.*\\.ts',
	// The sources are an ES module, so the tests run as one too. Jest needs
	// `--experimental-vm-modules`, and `npm-scripts.mjs` passes it.
	extensionsToTreatAsEsm: ['.ts'],
	// Every relative import points at a `.js` file. Jest is given the `.ts`
	// the name stands for.
	moduleNameMapper: {
		'^(\\.{1,2}/.*)\\.js$': '$1',
	},
	transform: {
		// NOTE: Since tsconfig.json has `isolatedModules: true`, ts-jest
		// transpiles each file on its own without type checking it, so a TS error
		// shows up here as a runtime error (if at all). We don't care since the
		// `test` task runs `tsc --noEmit` first.
		'^.+\\.ts$': [
			'ts-jest',
			{
				tsconfig: 'tsconfig.json',
				useESM: true,
			},
		],
	},
	coveragePathIgnorePatterns: ['src/Logger.ts', 'src/test'],
	cacheDirectory: '.cache/jest',
};

export default config;

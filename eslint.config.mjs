import { builtinModules } from 'node:module';
import eslint from '@eslint/js';
import importEslint from 'eslint-plugin-import-x';
import jestEslint from 'eslint-plugin-jest';
import prettierRecommendedEslint from 'eslint-plugin-prettier/recommended';
import simpleImportSortEslint from 'eslint-plugin-simple-import-sort';
import globals from 'globals';
import tsEslint from 'typescript-eslint';

const config = tsEslint.config(
	{
		languageOptions: {
			sourceType: 'module',
			globals: { ...globals.node, ...globals.jest },
		},
		linterOptions: {
			noInlineConfig: false,
			reportUnusedDisableDirectives: 'error',
		},
	},
	eslint.configs.recommended,
	prettierRecommendedEslint,
	{
		plugins: {
			'import-x': importEslint,
			'simple-import-sort': simpleImportSortEslint,
		},
		rules: {
			// A module is imported once, with `type` on the individual names that
			// are types, rather than through a second `import type` statement.
			//
			// NOTE: A module every one of whose names is a type keeps its
			// `import type` statement, which is what erases it at compile time.
			// That matters here, where `SIPMessage`, `UA` and `Transactions`
			// import one another.
			'import-x/no-duplicates': [2, { 'prefer-inline': true }],
			// Node.js builtins, then packages, then the relative imports, each
			// sorted alphabetically. They are printed as a single block, with no
			// blank line in it, since the rule only separates outer groups and all
			// three expressions below share one.
			'simple-import-sort/imports': [
				2,
				{
					groups: [['^node:', '^@?\\w', '^\\.'], ['^\\u0000']],
				},
			],
			// Fields are one block; methods stay separated. This is how rtp.js and
			// mediasoup-client are written.
			'lines-between-class-members': [
				2,
				{
					enforce: [
						{ blankLine: 'never', prev: 'field', next: 'field' },
						{ blankLine: 'always', prev: 'method', next: '*' },
						{ blankLine: 'always', prev: '*', next: 'method' },
					],
				},
			],
			'constructor-super': 2,
			curly: [2, 'all'],
			// Unfortunatelly `curly` does not apply to blocks in `switch` cases so
			// this is needed.
			'no-restricted-syntax': [
				2,
				{
					selector: 'SwitchCase > *.consequent[type!="BlockStatement"]',
					message: 'Switch cases without blocks are disallowed',
				},
			],
			'guard-for-in': 2,
			// Blank lines around the statements that branch or leave the flow, and
			// after a block or a run of declarations.
			//
			// NOTE: This replaces `newline-after-var` and `newline-before-return`,
			// both of which ESLint deprecated in favour of it. The last entry is
			// what `newline-after-var` allowed for: a run of declarations is not
			// broken up, only followed by a blank line.
			//
			// NOTE: The entries are applied in order and the later ones win, so
			// the exception has to come after the rule it excepts.
			'padding-line-between-statements': [
				2,
				{
					blankLine: 'always',
					prev: '*',
					next: ['return', 'break', 'continue', 'throw'],
				},
				{
					blankLine: 'always',
					prev: '*',
					next: ['if', 'for', 'while', 'do', 'switch', 'try'],
				},
				{ blankLine: 'always', prev: 'block-like', next: '*' },
				{ blankLine: 'always', prev: ['const', 'let', 'var'], next: '*' },
				{
					blankLine: 'any',
					prev: ['const', 'let', 'var'],
					next: ['const', 'let', 'var'],
				},
			],
			'no-alert': 2,
			'no-caller': 2,
			'no-case-declarations': 2,
			'no-catch-shadow': 2,
			'no-class-assign': 2,
			'no-console': 2,
			'no-const-assign': 2,
			'no-debugger': 2,
			'no-dupe-args': 2,
			'no-dupe-keys': 2,
			'no-duplicate-case': 2,
			'no-div-regex': 2,
			'no-empty': [2, { allowEmptyCatch: true }],
			'no-empty-pattern': 2,
			'no-eval': 2,
			'no-extend-native': 2,
			'no-ex-assign': 2,
			'no-extra-bind': 2,
			'no-extra-boolean-cast': 2,
			'no-extra-label': 2,
			'no-fallthrough': 2,
			'no-func-assign': 2,
			'no-global-assign': 2,
			'no-implicit-coercion': 2,
			'no-implicit-globals': 2,
			'no-inner-declarations': 2,
			'no-invalid-regexp': 2,
			'no-invalid-this': 2,
			'no-irregular-whitespace': 2,
			'no-lonely-if': 2,
			'no-multi-str': 2,
			'no-native-reassign': 2,
			'no-negated-in-lhs': 2,
			'no-new': 2,
			'no-new-func': 2,
			'no-new-wrappers': 2,
			'no-obj-calls': 2,
			'no-proto': 2,
			'no-prototype-builtins': 0,
			'no-redeclare': 2,
			'no-regex-spaces': 2,
			'no-restricted-imports': 2,
			'no-return-assign': 2,
			'no-self-assign': 2,
			'no-self-compare': 2,
			'no-sequences': 2,
			'no-shadow': 2,
			'no-shadow-restricted-names': 2,
			'no-sparse-arrays': 2,
			'no-this-before-super': 2,
			'no-throw-literal': 2,
			'no-undef': 2,
			'no-unmodified-loop-condition': 2,
			'no-unreachable': 2,
			'no-unused-vars': [
				2,
				{ vars: 'all', args: 'after-used', caughtErrors: 'none' },
			],
			'no-use-before-define': 0,
			'no-useless-call': 2,
			'no-useless-computed-key': 2,
			'no-useless-concat': 2,
			'no-useless-rename': 2,
			'no-var': 2,
			'object-curly-newline': 0,
			'prefer-const': 2,
			'prefer-rest-params': 2,
			'prefer-spread': 2,
			'prefer-template': 2,
			'spaced-comment': [2, 'always'],
			strict: 2,
			'valid-typeof': 2,
			yoda: 2,
		},
	},
	// NOTE: We need to apply this only to .ts source files (and not to .mjs
	// files).
	...tsEslint.configs.recommendedTypeChecked.map(item => ({
		...item,
		files: ['src/**/*.ts', 'examples/*/**/*.ts'],
	})),
	// NOTE: We need to apply this only to .ts source files (and not to .mjs
	// files).
	...tsEslint.configs.stylisticTypeChecked.map(item => ({
		...item,
		files: ['src/**/*.ts', 'examples/*/**/*.ts'],
	})),
	{
		name: '.ts source files',
		files: ['src/**/*.ts', 'examples/*/**/*.ts'],
		languageOptions: {
			parserOptions: {
				project: 'tsconfig.json',
			},
		},
		rules: {
			'@typescript-eslint/consistent-generic-constructors': [
				2,
				'type-annotation',
			],
			'@typescript-eslint/prefer-function-type': 0,
			'@typescript-eslint/dot-notation': 0,
			// `import X = require('./X')` is the only way to consume a module that
			// uses `export =` while `esModuleInterop` is disabled. Bare `require()`
			// calls remain forbidden.
			'@typescript-eslint/no-require-imports': [2, { allowAsImport: true }],
			'@typescript-eslint/no-unused-vars': [
				2,
				{
					vars: 'all',
					args: 'after-used',
					caughtErrors: 'none',
					ignoreRestSiblings: false,
				},
			],
			// We want to use `type` instead of `interface`.
			'@typescript-eslint/consistent-type-definitions': 0,
			'@typescript-eslint/explicit-function-return-type': [
				2,
				{ allowExpressions: true },
			],
			'@typescript-eslint/no-inferrable-types': 0,
			'@typescript-eslint/no-unsafe-member-access': 0,
			'@typescript-eslint/no-unsafe-assignment': 0,
			'@typescript-eslint/no-unsafe-call': 0,
			'@typescript-eslint/no-unsafe-return': 0,
			'@typescript-eslint/no-unsafe-argument': 0,
			'@typescript-eslint/consistent-indexed-object-style': 0,
			'@typescript-eslint/no-empty-function': 0,
			'@typescript-eslint/prefer-nullish-coalescing': 0,
			'@typescript-eslint/prefer-regexp-exec': 0,
			'@typescript-eslint/require-await': 0,
			'@typescript-eslint/restrict-template-expressions': 0,
			'@typescript-eslint/unbound-method': 0,
			'@typescript-eslint/no-redundant-type-constituents': 0,
		},
	},
	{
		name: '.ts library files',
		files: ['src/**/*.ts'],
		ignores: ['src/test/**/*.ts'],
		rules: {
			// NOTE: The library must also work in the browser, so Node.js and Jest
			// globals and Node.js modules are disallowed (except in tests).
			'no-restricted-globals': [
				2,
				'Buffer',
				'process',
				'global',
				'module',
				'exports',
				'__dirname',
				'__filename',
				'setImmediate',
				'clearImmediate',
				'describe',
				'test',
				'it',
				'expect',
				'beforeEach',
				'afterEach',
				'beforeAll',
				'afterAll',
				'jest',
			],
			'no-restricted-imports': [
				2,
				{
					paths: builtinModules.filter(name => name !== 'events'),
					patterns: [{ group: ['node:*'] }],
				},
			],
		},
	},
	{
		// NOTE: The examples are type checked through a configuration of their
		// own, since the root one covers src/ alone.
		name: '.ts example files',
		files: ['examples/*/**/*.ts'],
		languageOptions: {
			parserOptions: {
				// NOTE: A glob, so that every example is covered by the
				// configuration of its own.
				project: 'examples/*/tsconfig.json',
			},
		},
	},
	{
		name: '.ts test files',
		...jestEslint.configs['flat/recommended'],
		files: ['src/test/**/*.ts'],
		rules: {
			...jestEslint.configs['flat/recommended'].rules,
			'jest/no-disabled-tests': 2,
			'jest/prefer-expect-assertions': 0,
			'@typescript-eslint/no-unnecessary-type-assertion': 0,
		},
	},
	// NOTE: A configuration object with nothing but `ignores` applies
	// globally, so these are left out however ESLint is run. The editor reads
	// this file and not the command line that `npm-scripts.mjs` builds, so an
	// `--ignore-pattern` there would not reach it.
	{
		name: 'generated and built files',
		ignores: [
			// Generated from src/Grammar.peggy by the `grammar` task.
			'src/GrammarParser.js',
			// Bundled from main.ts by the serve.mjs of each example.
			'examples/*/dist/**',
			'lib/**',
		],
	}
);

export default config;

/**
 * Configuration for Typedoc.
 *
 * NOTE: The entry points are the sources and not the built
 * `lib/JsSIP.d.ts`. The documentation is then the one written inline in the
 * sources, and it can be generated without building first.
 *
 * NOTE: There is no `entryPoints`. Typedoc reads them from the `typedoc`
 * condition of each entry of `exports` in `package.json`. The public modules
 * are listed once, as in rtp.js.
 *
 * NOTE: There is one entry point per module, so that each one gets its own
 * page and names only have to be unique within a module. A single entry point
 * re-exporting everything would instead make the several `Status`, `State`,
 * `TerminationCode`, `AcceptOptions` and `RejectOptions` ambiguous.
 * The name of the page comes from the `@module` tag at the top of the file.
 *
 * NOTE: `validation.notDocumented` plus `treatWarningsAsErrors` make
 * `npm run docs:check` fail when anything an entry point exports is
 * undocumented.
 *
 * NOTE: `intentionallyNotExported` silences `validation.notExported` for the
 * types that public members refer to but that are declared outside an entry
 * point.
 *
 * NOTE: `projectDocuments` is not set on purpose. The README is already the
 * landing page through `readme`.
 */

/** @type {Partial<import('typedoc').TypeDocOptions>} */
const config = {
	out: 'docs',
	skipErrorChecking: false,
	exclude: ['src/**/*.d.ts', 'src/test/**/*.ts'],
	excludePrivate: true,
	excludeProtected: true,
	excludeNotDocumented: false,
	excludeInternal: true,
	excludeExternals: true,
	includeVersion: true,
	gitRemote: 'origin',
	hideGenerator: false,
	treatWarningsAsErrors: true,
	cacheBust: true,
	categorizeByGroup: false,
	sort: ['kind', 'source-order'],
	sortEntryPoints: false,
	searchInComments: true,
	readme: 'README.md',
	intentionallyNotExported: [
		// The constraint of the event map of `EnhancedEventEmitter`.
		'Events',
		// Not part of the public API.
		'UAContext',
		'UACore',
		'DialogRequestOptions',
		'TransportConnectingEvent',
		'TransportConnectedEvent',
		'TransportDisconnectedEvent',
		'ParsedHeaders',
		// Declared in the generated `GrammarParser.d.ts`.
		'StartRuleNames',
	],
	validation: {
		notExported: true,
		invalidLink: true,
		invalidPath: true,
		rewrittenLink: true,
		notDocumented: true,
		unusedMergeModuleWith: true,
	},
	navigation: {
		includeCategories: false,
		includeGroups: false,
		includeFolders: true,
		compactFolders: true,
	},
	navigationLinks: {
		GitHub: 'https://github.com/versatica/jssip',
		NPM: 'https://www.npmjs.com/package/jssip',
	},
	customCss: './docs-assets/custom-styles.css',
};

export default config;

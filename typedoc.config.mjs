/**
 * Configuration for Typedoc.
 *
 * NOTE: The entry point is the source `src/public.ts` rather than the built
 * `lib/JsSIP.d.ts`, so that the documentation is the one written inline in the
 * sources and it can be generated without building first.
 *
 * NOTE: `validation.notDocumented` plus `treatWarningsAsErrors` make
 * `npm run docs:check` fail when anything reachable from `src/public.ts` is
 * undocumented. Modules are added to `src/public.ts` as they are ported to
 * TypeScript and documented.
 *
 * NOTE: `intentionallyNotExported` silences `validation.notExported` for the
 * types that public members refer to but that are not part of the public API.
 * They are the structural shims the TypeScript migration needs, plus the
 * modules that are not documented yet. Each entry goes away as the port
 * advances.
 *
 * NOTE: `projectDocuments` is not set on purpose. With a single entry point it
 * makes Typedoc keep a module wrapper, so every page ends up under the name of
 * the entry file ('public.Socket.html' rather than 'Socket.html'). The README
 * is already the landing page through `readme`.
 */

/** @type {Partial<import('typedoc').TypeDocOptions>} */
const config = {
	entryPoints: ['src/public.ts'],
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
		// Ported but not documented yet.
		'Transport',
		'UA',
		// Declared in the hand written `Grammar.d.ts`, which is excluded above.
		'Grammar',
		'ViaHeader',
		'ReplacesHeader',
		'EventHeader',
		'ReferToHeader',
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

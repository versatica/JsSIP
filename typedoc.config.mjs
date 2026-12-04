/**
 * Configuration for Typedoc.
 *
 * NOTE: The entry points are the sources rather than the built
 * `lib/JsSIP.d.ts`, so that the documentation is the one written inline in the
 * sources and it can be generated without building first.
 *
 * NOTE: There is one entry point per module, so that each one gets its own
 * page and names only have to be unique within a module. A single entry point
 * re-exporting everything would instead make the several `C`, `Status`,
 * `State`, `TerminationCode`, `AcceptOptions` and `RejectOptions` ambiguous.
 * The name of the page comes from the `@module` tag at the top of the file.
 *
 * NOTE: `validation.notDocumented` plus `treatWarningsAsErrors` make
 * `npm run docs:check` fail when anything an entry point exports is
 * undocumented. Modules are added to `entryPoints` as they are documented.
 *
 * NOTE: `intentionallyNotExported` silences `validation.notExported` for the
 * types that public members refer to but that are not part of the public API.
 * They are the structural shims the TypeScript migration needs, plus the
 * modules that are not documented yet. Each entry goes away as the port
 * advances.
 *
 * NOTE: `projectDocuments` is not set on purpose. The README is already the
 * landing page through `readme`.
 */

/** @type {Partial<import('typedoc').TypeDocOptions>} */
const config = {
	entryPoints: [
		'src/Constants.ts',
		'src/Exceptions.ts',
		'src/Message.ts',
		'src/NameAddrHeader.ts',
		'src/Notifier.ts',
		'src/Options.ts',
		'src/Registrator.ts',
		'src/SIPMessage.ts',
		'src/Socket.ts',
		'src/Subscriber.ts',
		'src/UA.ts',
		'src/URI.ts',
		'src/WebSocketInterface.ts',
	],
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
		'AnswerOptions',
		'RTCSession',
		'RTCSessionEventMap',
		'TerminateOptions',
		// Not part of the public API.
		'Transport',
		'TransportConnectingEvent',
		'TransportConnectedEvent',
		'TransportDisconnectedEvent',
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

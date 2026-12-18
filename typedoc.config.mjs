/**
 * Configuration for Typedoc.
 *
 * NOTE: The entry points are the sources rather than the built
 * `lib/JsSIP.d.ts`, so that the documentation is the one written inline in the
 * sources and it can be generated without building first.
 *
 * NOTE: There is one entry point per module, so that each one gets its own
 * page and names only have to be unique within a module. A single entry point
 * re-exporting everything would instead make the several `Status`, `State`,
 * `TerminationCode`, `AcceptOptions` and `RejectOptions` ambiguous.
 * The name of the page comes from the `@module` tag at the top of the file.
 *
 * NOTE: They are the modules the `exports` of `package.json` name, which is
 * what an application can import. `lint()` in `npm-scripts.mjs` checks that
 * the two lists say the same thing.
 *
 * NOTE: Typedoc can take them from a `typedoc` condition in those exports
 * instead, which is how rtp.js has one list rather than two. It cannot here,
 * since the deprecated `./lib/x` entries would bring every module they name
 * into the documentation along with them.
 *
 * NOTE: `validation.notDocumented` plus `treatWarningsAsErrors` make
 * `npm run docs:check` fail when anything an entry point exports is
 * undocumented. Modules are added to `entryPoints` as they are documented.
 *
 * NOTE: `intentionallyNotExported` silences `validation.notExported` for the
 * types that public members refer to but that are declared in a module which
 * is not an entry point.
 *
 * NOTE: `projectDocuments` is not set on purpose. The README is already the
 * landing page through `readme`.
 */

/** @type {Partial<import('typedoc').TypeDocOptions>} */
const config = {
	entryPoints: [
		'src/constants.ts',
		'src/exceptions.ts',
		'src/Message.ts',
		'src/NameAddrHeader.ts',
		'src/Notifier.ts',
		'src/Options.ts',
		'src/Registrator.ts',
		'src/RTCSession.ts',
		'src/RTCSession/DTMF.ts',
		'src/RTCSession/Info.ts',
		'src/RTCSession/MediaHandler.ts',
		'src/RTCSession/ReferSubscriber.ts',
		'src/RTCSession/WebRTCMediaHandler.ts',
		'src/SIPMessage.ts',
		'src/SocketHandler.ts',
		'src/Subscriber.ts',
		'src/UA.ts',
		'src/URI.ts',
		'src/WebSocketHandler.ts',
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
		// Not part of the public API.
		'UAContext',
		'UACore',
		'DialogRequestOptions',
		'TransportConnectingEvent',
		'TransportConnectedEvent',
		'TransportDisconnectedEvent',
		// Declared in `Grammar.ts`, which is not an entry point.
		'Grammar',
		'StatusLine',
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

/**
 * Types for `GrammarParser.js`, which Peggy generates from `Grammar.peggy`
 * through the `grammar` task.
 *
 * @remarks
 * - Applications use {@link Grammar.parse} rather than this module.
 */

/**
 * Options of a single {@link parse} call.
 */
export type ParseOptions = {
	/**
	 * The rule to start at. The first one of the grammar when not given.
	 */
	startRule?: string;
	/**
	 * Where the actions leave what they read, since the grammar reports
	 * through this rather than through the value of the start rule. See the
	 * initializer of `Grammar.peggy`.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	data?: any;
};

/**
 * The names of every rule, each of which may be used as a start rule.
 */
export const StartRules: string[];

/**
 * Thrown when the text does not match the start rule.
 */
export class SyntaxError extends Error {}

/**
 * Parse the given text, throwing a {@link SyntaxError} when it does not match
 * the start rule.
 *
 * @remarks
 * - The value of the start rule is of no use. {@link Grammar.parse} reads
 *   `options.data` instead.
 */
export function parse(input: string, options?: ParseOptions): unknown;

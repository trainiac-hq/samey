import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
	ok,
	parseList,
	parseNumber,
	parseObject,
	parseString,
	parseText,
	andThen,
	wrong,
	type Json,
	type Parsed,
} from './json.ts';

export const CONFIG = 'samey.config.json';

/** Copies that are meant to be there, and why. */
export type Exception = {
	/** Globs. It covers a finding when every copy is in one of them, and every one has a copy. */
	readonly copies: readonly string[];
	readonly reason: string;
};

/** What something outside of the code uses, and what that is. */
export type Used = {
	/** Globs. */
	readonly files: readonly string[];
	/** What in them it uses, when it isn't all of what they give. */
	readonly names: readonly string[];
	readonly by: string;
};

export type Config = {
	/** Globs of files to leave out, besides what's generated. */
	readonly ignore: readonly string[];
	/** How many nodes fewer there have to be with one copy. */
	readonly saving: number;
	readonly exceptions: readonly Exception[];
	readonly used: readonly Used[];
};

export const DEFAULTS: Config = {ignore: [], saving: 20, exceptions: [], used: []};

/** A reason shorter than this doesn't say anything. */
const SHORTEST_REASON = 12;

const parseException = (json: Json, what: string): Parsed<Exception> =>
	andThen(parseObject(json, what, ['copies', 'reason']), object =>
		andThen(parseList(object['copies'], `${what}.copies`, parseString), copies =>
			andThen(parseString(object['reason'], `${what}.reason`), reason =>
				reason.trim().length < SHORTEST_REASON
					? wrong(`${what}.reason should say why the copies are meant to be there`)
					: copies.length === 0
						? wrong(`${what}.copies should say which files it's about`)
						: ok({copies, reason}),
			),
		),
	);

const parseUsed = (json: Json, what: string): Parsed<Used> =>
	andThen(parseObject(json, what, ['files', 'names', 'by']), object =>
		andThen(parseList(object['files'], `${what}.files`, parseString), files =>
			andThen(parseList(object['names'] ?? [], `${what}.names`, parseString), names =>
				andThen(parseString(object['by'], `${what}.by`), by =>
					by.trim().length < SHORTEST_REASON
						? wrong(`${what}.by should say what uses it`)
						: files.length === 0
							? wrong(`${what}.files should say which files it's about`)
							: ok({files, names, by}),
				),
			),
		),
	);

const parseConfig = (json: Json): Parsed<Config> =>
	andThen(
		parseObject(json, CONFIG, ['$schema', 'ignore', 'saving', 'exceptions', 'used']),
		object =>
			andThen(parseList(object['ignore'] ?? [], 'ignore', parseString), ignore =>
				andThen(parseNumber(object['saving'] ?? DEFAULTS.saving, 'saving'), saving =>
					andThen(parseList(object['exceptions'] ?? [], 'exceptions', parseException), exceptions =>
						andThen(parseList(object['used'] ?? [], 'used', parseUsed), used =>
							ok({ignore, saving, exceptions, used}),
						),
					),
				),
			),
	);

export const readConfig = (root: string): Parsed<Config> => {
	const path = join(root, CONFIG);
	const read = existsSync(path)
		? andThen(parseText(readFileSync(path, 'utf8')), parseConfig)
		: ok(DEFAULTS);

	return read.tag === 'wrong' ? wrong(`${CONFIG}: ${read.why}`) : read;
};

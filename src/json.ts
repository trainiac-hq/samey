/** What `JSON.parse` can give back. */
export type Json =
	string | number | boolean | null | readonly Json[] | {readonly [key: string]: Json | undefined};

export type JsonObject = {readonly [key: string]: Json | undefined};

export type Parsed<T> =
	{readonly tag: 'ok'; readonly value: T} | {readonly tag: 'wrong'; readonly why: string};

export const ok = <T>(value: T): Parsed<T> => ({tag: 'ok', value});

export const wrong = (why: string): {readonly tag: 'wrong'; readonly why: string} => ({
	tag: 'wrong',
	why,
});

export const andThen = <T, U>(parsed: Parsed<T>, next: (value: T) => Parsed<U>): Parsed<U> =>
	parsed.tag === 'ok' ? next(parsed.value) : parsed;

/** The values, or the first thing that's wrong. */
const all = <T>(parsed: readonly Parsed<T>[]): Parsed<T[]> => {
	const bad = parsed.find(each => each.tag === 'wrong');

	return bad?.tag === 'wrong'
		? bad
		: ok(parsed.flatMap(each => (each.tag === 'ok' ? [each.value] : [])));
};

export const parseText = (text: string): Parsed<Json> => {
	try {
		const json: Json = JSON.parse(text);
		return ok(json);
	} catch (error) {
		return wrong(error instanceof SyntaxError ? error.message : String(error));
	}
};

export const parseObject = (
	json: Json | undefined,
	what: string,
	keys: readonly string[],
): Parsed<JsonObject> => {
	if (typeof json !== 'object' || json === null || json instanceof Array) {
		return wrong(`${what} should be an object`);
	}

	const entries = Object.entries(json);
	const unknown = entries.find(([key]) => !keys.includes(key));

	return unknown
		? wrong(`${what} has "${unknown[0]}", which isn't one of ${keys.join(', ')}`)
		: ok(Object.fromEntries(entries));
};

export const parseString = (json: Json | undefined, what: string): Parsed<string> =>
	typeof json === 'string' ? ok(json) : wrong(`${what} should be a string`);

export const parseNumber = (json: Json | undefined, what: string): Parsed<number> =>
	typeof json === 'number' && Number.isFinite(json)
		? ok(json)
		: wrong(`${what} should be a number`);

export const parseList = <T>(
	json: Json | undefined,
	what: string,
	parse: (json: Json, what: string) => Parsed<T>,
): Parsed<T[]> =>
	json instanceof Array
		? all(json.map((each, index) => parse(each, `${what}[${index}]`)))
		: wrong(`${what} should be a list`);

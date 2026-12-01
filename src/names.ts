import {existsSync, readFileSync} from 'node:fs';
import {basename, join, posix} from 'node:path';
import {folderOf, foldersAbove} from './files.ts';
import {parseText, type Json, type JsonObject} from './json.ts';

// What TypeScript means by a name that isn't a path: something a tsconfig.json
// says, or a package of the repository's own. Nothing has to be installed to
// work it out, and nothing is fetched.

/** The paths that a name could stand for in a file, likeliest first, some without an ending. */
export type Names = (path: string, name: string) => readonly string[];

const STRING_OR_COMMENT = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const STRING_OR_COMMA = /("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g;

/** A tsconfig.json is JSON with comments, and commas at the end of things. */
const withoutExtras = (text: string): string =>
	text.replace(STRING_OR_COMMENT, '$1').replace(STRING_OR_COMMA, '$1');

const asObject = (json: Json | undefined): JsonObject | null =>
	typeof json === 'object' && json !== null && !(json instanceof Array)
		? Object.fromEntries(Object.entries(json))
		: null;

const asStrings = (json: Json | undefined): string[] =>
	typeof json === 'string' ? [json] : json instanceof Array ? json.flatMap(asStrings) : [];

/** Every string in some JSON, in order. */
const stringsIn = (json: Json | undefined): string[] =>
	typeof json === 'object' && json !== null && !(json instanceof Array)
		? Object.values(json).flatMap(stringsIn)
		: json instanceof Array
			? json.flatMap(stringsIn)
			: asStrings(json);

/** What a tsconfig.json says names are. */
type Mapping = {
	/** Each pattern, the folder its targets are from, and those targets. */
	readonly patterns: ReadonlyArray<{
		readonly pattern: string;
		readonly targets: readonly string[];
	}>;
	/** A folder that names can be paths from. */
	readonly base: string | null;
};

/** What a `*` in a pattern stands for in a name, if it fits. */
const starIn = (pattern: string, name: string): string | null => {
	const [before = '', after] = pattern.split('*');

	if (after === undefined) {
		return pattern === name ? '' : null;
	}

	return name.length >= before.length + after.length &&
		name.startsWith(before) &&
		name.endsWith(after)
		? name.slice(before.length, name.length - after.length)
		: null;
};

type Fit = {readonly target: string; readonly star: string; readonly exactness: number};

/** Where a name leads by some patterns, the closest fit first. */
const fitting = (
	patterns: ReadonlyArray<{readonly pattern: string; readonly targets: readonly string[]}>,
	name: string,
): string[] =>
	patterns
		.flatMap(({pattern, targets}): Fit[] => {
			const star = starIn(pattern, name);
			return star === null
				? []
				: targets.map(target => ({target, star, exactness: pattern.length - star.length * 1e-6}));
		})
		.toSorted((a, b) => b.exactness - a.exactness)
		.map(({target, star}) => target.replaceAll('*', star));

type Package = {readonly folder: string; readonly json: JsonObject};

/** Where the source of something built probably is. */
const sourceOf = (path: string): string =>
	path
		.replace(/^(\.\/)?(dist|build|lib|out)\/((cjs|esm)\/)?/, 'src/')
		.replace(/(\.d)?\.[cm]?[jt]sx?$/, '');

/** What a package says it gives for a path in it, or for itself. */
const exported = ({json}: Package, inside: string): string[] => {
	const exports = json['exports'];
	const wanted = inside === '' ? '.' : `./${inside}`;
	const object = asObject(exports);

	if (object && Object.keys(object).some(key => key.startsWith('.'))) {
		return fitting(
			Object.entries(object).map(([pattern, json]) => ({pattern, targets: stringsIn(json)})),
			wanted,
		);
	}

	return inside !== ''
		? []
		: exports === undefined
			? ['source', 'types', 'module', 'main'].flatMap(key => asStrings(json[key]))
			: stringsIn(exports);
};

/** Where in a package something could be. */
const placesIn = (package_: Package, inside: string): string[] => {
	const given = exported(package_, inside);
	const usual = inside === '' ? 'index' : inside;

	return [...given, ...given.map(sourceOf), `src/${usual}`, usual].map(path =>
		posix.join(package_.folder, path),
	);
};

export const namesOf = (root: string, paths: readonly string[]): Names => {
	const read = (path: string): JsonObject | null => {
		const whole = join(root, path);

		if (!existsSync(whole)) {
			return null;
		}

		const parsed = parseText(withoutExtras(readFileSync(whole, 'utf8')));
		return parsed.tag === 'ok' ? asObject(parsed.value) : null;
	};

	const known = {
		packages: null as ReadonlyMap<string, Package> | null,
		mappings: new Map<string, Mapping>(),
	};

	const packages = (): ReadonlyMap<string, Package> => {
		known.packages ??= new Map(
			paths
				.filter(path => basename(path) === 'package.json')
				.flatMap(path => {
					const json = read(path);
					const name = json?.['name'];
					return json && typeof name === 'string'
						? [[name, {folder: folderOf(path), json}] as const]
						: [];
				}),
		);
		return known.packages;
	};

	/** The package of the repository's that a name is in, and where in it. */
	const inPackage = (name: string): {readonly of: Package; readonly inside: string} | null => {
		const [, whose = '', inside = ''] = /^(@[^/]+\/[^/]+|[^/]+)(?:\/(.*))?$/.exec(name) ?? [];
		const of = packages().get(whose);
		return of ? {of, inside} : null;
	};

	/** The file that a tsconfig.json extends, or refers to. */
	const another = (path: string, name: string): string[] => {
		const found = name.startsWith('.') ? null : inPackage(name);
		const at = name.startsWith('.')
			? posix.join(folderOf(path), name)
			: found
				? posix.join(found.of.folder, found.inside)
				: null;

		return at === null ? [] : [at.endsWith('.json') ? at : `${at}.json`];
	};

	const mappingIn = (path: string, seen: readonly string[]): Mapping => {
		const json = seen.includes(path) ? null : read(path);

		if (!json) {
			return {patterns: [], base: null};
		}

		const options = asObject(json['compilerOptions']);
		const folder = folderOf(path);
		const inherited = asStrings(json['extends'])
			.flatMap(name => another(path, name))
			.map(each => mappingIn(each, [...seen, path]))
			.reduce<Mapping>(
				(before, after) => ({
					patterns: after.patterns.length > 0 ? after.patterns : before.patterns,
					base: after.base ?? before.base,
				}),
				{patterns: [], base: null},
			);
		const url = options?.['baseUrl'];
		const base = typeof url === 'string' ? posix.join(folder, url) : inherited.base;
		const own = asObject(options?.['paths']);
		const patterns = own
			? Object.entries(own).map(([pattern, targets]) => ({
					pattern,
					targets: asStrings(targets).map(target => posix.join(base ?? folder, target)),
				}))
			: inherited.patterns;

		if (patterns.length > 0 || base !== null) {
			return {patterns, base};
		}

		// Some only say which others there are.
		const references = json['references'];
		const [first] = (references instanceof Array ? references : [])
			.flatMap(each => {
				const other = asObject(each)?.['path'];
				return typeof other === 'string' && other.endsWith('.json') ? another(path, other) : [];
			})
			.map(each => mappingIn(each, [...seen, path]))
			.filter(each => each.patterns.length > 0 || each.base !== null);

		return first ?? {patterns, base};
	};

	const here = new Set(paths.filter(path => basename(path) === 'tsconfig.json').map(folderOf));

	const mappingFor = (path: string): Mapping => {
		const folder = foldersAbove(path).find(each => here.has(each));

		if (folder === undefined) {
			return {patterns: [], base: null};
		}

		const mapping =
			known.mappings.get(folder) ?? mappingIn(posix.join(folder, 'tsconfig.json'), []);
		known.mappings.set(folder, mapping);
		return mapping;
	};

	const ownPackage = (path: string): Package | null => {
		const folders = foldersAbove(path);
		return (
			[...packages().values()]
				.filter(each => folders.includes(each.folder))
				.toSorted((a, b) => b.folder.length - a.folder.length)[0] ?? null
		);
	};

	return (path, name) => {
		if (name.startsWith('#')) {
			const own = ownPackage(path);
			const imports = asObject(own?.json['imports']);
			return own && imports
				? fitting(
						Object.entries(imports).map(([pattern, json]) => ({
							pattern,
							targets: stringsIn(json).map(target => posix.join(own.folder, target)),
						})),
						name,
					)
				: [];
		}

		const {patterns, base} = mappingFor(path);
		const found = inPackage(name);

		return [
			...fitting(patterns, name),
			...(base === null ? [] : [posix.join(base, name)]),
			...(found ? placesIn(found.of, found.inside) : []),
		];
	};
};

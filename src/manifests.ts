import {existsSync, readFileSync} from 'node:fs';
import {basename, join, posix} from 'node:path';
import {folderOf} from './files.ts';
import {parseText, type Json, type JsonObject} from './json.ts';

/** A package that a manifest names. */
export type Needed = {
	readonly name: string;
	/** Whether only what isn't shipped may use it. */
	readonly isDev: boolean;
	/** The folder it's in, when it's one of the repository's. */
	readonly folder: string | null;
};

/** What a `package.json` or a `gleam.toml` says. */
export type Manifest = {
	readonly path: string;
	readonly folder: string;
	readonly kind: 'node' | 'gleam';
	readonly name: string;
	/** Whether nothing outside of the repository can have it. */
	readonly isPrivate: boolean;
	readonly needs: readonly Needed[];
	/** Every other string in it. */
	readonly strings: readonly string[];
};

const asObject = (json: Json | undefined): JsonObject =>
	typeof json === 'object' && json !== null && !(json instanceof Array)
		? Object.fromEntries(Object.entries(json))
		: {};

const stringsIn = (json: Json | undefined): string[] => {
	if (typeof json === 'string') {
		return [json];
	}

	return json instanceof Array
		? json.flatMap(stringsIn)
		: typeof json === 'object' && json !== null
			? Object.values(json).flatMap(stringsIn)
			: [];
};

/** Keys whose values are packages. */
const NODE = {
	dependencies: false,
	optionalDependencies: false,
	devDependencies: true,
} as const;
const GLEAM = {
	'dependencies': false,
	'dev-dependencies': true,
	'dev_dependencies': true,
} as const;
/** Keys whose values are packages that somebody else installs. */
const OTHERS = ['peerDependencies', 'peerDependenciesMeta', 'overrides', 'patchedDependencies'];

const needsIn = (
	json: JsonObject,
	keys: Readonly<Record<string, boolean>>,
	folderFor: (value: Json | undefined) => string | null,
): Needed[] =>
	Object.entries(keys).flatMap(([key, isDev]) =>
		Object.entries(asObject(json[key])).map(([name, value]) => ({
			name,
			isDev,
			folder: folderFor(value),
		})),
	);

const without = (json: JsonObject, keys: readonly string[]): JsonObject =>
	Object.fromEntries(Object.entries(json).filter(([key]) => !keys.includes(key)));

const nameIn = (json: JsonObject): string => {
	const {name} = json;
	return typeof name === 'string' ? name : '';
};

const readToml = (text: string): Json | undefined => {
	try {
		const toml: Json = JSON.parse(JSON.stringify(Bun.TOML.parse(text)));
		return toml;
	} catch (error) {
		if (error instanceof SyntaxError) {
			return undefined;
		}

		throw error;
	}
};

const readJson = (text: string): Json | undefined => {
	const parsed = parseText(text);
	return parsed.tag === 'ok' ? parsed.value : undefined;
};

const readManifest = (root: string, path: string): Manifest => {
	const folder = folderOf(path);
	const text = readFileSync(join(root, path), 'utf8');

	if (basename(path) === 'gleam.toml') {
		const json = asObject(readToml(text));
		const folderFor = (value: Json | undefined): string | null => {
			const at = asObject(value)['path'];
			return typeof at === 'string' ? posix.join(folder, at) : null;
		};

		return {
			path,
			folder,
			kind: 'gleam',
			name: nameIn(json),
			isPrivate: false,
			needs: needsIn(json, GLEAM, folderFor),
			strings: stringsIn(without(json, Object.keys(GLEAM))),
		};
	}

	const json = asObject(readJson(text));
	const keys = [...Object.keys(NODE), ...OTHERS];

	return {
		path,
		folder,
		kind: 'node',
		name: nameIn(json),
		isPrivate: json['private'] === true,
		needs: needsIn(json, NODE, () => null),
		strings: stringsIn(without(json, keys)),
	};
};

export const manifestsIn = (root: string, paths: readonly string[]): Manifest[] =>
	paths
		.filter(path => basename(path) === 'package.json' || basename(path) === 'gleam.toml')
		.filter(path => existsSync(join(root, path)))
		.map(path => readManifest(root, path));

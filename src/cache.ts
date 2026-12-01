import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, platform} from 'node:os';
import {dirname, join} from 'node:path';
import {hashSource} from './hash.ts';
import type {Definition, Import, Outline, Reexport, Use} from './module.ts';

/** What's kept under, for a file with this in it. The same text isn't the same in every sort of file. */
export const keyOf = (path: string, source: string): string =>
	hashSource(source) + path.slice(path.lastIndexOf('.'));

/** What's kept of a file, by what was in it. */
export type Kept = {
	/** What was in it, hashed, and what sort of file it was. */
	readonly key: string;
	readonly state:
		{readonly tag: 'generated'} | {readonly tag: 'unreadable'; readonly why: string} | KeptModule;
};

/** A file as it was when it was last looked at. */
export type Seen = {readonly size: number; readonly modified: number; readonly key: string};

type KeptModule = {
	readonly tag: 'module';
	readonly definitions: readonly Definition[];
	readonly script: readonly number[];
	readonly count: number;
	readonly big: number;
	/** The forest's bytes. */
	readonly forest: Uint8Array<ArrayBuffer>;
	/** The rest of what's known of it, for `readRest`. */
	readonly rest: Uint8Array<ArrayBuffer>;
	/** What those two hashed to when they were made. */
	readonly sum: string;
};

export type Rest = {
	readonly imports: readonly Import[];
	readonly reexports: readonly Reexport[];
	readonly names: readonly Use[];
	readonly besides: readonly Use[];
};

/** Lists of three strings, or of two, one after another. */
type FlatRest = readonly [
	imports: readonly string[],
	reexports: readonly string[],
	names: readonly string[],
	besides: readonly string[],
];

/** Every `size`th of some strings is where one of some things starts. */
const inFlat = <T>(flat: readonly string[], size: number, at: (index: number) => T): T[] =>
	Array.from({length: flat.length / size}, (_each, index) => at(index * size));

const usesInFlat = (flat: readonly string[]): Use[] =>
	inFlat(flat, 2, at => ({name: flat[at] ?? '', from: flat[at + 1] ?? ''}));

export const readRest = (bytes: Uint8Array): Rest => {
	const [imports, reexports, names, besides]: FlatRest = JSON.parse(
		new TextDecoder().decode(bytes),
	);
	const inImports = (index: number): string => imports[index] ?? '';
	const inReexports = (index: number): string => reexports[index] ?? '';

	return {
		imports: inFlat(imports, 3, at => ({
			local: inImports(at),
			name: inImports(at + 1),
			from: inImports(at + 2),
		})),
		reexports: inFlat(reexports, 3, at => ({
			name: inReexports(at),
			exportedAs: inReexports(at + 1),
			from: inReexports(at + 2),
		})),
		names: usesInFlat(names),
		besides: usesInFlat(besides),
	};
};

const flatUses = (uses: readonly Use[]): string[] => uses.flatMap(({name, from}) => [name, from]);

const sumOf = (forest: Uint8Array, rest: Uint8Array): string =>
	Bun.hash.xxHash3(rest, Bun.hash.xxHash3(forest)).toString(36);

const writeRest = ({imports, reexports, names, besides}: Rest): Uint8Array<ArrayBuffer> => {
	const flat: FlatRest = [
		imports.flatMap(({local, name, from}) => [local, name, from]),
		reexports.flatMap(({name, exportedAs, from}) => [name, exportedAs, from]),
		flatUses(names),
		flatUses(besides),
	];
	return new TextEncoder().encode(JSON.stringify(flat));
};

/** Where something is after the index it's in. */
type Where = readonly [offset: number, length: number];

type Role = Definition['role'];
const ROLES: readonly Role[] = ['function', 'class', 'type', 'constant', 'variable'];

type DefinitionRow = readonly [
	name: string,
	role: number,
	exportedAs: string | null,
	start: number,
	end: number,
	node: number,
	alsoNames: readonly string[],
	/** A name and where it's from, one after another. */
	besides: readonly string[],
];

type Row = readonly [
	key: string,
	/** Why it can't be read, or an empty string when nobody wrote it. */
	state:
		| string
		| readonly [
				definitions: readonly DefinitionRow[],
				script: readonly number[],
				count: number,
				big: number,
				forest: Where,
				rest: Where,
				sum: string,
		  ],
];

/** The code that decides what a parsed file is. */
const MAKERS = [
	'cache.ts',
	'forest.ts',
	'hash.ts',
	'languages/gleam/lower.ts',
	'languages/gleam/parse.ts',
	'languages/gleam/tokens.ts',
	'languages/commonjs.ts',
	'languages/typescript.ts',
	'module.ts',
	'read.ts',
	'tree.ts',
	'../package.json',
];

/** What's kept is only good for the code that made it. */
const VERSION = Bun.hash.wyhash(
	MAKERS.map(file => readFileSync(join(import.meta.dir, file), 'utf8')).join('\n'),
);

const folderFor = (): string => {
	const {SAMEY_CACHE, XDG_CACHE_HOME} = process.env;

	if (SAMEY_CACHE !== undefined && SAMEY_CACHE !== '') {
		return SAMEY_CACHE;
	}

	if (XDG_CACHE_HOME !== undefined && XDG_CACHE_HOME !== '') {
		return join(XDG_CACHE_HOME, 'samey');
	}

	return platform() === 'darwin'
		? join(homedir(), 'Library/Caches/samey')
		: join(homedir(), '.cache/samey');
};

const placeFor = (folder: string, ending: string): string =>
	join(folderFor(), `${Bun.hash(folder).toString(36)}.${ending}`);

/** Where what's been parsed of a repository is kept. Its worktrees share it. */
export const packPath = (repository: string): string => placeFor(repository, 'pack');

/** Where what a worktree's files were like is kept. */
export const seenPath = (root: string): string => placeFor(root, 'seen');

/** Whether it's the system that wouldn't. There may be no such file, or no room. */
const isRefusal = (error: unknown): boolean => error instanceof Error && 'syscall' in error;

const bytesOf = (path: string): Uint8Array<ArrayBuffer> | null => {
	try {
		const file = readFileSync(path);
		return file.byteOffset === 0 && file.buffer instanceof ArrayBuffer
			? new Uint8Array(file.buffer, 0, file.byteLength)
			: new Uint8Array(file);
	} catch (error) {
		if (isRefusal(error)) {
			return null;
		}

		throw error;
	}
};

/** Writes a file all at once, so that nobody ever reads half of one, if it can be written. */
const replace = (path: string, contents: Uint8Array): void => {
	const draft = `${path}.${crypto.randomUUID()}`;

	try {
		mkdirSync(dirname(path), {recursive: true});
		writeFileSync(draft, contents);
		renameSync(draft, path);
	} catch (error) {
		if (!isRefusal(error)) {
			throw error;
		}

		if (existsSync(draft)) {
			rmSync(draft);
		}
	}
};

// A file that's kept is a hash of its index and how long that is, the index in
// JSON, and then what the index is of. Everything starts at a multiple of
// eight bytes.

const HEADER = 16;

const aligned = (bytes: number): number => Math.ceil(bytes / 8) * 8;

const sumOfIndex = (index: Uint8Array): bigint => Bun.hash.xxHash3(index, VERSION);

type Indexed<T> = {
	readonly index: T;
	/** What it's of. */
	readonly blobs: Uint8Array<ArrayBuffer>;
};

/** What's in a file, if its index is as this version wrote it. */
const readIndexed = <T>(path: string): Indexed<T> | null => {
	const whole = bytesOf(path);

	if (whole === null || whole.byteLength < HEADER) {
		return null;
	}

	const header = new DataView(whole.buffer);
	const end = HEADER + header.getUint32(8, true);
	const index = whole.subarray(HEADER, end);

	return header.getBigUint64(0, true) === sumOfIndex(index)
		? {index: JSON.parse(new TextDecoder().decode(index)), blobs: whole.subarray(aligned(end))}
		: null;
};

/** Where each of some things is, one after another. */
const placesOf = (blobs: readonly Uint8Array[]): ReadonlyMap<Uint8Array, Where> => {
	const starts = blobs.reduce<number[]>(
		(sofar, blob) => {
			sofar.push((sofar.at(-1) ?? 0) + aligned(blob.byteLength));
			return sofar;
		},
		[0],
	);
	return new Map(blobs.map((blob, at) => [blob, [starts[at] ?? 0, blob.byteLength]]));
};

const writeIndexed = (
	path: string,
	json: unknown,
	places: ReadonlyMap<Uint8Array, Where> = new Map(),
): void => {
	const index = new TextEncoder().encode(JSON.stringify(json));
	const start = aligned(HEADER + index.byteLength);
	const [last, length] = [...places.values()].at(-1) ?? [0, 0];
	const whole = new Uint8Array(start + last + length);
	const header = new DataView(whole.buffer);
	header.setBigUint64(0, sumOfIndex(index), true);
	header.setUint32(8, index.byteLength, true);
	whole.set(index, HEADER);
	places.forEach(([offset], blob) => whole.set(blob, start + offset));
	replace(path, whole);
};

type SeenFiles = ReadonlyArray<readonly [string, number, number, string]>;

/** How each file was when it was last looked at, by its path. */
export const readSeen = (path: string): ReadonlyMap<string, Seen> =>
	new Map(
		(readIndexed<SeenFiles>(path)?.index ?? []).map(([file, size, modified, key]) => [
			file,
			{size, modified, key},
		]),
	);

export const writeSeen = (path: string, seen: ReadonlyMap<string, Seen>): void => {
	const files: SeenFiles = [...seen].map(([name, {size, modified, key}]) => [
		name,
		size,
		modified,
		key,
	]);
	writeIndexed(path, files);
};

/** What a row says, if what it's of is still what it was. */
const unpackRow = (blobs: Uint8Array<ArrayBuffer>, [key, state]: Row): readonly Kept[] => {
	const bytesAt = ([offset, length]: Where): Uint8Array<ArrayBuffer> =>
		blobs.subarray(offset, offset + length);

	if (typeof state === 'string') {
		return [{key, state: state === '' ? {tag: 'generated'} : {tag: 'unreadable', why: state}}];
	}

	const [definitions, script, count, big, forestAt, restAt, sum] = state;
	const forest = bytesAt(forestAt);
	const rest = bytesAt(restAt);

	if (sumOf(forest, rest) !== sum) {
		return [];
	}

	return [
		{
			key,
			state: {
				tag: 'module',
				definitions: definitions.map(
					([name, role, exportedAs, start, end, node, alsoNames, besides]): Definition => ({
						name,
						role: ROLES[role] ?? 'constant',
						exportedAs,
						start,
						end,
						node,
						alsoNames,
						besides: usesInFlat(besides),
					}),
				),
				script,
				count,
				big,
				forest,
				rest,
				sum,
			},
		},
	];
};

/** What was kept, without whatever has been damaged. */
export const readCache = (path: string): readonly Kept[] => {
	const kept = readIndexed<readonly Row[]>(path);
	return kept === null ? [] : kept.index.flatMap(row => unpackRow(kept.blobs, row));
};

const packDefinition = ({
	name,
	role,
	exportedAs,
	start,
	end,
	node,
	alsoNames,
	besides,
}: Definition): DefinitionRow => [
	name,
	ROLES.indexOf(role),
	exportedAs,
	start,
	end,
	node,
	alsoNames,
	flatUses(besides),
];

export const writeCache = (path: string, kept: readonly Kept[]): void => {
	const places = placesOf(
		kept.flatMap(({state}) => (state.tag === 'module' ? [state.forest, state.rest] : [])),
	);
	const whereIs = (blob: Uint8Array): Where => places.get(blob) ?? [0, 0];

	const rows = kept.map(({key, state}): Row => {
		switch (state.tag) {
			case 'generated':
				return [key, ''];
			case 'unreadable':
				return [key, state.why];
			case 'module':
				return [
					key,
					[
						state.definitions.map(packDefinition),
						state.script,
						state.count,
						state.big,
						whereIs(state.forest),
						whereIs(state.rest),
						state.sum,
					],
				];
		}
	});

	writeIndexed(path, rows, places);
};

/** A file that's just been parsed, to keep. */
export const keepModule = (outline: Outline, buffer: ArrayBuffer): KeptModule => {
	const forest = new Uint8Array(buffer);
	const rest = writeRest(outline);

	return {
		tag: 'module',
		definitions: outline.definitions,
		script: outline.script,
		count: outline.count,
		big: outline.big,
		forest,
		rest,
		sum: sumOf(forest, rest),
	};
};

type Ages = ReadonlyArray<readonly [string, number]>;

/** When files began. It takes a while, so it waits until it's asked, and it's only worked out once. */
export const agesKept = (
	repository: string,
	paths: readonly string[],
	work: (paths: readonly string[]) => ReadonlyMap<string, number>,
): (() => ReadonlyMap<string, number>) => {
	const place = placeFor(repository, 'ages');
	const state = {ages: null as ReadonlyMap<string, number> | null};

	const read = (): ReadonlyMap<string, number> => {
		const known = new Map(readIndexed<Ages>(place)?.index);
		const missing = paths.filter(path => !known.has(path));

		if (missing.length === 0) {
			return known;
		}

		const all = new Map([...known, ...work(missing)]);
		writeIndexed(place, [...all]);
		return all;
	};

	return () => {
		state.ages ??= read();
		return state.ages;
	};
};

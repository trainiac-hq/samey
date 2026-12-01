import {readFileSync, statSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {join} from 'node:path';
import {
	keyOf,
	packPath,
	readCache,
	readRest,
	readSeen,
	seenPath,
	writeCache,
	writeSeen,
	type Kept,
	type Rest,
	type Seen,
} from './cache.ts';
import {lap} from './clock.ts';
import {forestIn} from './forest.ts';
import type {Language, Module} from './module.ts';
import {repositoryOf} from './repository.ts';
import type {Answer, Job} from './worker.ts';
import {isWritten, languageOf} from './written.ts';

export type Unreadable = {readonly path: string; readonly why: string};

type Loaded = {
	readonly modules: readonly Module[];
	readonly unreadable: readonly Unreadable[];
	/** How many files had to be parsed. */
	readonly parsed: number;
	/** Keeps what was parsed for the next time. */
	readonly keep: () => void;
};

type Listed = {readonly path: string; readonly size: number; readonly modified: number};

/** A worker that's given less than this takes longer to start than it saves. */
const WORTH_WORKER = 150_000;
/** More than this and they're in each other's way, and everyone else's. */
const MOST_WORKERS = 4;

/** How long a byte takes to parse, against a byte of Gleam. */
const PACE: Record<Language, number> = {gleam: 1, typescript: 1.6};

const list = (root: string, paths: readonly string[]): Listed[] =>
	paths.flatMap(path => {
		const stat = statSync(join(root, path), {throwIfNoEntry: false});
		return stat?.isFile() === true ? [{path, size: stat.size, modified: stat.mtimeMs}] : [];
	});

/** Shares files out so that each worker has about as much to read. */
const shareOut = (files: readonly Listed[], count: number): string[][] => {
	const shares = Array.from({length: count}, () => ({paths: [] as string[], size: 0}));

	files
		.toSorted((a, b) => b.size - a.size)
		.forEach(file => {
			const least = shares.reduce((best, share) => (share.size < best.size ? share : best));
			least.paths.push(file.path);
			least.size += file.size;
		});

	return shares.map(share => share.paths).filter(paths => paths.length > 0);
};

const parseElsewhere = (job: Job): Promise<readonly Answer[]> =>
	new Promise((resolve, reject) => {
		const worker = new Worker(new URL('./worker.ts', import.meta.url));
		worker.onmessage = ({data}: MessageEvent<readonly Answer[]>) => {
			resolve(data);
			worker.terminate();
		};
		worker.onerror = ({message}) => reject(new Error(message));
		worker.postMessage(job);
	});

const parseHere = async (root: string, paths: readonly string[]): Promise<readonly Answer[]> => {
	// Only loaded when there's something to parse.
	const {parseFile} = await import('./worker.ts');
	return paths.map(path => parseFile(root, path));
};

const workOf = (files: readonly Listed[]): number =>
	files.reduce((sum, {path, size}) => sum + size * PACE[languageOf(path) ?? 'typescript'], 0);

/**
 * Parses some files. A worker only ever reads one language: it's fastest at
 * what it has done a lot of.
 */
const parseAll = async (root: string, files: readonly Listed[]): Promise<readonly Answer[]> => {
	const work = workOf(files);
	const workers = Math.min(
		MOST_WORKERS,
		Math.floor(availableParallelism() / 2),
		Math.floor(work / WORTH_WORKER),
	);

	if (workers < 2) {
		return files.length === 0
			? []
			: parseHere(
					root,
					files.map(file => file.path),
				);
	}

	const shares = [...Map.groupBy(files, file => languageOf(file.path)).values()].flatMap(some =>
		shareOut(some, Math.max(1, Math.round((workers * workOf(some)) / work))),
	);
	return (await Promise.all(shares.map(paths => parseElsewhere({root, paths})))).flat();
};

const moduleOf = (root: string, path: string, {state}: Kept): Module | null => {
	if (state.tag !== 'module') {
		return null;
	}

	const {definitions, script, count, big, forest} = state;
	const known = {rest: null as Rest | null, text: null as string | null};
	const rest = (): Rest => {
		known.rest ??= readRest(state.rest);
		return known.rest;
	};

	return {
		path,
		language: languageOf(path) ?? 'typescript',
		definitions,
		script,
		count,
		big,
		forest: forestIn(forest.buffer, forest.byteOffset, count, big),
		get imports() {
			return rest().imports;
		},
		get reexports() {
			return rest().reexports;
		},
		get names() {
			return rest().names;
		},
		get besides() {
			return rest().besides;
		},
		text: () => {
			known.text ??= readFileSync(join(root, path), 'utf8');
			return known.text;
		},
	};
};

/** What isn't in use is kept too, for other worktrees, but no more than this many times as much. */
const MOST_KEPT = 4;

/** What's kept of a repository. */
type Cache = {
	readonly kept: ReadonlyMap<string, Kept>;
	readonly seen: ReadonlyMap<string, Seen>;
	readonly pack: string;
	readonly note: string;
};

export const openCache = (root: string): Cache => {
	const pack = packPath(repositoryOf(root));
	const note = seenPath(root);

	return {
		kept: new Map(readCache(pack).map(each => [each.key, each])),
		seen: readSeen(note),
		pack,
		note,
	};
};

/**
 * Reads the files people wrote, parsing only those that aren't as they were
 * the last time. A file whose size and time haven't changed isn't even read.
 */
export const load = async (
	root: string,
	paths: readonly string[],
	{kept, seen, pack, note}: Cache,
): Promise<Loaded> => {
	const files = list(root, paths.filter(isWritten).toSorted());
	lap('looking at files');

	const found = files.map(file => {
		const last = seen.get(file.path);
		const isSame = last?.size === file.size && last.modified === file.modified;

		if (isSame && kept.has(last.key)) {
			return {file, key: last.key};
		}

		// It's been touched, or it's new here, but what's in it may not be.
		const key =
			kept.size === 0 ? null : keyOf(file.path, readFileSync(join(root, file.path), 'utf8'));
		return {file, key: key !== null && kept.has(key) ? key : null};
	});

	const missing = found.flatMap(({file, key}) => (key === null ? [file] : []));
	const parsed = new Map(
		(await parseAll(root, missing)).map(({path, kept: each}) => [path, each] as const),
	);
	const now = found.flatMap(({file, key}) => {
		const record = key === null ? parsed.get(file.path) : kept.get(key);
		return record ? [{file, record}] : [];
	});

	return {
		modules: now.flatMap(({file, record}) => {
			const module = moduleOf(root, file.path, record);
			return module ? [module] : [];
		}),
		unreadable: now.flatMap(({file, record: {state}}) =>
			state.tag === 'unreadable' ? [{path: file.path, why: state.why}] : [],
		),
		parsed: missing.length,
		keep: () => {
			const isLike = ({file, record}: (typeof now)[number]): boolean => {
				const last = seen.get(file.path);
				return (
					last?.size === file.size && last.modified === file.modified && last.key === record.key
				);
			};

			if (now.length !== seen.size || !now.every(isLike)) {
				const all = now.map(({file, record}): [string, Seen] => [
					file.path,
					{size: file.size, modified: file.modified, key: record.key},
				]);
				writeSeen(note, new Map(all));
			}

			if (parsed.size > 0) {
				const used = new Map(now.map(({record}) => [record.key, record]));
				const others = [...kept.values()].filter(({key}) => !used.has(key));
				writeCache(pack, [...used.values(), ...others.slice(0, used.size * (MOST_KEPT - 1))]);
			}
		},
	};
};

import {existsSync, readdirSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {basename, dirname, join, relative, resolve, sep} from 'node:path';

/** The lines of a file that changed, the first and the last of each stretch. */
type Stretch = {readonly first: number; readonly last: number};

export type Changes = ReadonlyMap<string, readonly Stretch[]>;

/** What's committed. */
export const HEAD = 'HEAD';

type Ran =
	{readonly tag: 'ok'; readonly out: string} | {readonly tag: 'failed'; readonly why: string};

const git = (folder: string, args: readonly string[]): Ran => {
	const ran = Bun.spawnSync(['git', '--literal-pathspecs', '-c', 'core.quotepath=off', ...args], {
		cwd: folder,
		stdout: 'pipe',
		stderr: 'pipe',
	});

	return ran.exitCode === 0
		? {tag: 'ok', out: ran.stdout.toString()}
		: {tag: 'failed', why: ran.stderr.toString().trim()};
};

const linesOf = (text: string, end: string): string[] =>
	text.split(end).filter(line => line !== '');

/** A folder and those it's in, nearest first. */
const upFrom = (folder: string): string[] => {
	const above = dirname(folder);
	return above === folder ? [folder] : [folder, ...upFrom(above)];
};

const isRepository = (root: string): boolean => existsSync(join(root, '.git'));

/** The top of the git repository `folder` is in, or `folder` when it's in none. */
export const rootOf = (folder: string): string => {
	const real = realpathSync(folder);
	return upFrom(real).find(isRepository) ?? real;
};

/** Whether a folder is in git, and git isn't here to ask. */
export const lacksGit = (root: string): boolean => isRepository(root) && Bun.which('git') === null;

const readLine = (path: string): string => readFileSync(path, 'utf8').trim();

/** What a repository's worktrees have in common: where git keeps it. */
export const repositoryOf = (folder: string): string => {
	const root = realpathSync(folder);
	const place = join(root, '.git');

	if (!existsSync(place) || statSync(place).isDirectory()) {
		return root;
	}

	// In a worktree it's a file that says where git keeps this one's things.
	const own = resolve(root, readLine(place).replace(/^gitdir:\s*/, ''));
	const common = join(own, 'commondir');
	return existsSync(common) ? dirname(resolve(own, readLine(common))) : root;
};

const SKIPPED = new Set(['node_modules', 'build', 'dist', 'coverage']);

const walk = (root: string, folder: string): string[] =>
	readdirSync(join(root, folder), {withFileTypes: true}).flatMap(entry => {
		const path = folder === '' ? entry.name : `${folder}/${entry.name}`;

		if (entry.isDirectory()) {
			return SKIPPED.has(entry.name) || entry.name.startsWith('.') ? [] : walk(root, path);
		}

		return entry.isFile() ? [path] : [];
	});

type Files = {
	/** Every file git has or would add, by its path from the root. */
	readonly all: readonly string[];
	/** Those it doesn't have yet. */
	readonly untracked: readonly string[];
};

export const filesIn = async (root: string): Promise<Files> => {
	if (!isRepository(root)) {
		return {all: walk(root, ''), untracked: []};
	}

	const ran = Bun.spawn(
		['git', 'ls-files', '-t', '-z', '--cached', '--others', '--exclude-standard'],
		{cwd: root, stdout: 'pipe', stderr: 'ignore'},
	);
	const [out, code] = await Promise.all([new Response(ran.stdout).text(), ran.exited]);

	if (code !== 0) {
		return {all: walk(root, ''), untracked: []};
	}

	// Each starts with what git thinks of it, and a space.
	const listed = [...new Set(linesOf(out, '\0'))];
	return {
		all: [...new Set(listed.map(line => line.slice(2)))],
		untracked: listed.filter(line => line.startsWith('? ')).map(line => line.slice(2)),
	};
};

/** The commit that a branch left a ref at. */
const baseOf = (root: string, ref: string): Ran =>
	ref === HEAD ? {tag: 'ok', out: HEAD} : git(root, ['merge-base', HEAD, ref]);

/** A file as it was when this branch left `ref`, or null when it wasn't there. */
export const fileSince = async (
	root: string,
	ref: string,
	path: string,
): Promise<string | null> => {
	const base = baseOf(root, ref);

	if (base.tag === 'failed') {
		return null;
	}

	const ran = Bun.spawn(['git', 'show', `${base.out.trim()}:./${path}`], {
		cwd: root,
		stdout: 'pipe',
		stderr: 'ignore',
	});
	const [out, code] = await Promise.all([new Response(ran.stdout).text(), ran.exited]);
	return code === 0 ? out : null;
};

const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/** Reads `git diff --unified=0`. */
export const parseDiff = (diff: string): Changes =>
	diff.split('\n').reduce<{changes: Map<string, Stretch[]>; path: string | null}>(
		(sofar, line) => {
			if (line.startsWith('+++ ')) {
				// What's gone has no path here, and one with a space in it ends with a tab.
				return {changes: sofar.changes, path: /^\+\+\+ b\/(.*?)\t?$/.exec(line)?.[1] ?? null};
			}

			const [, start, count] = hunk.exec(line) ?? [];

			if (start !== undefined && sofar.path !== null) {
				const first = Number(start);
				const many = count === undefined ? 1 : Number(count);
				const list = sofar.changes.get(sofar.path) ?? [];
				// With nothing added, git says the line before what's gone.
				list.push({first, last: Math.max(first, first + many - 1)});
				sofar.changes.set(sofar.path, list);
			}

			return sofar;
		},
		{changes: new Map(), path: null},
	).changes;

export type Since =
	| {readonly tag: 'changes'; readonly changes: Changes}
	| {readonly tag: 'failed'; readonly why: string};

/** What changed in some files since this branch left `ref`, committed or not. */
export const changesSince = (
	root: string,
	ref: string,
	paths: readonly string[],
	untracked: readonly string[],
): Since => {
	const base = baseOf(root, ref);

	if (base.tag === 'failed') {
		return {tag: 'failed', why: base.why === '' ? `nothing in common with ${ref}` : base.why};
	}

	const diff = git(root, [
		'diff',
		'--unified=0',
		'--no-color',
		'--no-ext-diff',
		'--src-prefix=a/',
		'--dst-prefix=b/',
		base.out.trim(),
		'--',
		...paths,
	]);

	if (diff.tag === 'failed') {
		return diff;
	}

	return {
		tag: 'changes',
		changes: new Map([
			...parseDiff(diff.out),
			...untracked.map((path): [string, Stretch[]] => [
				path,
				[{first: 1, last: Number.POSITIVE_INFINITY}],
			]),
		]),
	};
};

/** When each file was first added, in seconds. A file git doesn't know isn't there. */
export const agesOf = (root: string, paths: readonly string[]): ReadonlyMap<string, number> => {
	const ran =
		paths.length === 0
			? ({tag: 'ok', out: ''} as const)
			: git(root, [
					'log',
					'--diff-filter=A',
					'--no-renames',
					'--format=@%ct',
					'--name-only',
					'--',
					...paths,
				]);

	if (ran.tag === 'failed') {
		return new Map();
	}

	// Newest first, so what comes last about a file is when it began.
	return linesOf(ran.out, '\n').reduce<{ages: Map<string, number>; at: number}>(
		(sofar, line) => {
			if (line.startsWith('@')) {
				return {ages: sofar.ages, at: Number(line.slice(1))};
			}

			sofar.ages.set(line, sofar.at);
			return sofar;
		},
		{ages: new Map(), at: 0},
	).ages;
};

/** A path with its links followed, as far as it's there. */
const realPath = (path: string): string => {
	const above = dirname(path);
	return existsSync(path) || above === path
		? realpathSync(path)
		: join(realPath(above), basename(path));
};

/** A path from the root, whatever folder it was given from. */
export const pathFromRoot = (root: string, folder: string, path: string): string =>
	relative(root, realPath(resolve(folder, path)))
		.split(sep)
		.join('/');

/** How to write a path from the root so that it works from a folder. */
export const pathFrom = (root: string, folder: string): ((path: string) => string) => {
	const real = realpathSync(folder);
	return path => (real === root ? path : relative(real, join(root, path)).split(sep).join('/'));
};

import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {DEFAULTS, type Config} from '../src/config.ts';
import type {Finding, Kind} from '../src/findings.ts';
import {forestIn} from '../src/forest.ts';
import {pack, type Language, type Module} from '../src/module.ts';
import {byName, normalise} from '../src/normal.ts';
import {linesOf} from '../src/places.ts';
import {parse} from '../src/read.ts';
import {languageOf} from '../src/written.ts';
import type {Done} from '../src/done.ts';
import {run} from '../src/run.ts';
import {findAll, readProject} from '../src/samey.ts';

process.env['SAMEY_CACHE'] = mkdtempSync(join(tmpdir(), 'samey-cache-'));

export type Files = Readonly<Record<string, string>>;

/** A folder with some files in it. */
export const folderWith = (files: Files): string => {
	const root = mkdtempSync(join(tmpdir(), 'samey-'));
	writeInto(root, files);
	return root;
};

export const writeInto = (root: string, files: Files): void =>
	Object.entries(files).forEach(([path, text]) => {
		mkdirSync(dirname(join(root, path)), {recursive: true});
		writeFileSync(join(root, path), text);
	});

const git = (root: string, ...args: readonly string[]): string => {
	const ran = Bun.spawnSync(
		['git', '-c', 'user.name=Someone', '-c', 'user.email=someone@example.com', ...args],
		{cwd: root},
	);

	if (ran.exitCode !== 0) {
		throw new Error(ran.stderr.toString());
	}

	return ran.stdout.toString();
};

/** A git repository with some files committed in it. */
export const repositoryWith = (files: Files): string => {
	const root = folderWith(files);
	git(root, 'init', '--quiet', '--initial-branch', 'main');
	commit(root);
	return root;
};

export const commit = (root: string): void => {
	git(root, 'add', '--all');
	git(root, 'commit', '--quiet', '--message', 'more', '--allow-empty');
};

export const branch = (root: string, name: string): void => {
	git(root, 'checkout', '--quiet', '-b', name);
};

/** Another worktree of a repository. */
export const worktreeOf = (root: string): string => {
	const other = join(mkdtempSync(join(tmpdir(), 'samey-')), 'other');
	git(root, 'worktree', 'add', '--quiet', '-b', 'other', other);
	return other;
};

/** Runs samey in a folder. */
export const samey = (root: string, ...args: readonly string[]): Promise<Done> =>
	run(args, root, () => Promise.resolve(''));

export const sameyWith = (root: string, input: string, ...args: readonly string[]): Promise<Done> =>
	run(args, root, () => Promise.resolve(input));

/** What samey finds among some files. */
export const findingsIn = async (
	files: Files,
	config: Partial<Config> = {},
): Promise<Finding[]> => {
	const root = folderWith(files);
	const whole = {...DEFAULTS, ...config};
	const project = await readProject(root, whole);
	const [bad] = project.unreadable;

	if (bad) {
		throw new Error(`${bad.path}: ${bad.why}`);
	}

	return findAll(project, whole);
};

/** Findings as `kind sort path:line path:line`. */
export const briefly = (findings: readonly Finding[]): string[] =>
	findings.map(({kind, copies}) =>
		[
			kind,
			copies[0]?.piece.sort,
			...copies.map(({piece}) => {
				const lines = linesOf(piece);
				return `${lines.path}:${lines.first}`;
			}),
		].join(' '),
	);

/** What samey finds among some files, briefly. */
export const find = async (files: Files): Promise<string[]> => briefly(await findingsIn(files));

const moduleFrom = (path: string, source: string): Module => {
	const parsed = parse(path, source);

	if (parsed.tag === 'unreadable') {
		throw new Error(`${parsed.why}\n${source}`);
	}

	const {outline, buffer} = pack(parsed.read);
	return {
		...outline,
		path,
		language: languageOf(path) ?? 'typescript',
		forest: forestIn(buffer, 0, outline.count, outline.big),
		text: () => source,
	};
};

const normalOf = (language: Language, source: string) => {
	const module = moduleFrom(language === 'gleam' ? 'a.gleam' : 'a.tsx', source);
	const [definition] = module.definitions;

	if (!definition) {
		throw new Error(`There's no definition in\n${source}`);
	}

	const {node} = definition;
	const to = module.forest.next[node] ?? 0;
	return normalise(module, [{token: 0, from: node, to}], definition, byName);
};

/** How alike the first definitions of two pieces of source are. */
export const compare = (language: Language, one: string, other: string): Kind | 'different' => {
	const first = normalOf(language, one);
	const second = normalOf(language, other);

	if (first.exact === second.exact) {
		return 'exact';
	}

	return first.renamed === second.renamed
		? 'renamed'
		: first.loose === second.loose
			? 'nearly'
			: 'different';
};

/** A function to make copies of. */
export const total = (
	name: string,
	item = 'item',
): string => `export const ${name} = (basket: Basket) => {
	const prices = basket.items.map(${item} => ${item}.price * ${item}.count);
	const before = prices.reduce((sum, price) => sum + price, 0);
	const discount = basket.code ? before * basket.code.off : 0;
	return Math.round(before - discount);
};
`;

/** Another. */
export const names = (
	name: string,
): string => `export const ${name} = (people: Person[], most: number) => {
	const sorted = people.toSorted((a, b) => a.joined - b.joined);
	const shown = sorted.slice(0, most).map(person => person.first + ' ' + person.last);
	return sorted.length > most ? shown.join(', ') + ' and others' : shown.join(', ');
};
`;

import {readFileSync, statSync} from 'node:fs';
import {basename, join, posix} from 'node:path';
import type {Used} from './config.ts';
import {foldersAbove, folderOf} from './files.ts';
import {forestIn} from './forest.ts';
import {matcher} from './glob.ts';
import {gleamModule, moduleAt} from './links.ts';
import type {Manifest} from './manifests.ts';
import {pack, type Definition, type Module} from './module.ts';
import {parse} from './read.ts';
import type {Project} from './samey.ts';
import {isTestFile} from './tests.ts';
import type {Thing, Uses} from './uses.ts';
import {languageOf} from './written.ts';

/** What's used without any code that samey reads saying so. */
type Entries = {
	readonly code: readonly Thing[];
	/** What's only used by tests. */
	readonly tests: readonly Thing[];
	/** What the config says is used, that isn't there. */
	readonly stale: readonly Used[];
};

/** Files bigger than this are data. */
const BIGGEST = 256 * 1024;

const textOf = (root: string, path: string): string | null => {
	const stat = statSync(join(root, path), {throwIfNoEntry: false});
	return stat?.isFile() === true && stat.size <= BIGGEST
		? readFileSync(join(root, path), 'utf8')
		: null;
};

/** Code that samey doesn't look for copies in, but that uses other code. */
export const outsidersIn = ({root, files, modules}: Project): Module[] => {
	const known = new Set(modules.map(module => module.path));

	return files.flatMap(path => {
		const language = known.has(path) ? null : languageOf(path);
		const text = language === null ? null : textOf(root, path);
		const parsed = text === null ? null : parse(path, text);

		if (language === null || text === null || parsed?.tag !== 'read') {
			return [];
		}

		const {outline, buffer} = pack(parsed.read);
		return [
			{
				...outline,
				path,
				language,
				forest: forestIn(buffer, 0, outline.count, outline.big),
				text: () => text,
			},
		];
	});
};

/** A module that's started, and whether what it gives is used too. */
type Started = {readonly module: Module; readonly isOpen: boolean};

const PATHS = /[\w@.*~/-]*[\w*-]\.[cm]?[jt]sx?(?![\w.])|(?<=['"])\.{1,2}\/[^'"\s]+(?=['"])/g;
/** What comes after these is run. */
const RUN = /\b(?:bun|bunx|node|deno|tsx)\s+(?:run\s+)?([\w@./-]+)/g;
const TEXTS =
	/\.(json|jsonc|json5|ya?ml|toml|html?|sh|bash|zsh|mk|mdx?|vue|svelte|astro|rb|gradle|kts|plist|cfg|conf|ini)$|(^|\/)([A-Z]\w*file(\.\w+)?|[^./]+)$/;
/** What locks versions, and what says which files to check. */
const LISTS =
	/(^|\/)(bun\.lock|package-lock\.json|pnpm-lock\.yaml|manifest\.toml|(ts|js)config[^/]*\.json|samey\.\w+\.json)$/;

const pathsIn = (path: string, text: string): string[] =>
	path.endsWith('.md')
		? [...text.matchAll(RUN)].flatMap(([, each]) => each ?? [])
		: (text.match(PATHS) ?? []);

/** The modules that files which aren't code name. */
const startedIn = (
	{root, files, modules}: Project,
	manifests: readonly Manifest[],
): readonly Started[] => {
	const byPath = new Map(modules.map(module => [module.path, module]));
	const byName = Map.groupBy(modules, module => basename(module.path));

	const at = (folder: string, written: string): readonly Module[] => {
		const path = written.replace(/^\//, '');
		const folders = [...new Set([folder, ...foldersAbove(`${folder}/`)])];

		if (path.includes('*')) {
			const isMatch = matcher([posix.join(folder, path)]);
			return modules.filter(module => isMatch(module.path));
		}

		const [found] = folders.flatMap(each => moduleAt(byPath, posix.join(each, path)) ?? []);
		const ending = `/${path.replace(/^(\.{1,2}\/)+/, '')}`;
		return found
			? [found]
			: (byName.get(basename(path)) ?? []).filter(
					module => path.includes('/') && module.path.endsWith(ending),
				);
	};

	const named = new Map(manifests.map(manifest => [manifest.path, manifest]));

	return files
		.filter(path => TEXTS.test(path) && !LISTS.test(path))
		.flatMap(path => {
			const manifest = named.get(path);
			const text = manifest ? manifest.strings.join('\n') : (textOf(root, path) ?? '');
			const isOpen = manifest?.isPrivate !== true;
			// A manifest can leave out an ending, and have a pattern.
			const written = manifest
				? [...pathsIn(path, text), ...manifest.strings]
				: pathsIn(path, text).filter(each => !each.includes('*'));
			return [...new Set(written)].flatMap(each =>
				at(folderOf(path), each).map(module => ({module, isOpen})),
			);
		});
};

/** Whether a file says that it's for running, or how. */
const isRun = (module: Module): boolean =>
	module.language === 'typescript' &&
	(/^#!|\bimport\.meta\.main\b|\brequire\.main\b/.test(module.text()) ||
		[...module.text().matchAll(RUN)].some(([, path = '']) =>
			module.path.endsWith(path.replace(/^(\.{0,2}\/)+/, '')),
		));

/** Whether a runner would run what's in a file. */
const isTests = ({path}: Module): boolean =>
	/[._-](test|spec)\.[a-z]+$/.test(path) || /(^|\/)__tests__\//.test(path);

const isGleamTest = ({name, exportedAs}: Definition): boolean =>
	exportedAs !== null && (name === 'main' || /_tests?_?$/.test(name));

const CALLED = /'?\b([a-z][a-z0-9_]*(?:@[a-z0-9_]+)*)'?:'?([a-z]\w*)'?\s*[(/]/g;

/** What Erlang calls in Gleam, or what's handed to it on a command line. */
const calledIn = (
	{root, files, packages}: Project,
	modules: readonly Module[],
	uses: Uses,
): ReadonlyArray<{readonly isTests: boolean; readonly things: readonly Thing[]}> => {
	const byName = new Map(
		modules.flatMap(module => {
			const name = gleamModule(module.path, packages.gleam)?.name;
			return module.language === 'gleam' && name !== undefined ? [[name, module] as const] : [];
		}),
	);

	return files
		.filter(path => /\.([eh]rl|sh|bash|ya?ml)$/.test(path) || /(^|\/)\w*file$/.test(path))
		.flatMap(path =>
			[...(textOf(root, path) ?? '').matchAll(CALLED)].flatMap(([, from = '', name = '']) => {
				const module = byName.get(from.replaceAll('@', '/'));
				return module
					? [
							{
								isTests: isInTests(path) || isInTests(module.path),
								things: uses.given(module, name),
							},
						]
					: [];
			}),
		);
};

const isInTests = (path: string): boolean => isTestFile(path);

/** Everything in a module, and that it's loaded. */
const all = (module: Module): readonly Thing[] => [module, ...module.definitions];

const usedAs = ({files, names}: Used, modules: readonly Module[], uses: Uses): readonly Thing[] => {
	const isIn = matcher(files);
	const some = modules.filter(module => isIn(module.path));

	return names.length === 0
		? some.flatMap(module => [module, ...uses.given(module, '*')])
		: some.flatMap(module =>
				module.definitions.filter(each =>
					[each.name, ...each.alsoNames].some(n => names.includes(n)),
				),
			);
};

/** A package that's there for others, when it's the only one and nothing in it is run. */
const isLibrary = (manifests: readonly Manifest[], modules: readonly Module[]): boolean =>
	manifests.filter(each => each.kind === 'gleam').length === 1 &&
	!modules.some(
		module =>
			module.language === 'gleam' &&
			!isInTests(module.path) &&
			module.definitions.some(each => each.name === 'main'),
	);

export const entriesOf = (
	project: Project,
	outsiders: readonly Module[],
	manifests: readonly Manifest[],
	uses: Uses,
	used: readonly Used[],
): Entries => {
	const {modules} = project;
	const gleam = modules.filter(module => module.language === 'gleam');
	const isLibraryHere = isLibrary(manifests, modules);
	const started = startedIn(project, manifests);
	const called = calledIn(project, gleam, uses);

	const inGleam = gleam.flatMap((module): readonly Thing[] =>
		isInTests(module.path)
			? []
			: module.definitions.filter(
					each => each.exportedAs !== null && (isLibraryHere || each.name === 'main'),
				),
	);

	const code = [
		...started
			.filter(each => !isInTests(each.module.path))
			.flatMap(({module, isOpen}) => [
				module,
				// What starts a file can use its default export.
				...uses.given(module, isOpen ? '*' : 'default'),
			]),
		...modules.filter(module => !isInTests(module.path) && isRun(module)),
		...outsiders.filter(module => !isInTests(module.path)).flatMap(all),
		...called.filter(each => !each.isTests).flatMap(each => each.things),
		...inGleam,
		...used.flatMap(each => usedAs(each, modules, uses)),
	];

	const tests = [
		...modules
			.filter(isTests)
			.flatMap(module =>
				module.language === 'typescript' ? [module, ...uses.given(module, '*')] : [],
			),
		...modules.filter(module => isInTests(module.path) && isRun(module)),
		...started.filter(each => isInTests(each.module.path)).map(each => each.module),
		...outsiders.filter(module => isInTests(module.path)).flatMap(all),
		...called.filter(each => each.isTests).flatMap(each => each.things),
		...gleam
			.filter(module => isInTests(module.path))
			.flatMap(module => module.definitions.filter(isGleamTest)),
	];

	const isThere = ({files, names}: Used): boolean => {
		const isIn = matcher(files);
		const some = project.files.filter(isIn);
		const needs = manifests
			.filter(each => some.includes(each.path))
			.flatMap(each => each.needs.map(need => need.name));
		const defined = modules
			.filter(module => isIn(module.path))
			.flatMap(module => module.definitions.flatMap(each => [each.name, ...each.alsoNames]));
		return some.length > 0 && names.every(name => needs.includes(name) || defined.includes(name));
	};

	return {code, tests, stale: used.filter(each => !isThere(each))};
};

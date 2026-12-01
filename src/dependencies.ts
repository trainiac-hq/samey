import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import type {Used} from './config.ts';
import {foldersAbove} from './files.ts';
import {matcher} from './glob.ts';
import {parseText, type Json} from './json.ts';
import {gleamModule} from './links.ts';
import type {Manifest, Needed} from './manifests.ts';
import type {Module} from './module.ts';
import {packageOf} from './projects.ts';
import type {Project} from './samey.ts';
import {isTestFile} from './tests.ts';
import {languageOf} from './written.ts';

/** A package that's listed and that nothing needs, or only tests do. */
export type Unneeded = {
	readonly manifest: string;
	readonly name: string;
	readonly by: 'nothing' | 'tests';
};

type Dependencies = {
	readonly unneeded: readonly Unneeded[];
	/** Manifests whose packages aren't installed. */
	readonly unknown: readonly string[];
};

const BIGGEST = 256 * 1024;

const readText = (path: string): string => {
	const stat = statSync(path, {throwIfNoEntry: false});
	return stat?.isFile() === true && stat.size <= BIGGEST ? readFileSync(path, 'utf8') : '';
};

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Whether a name is in some text by itself. */
const says = (text: string, name: string): boolean =>
	text.includes(name) && new RegExp(`(?<![\\w@/-])${escaped(name)}(?![\\w-])`).test(text);

const keysOf = (json: Json | undefined): string[] =>
	typeof json === 'object' && json !== null && !(json instanceof Array) ? Object.keys(json) : [];

type Installed = {readonly bins: readonly string[]; readonly peers: readonly string[]};

const installedIn = (root: string, folder: string, name: string): Installed | null => {
	const found = [folder, ...foldersAbove(`${folder}/`)]
		.map(each => join(root, each, 'node_modules', name, 'package.json'))
		.find(path => existsSync(path));
	const parsed = found === undefined ? null : parseText(readFileSync(found, 'utf8'));
	const json = parsed?.tag === 'ok' ? parsed.value : null;

	if (typeof json !== 'object' || json === null || json instanceof Array) {
		return null;
	}

	const object = Object.fromEntries(Object.entries(json));
	const bin = object['bin'];
	return {
		bins: typeof bin === 'string' ? [name.slice(name.lastIndexOf('/') + 1)] : keysOf(bin),
		peers: keysOf(object['peerDependencies']),
	};
};

const isTypes = (name: string): boolean => name.startsWith('@types/');

const TEXT =
	/\.([cm]?[jt]sx?|json|jsonc|ya?ml|toml|html?|css|scss|sh|mdx|vue|svelte|astro|swift|rb|gradle|kts|podspec)$|(^|\/)[^./]+$|(^|\/)\.[\w-]+$/;
const LISTS = /(^|\/)(package\.json|bun\.lock|package-lock\.json|pnpm-lock\.yaml)$/;

const inNode = (
	{root, files, packages}: Project,
	manifest: Manifest,
	manifests: readonly Manifest[],
	modules: readonly Module[],
): Dependencies => {
	const own = files.filter(path => packageOf(packages, path) === manifest.folder);
	const imported = new Set(
		modules
			.filter(
				module =>
					module.language === 'typescript' && packageOf(packages, module.path) === manifest.folder,
			)
			.flatMap(module => [...module.imports, ...module.reexports].map(each => each.from)),
	);
	const implied = new Set([
		...(own.some(path => /(^|\/)tsconfig[^/]*\.json$/.test(path)) ? ['typescript'] : []),
		...(own.some(path => /\.[jt]sx$/.test(path)) ? ['react'] : []),
	]);
	const isImported = ({name}: Needed): boolean =>
		isTypes(name) ||
		implied.has(name) ||
		imported.has(name) ||
		[...imported].some(each => each.startsWith(`${name}/`));
	const others = manifest.needs.filter(need => !isImported(need));

	if (others.length === 0) {
		return {unneeded: [], unknown: []};
	}

	const installed = new Map(
		manifest.needs.map(({name}) => [name, installedIn(root, manifest.folder, name)]),
	);
	const above = new Set(['', ...foldersAbove(manifest.path)]);
	// Scripts are run from further up too.
	const scripts = manifests
		.filter(each => each.kind === 'node' && (each === manifest || above.has(each.folder)))
		.flatMap(each => each.strings);
	const peers = new Set([...installed.values()].flatMap(each => each?.peers ?? []));
	const texts = (paths: readonly string[]): string[] =>
		paths
			.filter(path => TEXT.test(path) && !LISTS.test(path))
			.map(path => readText(join(root, path)));
	const isSaidIn =
		(text: string) =>
		({name}: Needed): boolean =>
			[name, ...(installed.get(name)?.bins ?? [])].some(each => says(text, each));
	// Code comes last because there's the most of it.
	const unneeded = [
		() => scripts,
		() => texts(files.filter(path => path.startsWith('.github/'))),
		() => texts(own.filter(path => languageOf(path) === null)),
		() => texts(own.filter(path => languageOf(path) !== null)),
	].reduce<readonly Needed[]>(
		(left, some) => {
			const isSaid = isSaidIn(left.length === 0 ? '' : some().join('\n'));
			return left.filter(need => !isSaid(need));
		},
		others.filter(need => !peers.has(need.name)),
	);
	// What isn't installed may need the others, or be there for a command of its own.
	const isKnown = manifest.needs.every(({name}) => isTypes(name) || installed.get(name));

	return isKnown
		? {
				unneeded: unneeded.map(({name}) => ({manifest: manifest.path, name, by: 'nothing'})),
				unknown: [],
			}
		: {unneeded: [], unknown: unneeded.length > 0 ? [manifest.path] : []};
};

/** The files under a folder, by their paths in it. */
const filesUnder = (folder: string): string[] =>
	existsSync(folder)
		? readdirSync(folder, {recursive: true, withFileTypes: true})
				.filter(each => each.isFile())
				.map(each => join(each.parentPath, each.name).slice(folder.length + 1))
		: [];

/** What a Gleam package gives: its modules, and Erlang's. */
type Gives = {readonly gleam: ReadonlySet<string>; readonly erlang: readonly string[]};

const givesOf = (paths: readonly string[]): Gives => ({
	gleam: new Set(
		paths.filter(path => path.endsWith('.gleam')).map(path => path.slice(0, -'.gleam'.length)),
	),
	erlang: paths.flatMap(path => /([^/]+)\.(?:erl|ex|app\.src)$/.exec(path)?.[1] ?? []),
});

const inGleam = (
	{root, files, packages}: Project,
	manifest: Manifest,
	manifests: readonly Manifest[],
	modules: readonly Module[],
): Dependencies => {
	const built = manifests
		.filter(each => each.kind === 'gleam')
		.map(each => join(root, each.folder, 'build/packages'));
	const gives = new Map(
		manifest.needs.map(({name, folder}) => {
			const at = [
				...(folder === null ? [] : [join(root, folder, 'src')]),
				...built.map(each => join(each, name, 'src')),
			].find(each => existsSync(each));
			return [name, at === undefined ? null : givesOf(filesUnder(at))];
		}),
	);
	const prefix = manifest.folder === '' ? '' : `${manifest.folder}/`;
	const own = modules.filter(
		module => gleamModule(module.path, packages.gleam)?.folder === manifest.folder,
	);
	const isSource = (path: string): boolean => path.startsWith(`${prefix}src/`);

	const importing = (isWanted: (path: string) => boolean): ReadonlySet<string> =>
		new Set(
			own
				.filter(module => isWanted(module.path))
				.flatMap(module => module.imports.map(each => each.from)),
		);
	const textIn = (isWanted: (path: string) => boolean): string =>
		[
			...own.filter(module => isWanted(module.path)).map(module => module.text()),
			...files
				.filter(path => /\.[eh]rl$/.test(path) && path.startsWith(prefix) && isWanted(path))
				.map(path => readText(join(root, path))),
		].join('\n');

	const inSource = importing(isSource);
	const inRest = importing(path => !isSource(path));
	const sourceText = textIn(isSource);
	const restText = textIn(path => !isSource(path));
	const said = manifest.strings;

	const isUsed = ({name}: Needed, imported: ReadonlySet<string>, text: string): boolean => {
		const found = gives.get(name);
		return (
			!found ||
			said.includes(name) ||
			[...found.gleam].some(each => imported.has(each)) ||
			found.erlang.some(each => says(text, each))
		);
	};

	return {
		unneeded: manifest.needs.flatMap((need): Unneeded[] => {
			const isShipped = isUsed(need, inSource, sourceText);
			const isTested = isUsed(need, inRest, restText);

			return isShipped || (need.isDev && isTested)
				? []
				: [{manifest: manifest.path, name: need.name, by: isTested ? 'tests' : 'nothing'}];
		}),
		unknown: manifest.needs.some(need => !gives.get(need.name)) ? [manifest.path] : [],
	};
};

export const dependenciesIn = (
	project: Project,
	manifests: readonly Manifest[],
	modules: readonly Module[],
	used: readonly Used[],
): Dependencies => {
	const found = manifests
		.filter(manifest => manifest.needs.length > 0 && !isTestFile(manifest.path))
		.map(manifest =>
			manifest.kind === 'gleam'
				? inGleam(project, manifest, manifests, modules)
				: inNode(project, manifest, manifests, modules),
		);
	const isSaid = ({manifest, name}: Unneeded): boolean =>
		used.some(each => each.names.includes(name) && matcher(each.files)(manifest));

	return {
		unneeded: found.flatMap(each => each.unneeded).filter(each => !isSaid(each)),
		unknown: found.flatMap(each => each.unknown),
	};
};

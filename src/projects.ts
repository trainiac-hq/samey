import {basename} from 'node:path';
import {foldersAbove, folderOf} from './files.ts';
import type {Links} from './links.ts';
import type {Module} from './module.ts';

/** The packages in a repository. */
export type Packages = {
	/** The folders with a `package.json` or a `gleam.toml`. */
	readonly all: ReadonlySet<string>;
	readonly gleam: readonly string[];
	/** The folders that names are looked up from: those with a `package.json` or a `tsconfig.json`. */
	readonly bases: ReadonlySet<string>;
	/** The folders that packages are installed in: those with a lockfile. */
	readonly installs: ReadonlySet<string>;
};

const LOCKFILE =
	/(^|\/)(bun\.lockb?|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/;

const foldersWith = (paths: readonly string[], name: string): string[] =>
	paths.filter(path => basename(path) === name).map(folderOf);

export const packagesIn = (paths: readonly string[]): Packages => {
	const gleam = foldersWith(paths, 'gleam.toml');
	const node = foldersWith(paths, 'package.json');

	return {
		all: new Set([...gleam, ...node]),
		gleam,
		bases: new Set([...node, ...foldersWith(paths, 'tsconfig.json')]),
		installs: new Set(paths.filter(path => LOCKFILE.test(path)).map(folderOf)),
	};
};

/** The package a file is in, by its folder. */
export const packageOf = (packages: Packages, path: string): string =>
	foldersAbove(path).find(folder => packages.all.has(folder)) ?? '';

/** The folder that the packages a file imports are installed in. */
export const installOf = (packages: Packages, path: string): string =>
	foldersAbove(path).find(folder => packages.installs.has(folder)) ?? '';

export type Reach = {
	readonly packageOf: (module: Module) => string;
	/** Whether code in one package already imports some from another. */
	readonly reaches: (from: string, to: string) => boolean;
	/** The packages that code in all of some already imports from, or is in. */
	readonly shared: (packages: readonly string[]) => readonly string[];
};

export const reachOf = (packages: Packages, modules: readonly Module[], links: Links): Reach => {
	const folders = new Map(modules.map(module => [module, packageOf(packages, module.path)]));
	const folder = (module: Module): string =>
		folders.get(module) ?? packageOf(packages, module.path);
	const reached = {
		of: null as ReadonlyMap<string, ReadonlySet<string>> | null,
	};

	const find = (): ReadonlyMap<string, ReadonlySet<string>> =>
		modules.reduce((found, module) => {
			const from = folder(module);
			const list = found.get(from) ?? new Set();
			links.importsOf(module).forEach(each => list.add(folder(each)));
			found.set(from, list);
			return found;
		}, new Map<string, Set<string>>());

	const reaches = (from: string, to: string): boolean => {
		reached.of ??= find();
		return from === to || reached.of.get(from)?.has(to) === true;
	};

	return {
		packageOf: folder,
		reaches,
		shared: ours => [...packages.all].filter(to => ours.every(from => reaches(from, to))),
	};
};

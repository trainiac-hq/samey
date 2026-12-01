import {posix} from 'node:path';
import {folderOf} from './files.ts';
import {IS} from './forest.ts';
import type {Links} from './links.ts';
import type {Definition, Module, Reexport, Use} from './module.ts';

/** A definition, or a module, which is used when it's loaded. */
export type Thing = Definition | Module;

export const isModule = (thing: Thing): thing is Module => 'path' in thing;

export type Uses = {
	/** What a thing uses, right away. */
	readonly of: (thing: Thing) => readonly Thing[];
	/** The modules a module means by a name. There's one for each platform it's written for. */
	readonly modules: (module: Module, from: string) => readonly Module[];
	/** What a module gives by a name, its own or another's. It's `*` for all of it. */
	readonly given: (module: Module, name: string) => readonly Definition[];
	/** The module a definition is in. */
	readonly home: (definition: Definition) => Module | undefined;
	/** Whether anything that's been followed wanted a name of a module. */
	readonly isWanted: (module: Module, name: string) => boolean;
};

const PLATFORM = /\.(ios|android|native|web|windows|macos)(?=\.[cm]?[jt]sx?$)/;

/** A path without its ending, or the platform it's for. */
const stemOf = (path: string): string =>
	path.replace(PLATFORM, '').replace(/(\.d)?\.[cm]?[jt]sx?$/, '');

/** What's loaded by its path: a worker, or something that's only imported later. */
const LATER =
	/(?<!\bfrom\s*)(?<!\bimport\s*)(['"`])(\.{1,2}\/[^'"`\n]+)\1|\b(?:import|require)\(\s*(['"`])([^'"`\n]+)\3/g;

/** What's imported for what it does. */
const BARE = /\bimport\s*(['"])([^'"\n]+)\1/g;

const once = <K extends object, V>(work: (key: K) => V): ((key: K) => V) => {
	const known = new WeakMap<K, V>();

	return key => {
		const found = known.get(key);

		if (found !== undefined) {
			return found;
		}

		const value = work(key);
		known.set(key, value);
		return value;
	};
};

const keyOf = ({name, from}: Use): string => `${from}\n${name}`;

/** Whether working out a constant calls anything, so that it may do something. */
const runs = ({forest: {marks, next}}: Module, {role, node}: Definition): boolean => {
	const after = {function: node};

	return (
		(role === 'constant' || role === 'variable') &&
		marks.subarray(node, next[node]).some((mark, index) => {
			const isInside = node + index < after.function;

			if (!isInside && mark === IS.function) {
				after.function = next[node + index] ?? 0;
			}

			return !isInside && (mark === IS.call || mark === IS.new);
		})
	);
};

export const usesOf = (modules: readonly Module[], links: Links): Uses => {
	const homes = new Map(
		modules.flatMap(module => module.definitions.map(each => [each, module] as const)),
	);
	const byStem = Map.groupBy(
		modules.filter(module => module.language === 'typescript'),
		module => stemOf(module.path),
	);

	const found = (module: Module, from: string): readonly Module[] => {
		const one = links.resolve(module, from);

		if (one) {
			return byStem.get(stemOf(one.path)) ?? [one];
		}

		const path = stemOf(posix.join(folderOf(module.path), from));
		return from.startsWith('.') && module.language === 'typescript'
			? (byStem.get(path) ?? byStem.get(`${path}/index`) ?? [])
			: [];
	};

	const named = once((module: Module) => {
		const all = module.definitions.flatMap(definition =>
			[definition.name, ...definition.alsoNames].map(name => ({name, definition})),
		);
		return Map.groupBy(all, each => each.name);
	});

	const own = (module: Module, name: string): readonly Definition[] =>
		(named(module).get(name) ?? []).map(each => each.definition);

	const onward = (
		module: Module,
		{name, exportedAs, from}: Reexport,
		wanted: string,
		seen: readonly string[],
	): readonly Definition[] => {
		if (exportedAs !== '*' && wanted !== '*' && exportedAs !== wanted) {
			return [];
		}

		if (from !== '') {
			const inside = exportedAs === '*' ? wanted : name;
			return found(module, from).flatMap(target => giving(target, inside, seen));
		}

		const imported = module.imports.find(each => each.local === name);
		return imported
			? found(module, imported.from).flatMap(target => giving(target, imported.name, seen))
			: own(module, name);
	};

	const wanted = new Set<string>();

	const giving = (module: Module, name: string, seen: readonly string[]): readonly Definition[] => {
		const key = `${module.path} ${name}`;

		if (seen.includes(key)) {
			return [];
		}

		wanted.add(key);
		const before = [...seen, key];
		return [
			...(name === '*'
				? module.definitions.filter(each => each.exportedAs !== null)
				: module.language === 'gleam'
					? own(module, name)
					: module.definitions.filter(each => each.exportedAs === name)),
			...module.reexports.flatMap(each => onward(module, each, name, before)),
		];
	};

	const given = (module: Module, name: string): readonly Definition[] => giving(module, name, []);

	const locals = once(
		(module: Module) => new Map(module.imports.map(each => [keyOf(each), each.local] as const)),
	);

	const meant = (module: Module, use: Use): readonly Definition[] => {
		if (use.from === '') {
			return own(module, use.name);
		}

		// A type can have the name of something that's imported.
		const local = locals(module).get(keyOf(use));
		return [
			...found(module, use.from).flatMap(target => given(target, use.name)),
			...(local === undefined ? [] : own(module, local)),
		];
	};

	const meanings = once((module: Module) => module.names.map(use => meant(module, use)));

	const under = (module: Module, node: number): readonly Definition[] => {
		const {marks, next, refs} = module.forest;
		const all = new Set<number>();

		marks.subarray(node, next[node]).forEach((mark, index) => {
			if (mark === IS.outer) {
				all.add(refs[node + index] ?? 0);
			}
		});

		return [...all].flatMap(ref => meanings(module)[ref] ?? []);
	};

	/** What a module uses when it's loaded. Nothing in Gleam runs then. */
	const loading = (module: Module): readonly Thing[] => {
		if (module.language === 'gleam') {
			return [];
		}

		const inTrees = new Set(module.names.map(keyOf));
		const from = new Set(module.names.map(each => each.from));
		const text = module.text();
		const later = [...text.matchAll(LATER)].flatMap(([, , path, , name]) =>
			found(module, path ?? name ?? ''),
		);

		return [
			...[...module.imports, ...module.reexports].flatMap(each => found(module, each.from)),
			...[...text.matchAll(BARE)].flatMap(([, , path = '']) => found(module, path)),
			...module.script.flatMap(node => under(module, node)),
			...module.besides.flatMap(use => meant(module, use)),
			...module.definitions
				.filter(each => runs(module, each))
				.flatMap(each => under(module, each.node)),
			// What's only named where the trees don't reach, like a `declare`.
			...module.imports
				.filter(each => (each.name === '*' ? !from.has(each.from) : !inTrees.has(keyOf(each))))
				.flatMap(each => meant(module, each)),
			...later.flatMap(target => [target, ...given(target, '*')]),
		];
	};

	const using = once((thing: Thing): readonly Thing[] => {
		if (isModule(thing)) {
			return loading(thing);
		}

		const module = homes.get(thing);
		return module
			? [module, ...under(module, thing.node), ...thing.besides.flatMap(use => meant(module, use))]
			: [];
	});

	return {
		of: using,
		modules: found,
		given,
		home: definition => homes.get(definition),
		isWanted: (module, name) =>
			wanted.has(`${module.path} ${name}`) || wanted.has(`${module.path} *`),
	};
};

/** Some things, and all that they use. */
export const reach = (things: readonly Thing[], {of}: Uses): ReadonlySet<Thing> => {
	const seen = new Set<Thing>();

	const visit = (some: readonly Thing[]): void => {
		const fresh = [...new Set(some)].filter(each => !seen.has(each));

		if (fresh.length > 0) {
			fresh.forEach(each => seen.add(each));
			visit(fresh.flatMap(of));
		}
	};

	visit(things);
	return seen;
};

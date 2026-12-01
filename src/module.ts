import {plant, type Forest} from './forest.ts';
import type {Span, Tree} from './tree.ts';

export type Language = 'typescript' | 'gleam';

/** A name in another module. It's `*` for all of it and `default` for its default export. */
export type Use = {readonly name: string; readonly from: string};

export type Import = Use & {readonly local: string};

/**
 * `export {name as exportedAs} from 'from'`, with `*` for both when it's
 * everything, and nothing for `from` when it's a name in the file.
 */
export type Reexport = {
	readonly name: string;
	readonly exportedAs: string;
	readonly from: string;
};

type Described = Span & {
	readonly name: string;
	readonly role: 'function' | 'class' | 'type' | 'constant' | 'variable';
	/** What other modules import it as, if they can. */
	readonly exportedAs: string | null;
	/** Other names that come with it: a Gleam type's constructors. */
	readonly alsoNames: readonly string[];
	/** Names in what's left out of its tree: the types that functions say they return. */
	readonly besides: readonly Use[];
};

/** Something at the top of a file, as a front end gives it. */
export type Declared = Described & {readonly tree: Tree};

/** Something at the top of a file. */
export type Definition = Described & {readonly node: number};

/** A file, as a front end gives it. */
export type Read = {
	readonly definitions: readonly Declared[];
	/** What runs when the module loads, in order. */
	readonly script: readonly Tree[];
	/** Names in what's left out of that. */
	readonly besides: readonly Use[];
	readonly imports: readonly Import[];
	readonly reexports: readonly Reexport[];
};

export type Parsed =
	{readonly tag: 'read'; readonly read: Read} | {readonly tag: 'unreadable'; readonly why: string};

/** What's known of a file besides its trees. */
export type Outline = {
	readonly definitions: readonly Definition[];
	/** Where what runs when the module loads starts, in order. */
	readonly script: readonly number[];
	/** Names in what's left out of that. */
	readonly besides: readonly Use[];
	readonly imports: readonly Import[];
	readonly reexports: readonly Reexport[];
	/** The names its outer nodes stand for. */
	readonly names: readonly Use[];
	/** How many nodes there are, and how many are big. */
	readonly count: number;
	readonly big: number;
};

/** A file, with its trees in a row. */
export type Module = Outline & {
	readonly path: string;
	readonly language: Language;
	readonly forest: Forest;
	readonly text: () => string;
};

/** A file that's ready to be kept or handed over. */
export type Packed = {readonly outline: Outline; readonly buffer: ArrayBuffer};

/** The names from outside in some trees. */
export const usesIn = (trees: readonly Tree[]): Use[] =>
	trees.flatMap(tree => {
		switch (tree.role) {
			case 'outer':
				return [{name: tree.name, from: tree.from}];
			case 'branch':
				return usesIn(tree.children);
			case 'local':
			case 'literal':
				return [];
		}
	});

export const pack = ({definitions, script, besides, imports, reexports}: Read): Packed => {
	const {buffer, count, big, roots, names} = plant([
		...definitions.map(each => each.tree),
		...script,
	]);

	return {
		outline: {
			definitions: definitions.map(
				({name, role, exportedAs, alsoNames, besides, start, end}, index): Definition => ({
					name,
					role,
					exportedAs,
					alsoNames,
					besides,
					start,
					end,
					node: roots[index] ?? 0,
				}),
			),
			script: roots.slice(definitions.length),
			besides,
			imports,
			reexports,
			names,
			count,
			big,
		},
		buffer,
	};
};

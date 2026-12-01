import type {Use} from './module.ts';
import type {Sort, Tree} from './tree.ts';
import {unfold} from './unfold.ts';

/** What a node is, as far as anything after parsing needs to know. */
const MARKS = [
	// Leaves
	'local',
	'outer',
	'string',
	'number',
	'boolean',
	'regex',
	// Branches, by their sort
	'function',
	'class',
	'block',
	'sequence',
	'statement',
	'expression',
	'type',
	'part',
	// Statements
	'let',
	'named type',
	'return',
	'throw',
	'jump',
	'loop',
	'assert',
	// Expressions
	'call',
	'new',
	'member',
	'index',
	'assign',
	'jsx',
	'list',
	'object',
	// Types
	'record',
	'union',
	// Parts
	'params',
	'each',
	'catch',
	'patterns',
	'type parameters',
	'typed',
	'returns',
	'property',
	'method',
	'arm',
	'this',
] as const;

type Mark = (typeof MARKS)[number];

const CODES = new Map<string, number>(MARKS.map((mark, code) => [mark, code]));

const codeOf = (mark: Mark): number => CODES.get(mark) ?? 0;

/** The number each mark is kept as. */
export const IS = {
	local: codeOf('local'),
	outer: codeOf('outer'),
	string: codeOf('string'),
	regex: codeOf('regex'),
	function: codeOf('function'),
	class: codeOf('class'),
	block: codeOf('block'),
	sequence: codeOf('sequence'),
	let: codeOf('let'),
	namedType: codeOf('named type'),
	return: codeOf('return'),
	throw: codeOf('throw'),
	jump: codeOf('jump'),
	loop: codeOf('loop'),
	assert: codeOf('assert'),
	call: codeOf('call'),
	new: codeOf('new'),
	member: codeOf('member'),
	index: codeOf('index'),
	assign: codeOf('assign'),
	jsx: codeOf('jsx'),
	list: codeOf('list'),
	object: codeOf('object'),
	record: codeOf('record'),
	union: codeOf('union'),
	part: codeOf('part'),
	params: codeOf('params'),
	each: codeOf('each'),
	catch: codeOf('catch'),
	patterns: codeOf('patterns'),
	typeParameters: codeOf('type parameters'),
	typed: codeOf('typed'),
	returns: codeOf('returns'),
	property: codeOf('property'),
	method: codeOf('method'),
	arm: codeOf('arm'),
	this: codeOf('this'),
} as const;

const SORTS: Readonly<Record<Mark, Sort | 'leaf'>> = {
	'local': 'leaf',
	'outer': 'leaf',
	'string': 'leaf',
	'number': 'leaf',
	'boolean': 'leaf',
	'regex': 'leaf',
	'function': 'function',
	'class': 'class',
	'block': 'block',
	'sequence': 'sequence',
	'statement': 'statement',
	'expression': 'expression',
	'type': 'type',
	'part': 'part',
	'let': 'statement',
	'named type': 'statement',
	'return': 'statement',
	'throw': 'statement',
	'jump': 'statement',
	'loop': 'statement',
	'assert': 'statement',
	'call': 'expression',
	'new': 'expression',
	'member': 'expression',
	'index': 'expression',
	'assign': 'expression',
	'jsx': 'expression',
	'list': 'expression',
	'object': 'expression',
	'record': 'type',
	'union': 'type',
	'params': 'part',
	'each': 'part',
	'catch': 'part',
	'patterns': 'part',
	'type parameters': 'part',
	'typed': 'part',
	'returns': 'part',
	'property': 'part',
	'method': 'part',
	'arm': 'part',
	'this': 'part',
};

export const sortOf = (code: number): Sort | 'leaf' => SORTS[MARKS[code] ?? 'part'];

/**
 * A file's trees in a row. Each node comes before what's under it, so a whole
 * tree is a stretch, and so are some trees side by side.
 */
export type Forest = {
	readonly marks: Uint8Array;
	/** The node after everything that's under a node. */
	readonly next: Uint32Array;
	readonly starts: Uint32Array;
	readonly ends: Uint32Array;
	readonly weights: Uint32Array;
	/** What's always compared: a branch's kind and text, a name, or a literal. */
	readonly own: Uint32Array;
	readonly exact: Uint32Array;
	readonly loose: Uint32Array;
	/** Which name a local or an outer stands for. */
	readonly refs: Uint32Array;
	/** The nodes with at least `BIG` nodes under them, in order. */
	readonly big: Uint32Array;
};

/** Nothing smaller is looked at by itself. */
export const BIG = 10;

const WORDS = 8;

/** How many bytes a forest of `count` nodes needs, so many of which are big. */
const bytesFor = (count: number, big: number): number => (count * WORDS + big) * 4 + count;

/** The forest that some bytes are. */
export const forestIn = (
	buffer: ArrayBuffer,
	offset: number,
	count: number,
	big: number,
): Forest => {
	const word = (index: number): Uint32Array =>
		new Uint32Array(buffer, offset + index * count * 4, count);

	return {
		next: word(0),
		starts: word(1),
		ends: word(2),
		weights: word(3),
		own: word(4),
		exact: word(5),
		loose: word(6),
		refs: word(7),
		big: new Uint32Array(buffer, offset + WORDS * count * 4, big),
		marks: new Uint8Array(buffer, offset + (WORDS * count + big) * 4, count),
	};
};

type Counted = {nodes: number; big: number};

const countNodes = (trees: readonly Tree[], counted: Counted): Counted => {
	trees.forEach(tree => {
		counted.nodes += 1;
		counted.big += tree.weight >= BIG ? 1 : 0;

		if (tree.role === 'branch') {
			countNodes(tree.children, counted);
		}
	});

	return counted;
};

type Planted = {
	readonly buffer: ArrayBuffer;
	readonly count: number;
	readonly big: number;
	/** The node each tree starts at. */
	readonly roots: readonly number[];
	/** The names its outers stand for. */
	readonly names: readonly Use[];
};

/** Puts some trees in a row. */
export const plant = (trees: readonly Tree[]): Planted => {
	const {nodes: count, big} = countNodes(trees, {nodes: 0, big: 0});
	const buffer = new ArrayBuffer(bytesFor(count, big));
	const forest = forestIn(buffer, 0, count, big);
	const refs = new Map<string, number>();
	const names: Use[] = [];
	const at = {node: 0, big: 0};

	const refOf = (name: string, from: string): number => {
		const key = `${from}\n${name}`;
		const known = refs.get(key);

		if (known !== undefined) {
			return known;
		}

		refs.set(key, names.length);
		names.push({name, from});
		return names.length - 1;
	};

	const put = (tree: Tree): void => {
		const node = at.node;
		at.node += 1;
		forest.starts[node] = tree.start;
		forest.ends[node] = tree.end;
		forest.weights[node] = tree.weight;
		forest.own[node] = tree.own;
		forest.exact[node] = tree.exact;
		forest.loose[node] = tree.loose;

		if (tree.weight >= BIG) {
			forest.big[at.big] = node;
			at.big += 1;
		}

		switch (tree.role) {
			case 'local':
				forest.marks[node] = IS.local;
				forest.refs[node] = tree.binding;
				break;
			case 'outer':
				forest.marks[node] = IS.outer;
				forest.refs[node] = refOf(tree.name, tree.from);
				break;
			case 'literal':
				forest.marks[node] = CODES.get(tree.kind) ?? IS.string;
				break;
			case 'branch':
				forest.marks[node] = CODES.get(tree.kind) ?? codeOf(tree.sort);
				tree.children.forEach(put);
				break;
		}

		forest.next[node] = at.node;
	};

	const roots = trees.map(tree => {
		const root = at.node;
		put(tree);
		return root;
	});

	return {buffer, count, big, roots, names};
};

/** The nodes right under a node. */
export const childrenOf = (forest: Forest, node: number): number[] => {
	const end = forest.next[node] ?? 0;

	return unfold(node + 1 < end ? node + 1 : null, child => {
		const after = forest.next[child] ?? end;
		return after < end ? after : null;
	});
};

/** Whether any node of a tree passes. */
export const anyIn = (forest: Forest, node: number, test: (node: number) => boolean): boolean =>
	forest.marks.subarray(node, forest.next[node]).some((_mark, at) => test(node + at));

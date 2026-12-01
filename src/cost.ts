import {anyIn, childrenOf, IS, type Forest} from './forest.ts';
import type {Piece} from './pieces.ts';

/** What taking some code out into a function of its own would need. */
export type Needs = {
	/** Locals from around it, by what they're called, which would be parameters. */
	readonly inputs: readonly string[];
	/** Locals it makes that are used after it, which it would have to return. */
	readonly outputs: readonly string[];
	/** Whether it can't be taken out as it is: it returns early, or assigns to what's around it. */
	readonly isStuck: boolean;
};

/** Locals by their binding, with a node that names each. */
type Locals = Map<number, number>;

const localsIn = (forest: Forest, node: number, into: Locals): Locals => {
	forest.marks.subarray(node, forest.next[node]).forEach((mark, index) => {
		const ref = forest.refs[node + index] ?? 0;

		if (mark === IS.local && !into.has(ref)) {
			into.set(ref, node + index);
		}
	});
	return into;
};

const localsInAll = (forest: Forest, nodes: readonly number[]): Locals =>
	nodes.reduce<Locals>((into, node) => localsIn(forest, node, into), new Map());

/** The nodes right under a node that are where locals are made. */
const makersUnder = (forest: Forest, node: number): readonly number[] => {
	switch (forest.marks[node]) {
		case IS.let:
		case IS.namedType:
			return childrenOf(forest, node).slice(0, 1);
		case IS.catch:
			return childrenOf(forest, node).slice(0, -1);
		case IS.params:
		case IS.each:
		case IS.patterns:
		case IS.typeParameters:
			return childrenOf(forest, node);
		default:
			return [];
	}
};

const madeIn = (forest: Forest, node: number, into: Locals): Locals => {
	forest.marks
		.subarray(node, forest.next[node])
		.forEach((_mark, index) =>
			makersUnder(forest, node + index).forEach(maker => localsIn(forest, maker, into)),
		);
	return into;
};

/** Whether something in it passes, leaving out what's in functions of its own. */
const anyHere = (forest: Forest, node: number, test: (mark: number) => boolean): boolean => {
	const mark = forest.marks[node] ?? 0;
	return (
		test(mark) ||
		(mark !== IS.function && childrenOf(forest, node).some(child => anyHere(forest, child, test)))
	);
};

const leavesEarly = ({module, sort, nodes, after}: Piece): boolean => {
	const {forest} = module;
	const last = forest.marks[nodes.at(-1) ?? 0];
	const isAtEnd =
		sort === 'statements' && (after.length === 0 || last === IS.return || last === IS.throw);
	const returns = nodes.some(node => anyHere(forest, node, mark => mark === IS.return));
	const jumps = nodes.some(
		node => forest.marks[node] !== IS.loop && anyHere(forest, node, mark => mark === IS.jump),
	);

	return (returns && !isAtEnd) || jumps;
};

const assigns = ({module, nodes}: Piece, made: Locals): boolean =>
	nodes.some(node =>
		anyIn(module.forest, node, each => {
			const {marks, refs} = module.forest;
			return (
				marks[each] === IS.assign && marks[each + 1] === IS.local && !made.has(refs[each + 1] ?? 0)
			);
		}),
	);

const usesThis = ({module, nodes}: Piece): boolean =>
	nodes.some(node => anyHere(module.forest, node, mark => mark === IS.this));

/** The name that some source starts with. */
export const nameAt = (text: string, start: number): string =>
	/^[\p{L}\p{N}_$#]+/u.exec(text.slice(start, start + 100))?.[0] ?? '';

export const needsOf = (piece: Piece): Needs => {
	const {module, nodes, after, sort} = piece;
	const {forest} = module;
	const isWhole = sort === 'function' || sort === 'class' || sort === 'type';
	// A step's node is the whole call, so what it's called on counts as its own.
	const used = piece.stretches.reduce<Locals>((into, {from, to}) => {
		forest.marks.subarray(from, to).forEach((mark, index) => {
			const ref = forest.refs[from + index] ?? 0;

			if (mark === IS.local && !into.has(ref)) {
				into.set(ref, from + index);
			}
		});
		return into;
	}, new Map());
	const made = nodes.reduce<Locals>((into, node) => madeIn(forest, node, into), new Map());
	const later = localsInAll(forest, after);
	const madeHere = localsInAll(
		forest,
		nodes.flatMap(node => makersUnder(forest, node)),
	);
	const named = (node: number): string => nameAt(module.text(), forest.starts[node] ?? 0);

	return {
		inputs: [
			...(sort === 'steps' ? ['what they start from'] : []),
			...(!isWhole && usesThis(piece) ? ['this'] : []),
			...[...used].flatMap(([ref, node]) => (made.has(ref) ? [] : [named(node)])),
		],
		outputs: [...madeHere].flatMap(([ref, node]) => (later.has(ref) ? [named(node)] : [])),
		isStuck: !isWhole && (leavesEarly(piece) || assigns(piece, made)),
	};
};

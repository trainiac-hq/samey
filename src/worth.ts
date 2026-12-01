import {childrenOf, IS, sortOf, type Forest} from './forest.ts';
import type {Copy} from './findings.ts';
import type {Sharing} from './imports.ts';
import type {Definition, Module} from './module.ts';
import type {Piece, Smallest} from './pieces.ts';
import {isTestFile} from './tests.ts';

// These were picked by reading what they let through, by hand, on real code
// in both languages, and keeping to where people would want it merged. All
// are counted in nodes of the tree.

/** A whole function or type has to be this big. */
const WHOLE = 12;
/** Small things with different names probably mean different things, up to this big. */
const NAMED_APART = 20;
/** Anything that would have to be taken out of somewhere has to be this big. */
const PART = 24;
/** Copies that aren't quite the same have to be this big. */
const NEARLY = 40;
/** What tests do has to be this big. */
const DONE_IN_A_TEST = 60;
/** What a function says it returns isn't in its tree, but it goes when it does. */
const RETURNS = 2;
/** Nothing smaller can be worth it. */
export const SMALLEST: Smallest = {whole: WHOLE - RETURNS, part: PART, nearly: NEARLY};

/** How much more a part has to save when it isn't to the letter. */
const RENAMED = 1.5;
/** How much more some items or steps have to save, being only a piece of something. */
const FRAGMENT = 1.5;
/** How much more a part has to save in tests, where saying things twice is often clearer. */
const IN_TESTS = 2.25;
/** How much more it has to save when it's what the tests themselves do. */
const IN_A_TEST = 6;
/** How much more something has to save when it would be made public only for a test. */
const FOR_TESTS = 3;

/** Everything that differs has to be paid for by this many nodes that don't. */
const NODES_A_DIFFERENCE = 20;

/** Nobody wants a function that takes and gives back more than this. */
const MOST_PASSED = 6;
/** Everything it takes or gives back has to come with this many nodes. */
const NODES_PASSED = 7;

/** What an import costs. */
const IMPORT = 3;
/** What a function costs besides its parameters. */
const FUNCTION = 4;
/** What calling one costs besides its arguments. */
const CALL = 3;
/** What it costs to share code between packages. */
const SHARING: Readonly<Record<Sharing, number>> = {
	'import': 0,
	'package': 15,
	'new package': 60,
};

/** How many nodes the literal in one of a copy's slots counts as, besides itself. */
const extraAt = ({piece, normal}: Copy, index: number): number =>
	(piece.module.forest.weights[normal.slots[index]?.node ?? 0] ?? 1) - 1;

/** What it costs for copies to differ in some of their slots. */
export const costOfDiffering = (copies: readonly Copy[], differing: readonly number[]): number =>
	differing.reduce(
		(cost, index) => cost + 1 + Math.max(...copies.map(copy => extraAt(copy, index))),
		0,
	);

export const mayDiffer = (size: number, cost: number): boolean =>
	size >= NEARLY && cost * NODES_A_DIFFERENCE <= size;

/** The most places that copies can differ in. */
export const mostDiffering = (size: number): number => Math.floor(size / NODES_A_DIFFERENCE);

const isWhole = (pieces: readonly Piece[]): boolean => pieces.every(piece => piece.whole);

/** How big some whole things are, with what isn't in their trees. */
const wholeSize = (pieces: readonly Piece[], size: number): number =>
	size + (pieces.every(piece => piece.sort === 'function') ? RETURNS : 0);

/** How many nodes a function has besides its body. */
const signatureOf = ({module: {forest}, nodes: [node = 0]}: Piece): number => {
	const body = forest.marks[node] === IS.function ? childrenOf(forest, node).at(-1) : undefined;
	return body === undefined
		? 0
		: (forest.next[node] ?? 0) - node - 1 - ((forest.next[body] ?? 0) - body);
};

/** How many times its own module names a definition. */
const usesIn = ({names, forest}: Module, {name}: Definition): number => {
	const refs = new Set(
		names.flatMap((use, ref) => (use.from === '' && use.name === name ? [ref] : [])),
	);
	return forest.marks.reduce(
		(count, mark, node) =>
			mark === IS.outer && refs.has(forest.refs[node] ?? 0) ? count + 1 : count,
		0,
	);
};

/**
 * What a whole function costs when it's made into one with others that
 * differ. Either it stays, and calls the one they're made into, or whatever
 * calls it passes what differs.
 */
const costOfKeeping = (piece: Piece, passed: number): number => {
	const {module, definition} = piece;
	const signature = signatureOf(piece);

	return definition === null || definition.exportedAs !== null
		? signature
		: Math.min(signature, usesIn(module, definition) * passed);
};

export type SharingOf = (pieces: readonly Piece[]) => Sharing;

/** How many nodes fewer there'd be if some copies were one, given what each call would pass. */
export const savingOf = (
	pieces: readonly Piece[],
	size: number,
	passed: number,
	sharingOf: SharingOf,
): number => {
	const sharing = SHARING[sharingOf(pieces)];

	if (isWhole(pieces) && passed === 0) {
		return (pieces.length - 1) * (wholeSize(pieces, size) - IMPORT) - sharing;
	}

	const keeping = isWhole(pieces)
		? pieces.reduce((sum, piece) => sum + costOfKeeping(piece, passed), 0)
		: 0;

	return (
		(pieces.length - 1) * size -
		FUNCTION -
		passed -
		pieces.length * (CALL + passed) -
		keeping -
		sharing
	);
};

/** Whether there could be something in as many copies as that, whatever they need. */
export const mayBeWorth =
	(least: number) =>
	(copies: number, weight: number, isPart: boolean): boolean =>
		copies > 1 &&
		(isPart
			? (copies - 1) * weight - FUNCTION - copies * CALL
			: (copies - 1) * (weight + RETURNS - IMPORT)) >= least;

export type Weighed = {
	readonly kind: 'exact' | 'renamed' | 'nearly';
	readonly pieces: readonly Piece[];
	readonly size: number;
	readonly saving: number;
	readonly passed: number;
	readonly isStuck: boolean;
};

const isInTests = (piece: Piece): boolean => isTestFile(piece.module.path);

/** Whether only one copy isn't in a test, and nothing can import that yet. */
const isJustForTests = (pieces: readonly Piece[]): boolean => {
	const [only, ...others] = pieces.filter(piece => !isInTests(piece));

	return (
		only !== undefined &&
		others.length === 0 &&
		!(only.whole && only.definition !== null && only.definition.exportedAs !== null)
	);
};

/** Whether it's all of a test, or of some in a row that aren't in anything. */
const isAllOfATest = ({whole, module, nodes}: Piece): boolean =>
	whole || nodes.every(node => module.script.includes(node));

/** Whether some code checks anything, as tests do. */
const checks = ({module, stretches}: Piece): boolean => {
	const {marks, refs} = module.forest;
	const isCheck = (ref: number): boolean => {
		const {name, from} = module.names[ref] ?? {name: '', from: ''};
		return /^(expect|assert|should)/.test(name) || from.endsWith('/should');
	};

	return stretches.some(({from, to}) =>
		marks
			.subarray(from, to)
			.some(
				(mark, index) =>
					mark === IS.assert || (mark === IS.outer && isCheck(refs[from + index] ?? 0)),
			),
	);
};

/** Whether it's only what some tests do, which they're free to say again. */
const isTestsOwn = ({kind, pieces}: Weighed): boolean =>
	pieces.every(piece => piece.inTest) &&
	(kind === 'nearly' ||
		!pieces.every(piece => isAllOfATest(piece) || (piece.sort === 'statements' && !checks(piece))));

/** How much more than usual some copies have to save. */
const factorOf = ({kind, pieces}: Weighed): number => {
	const inTest = pieces.every(piece => piece.inTest);
	const isFragment = pieces.some(({sort}) => sort === 'items' || sort === 'steps');

	if (isJustForTests(pieces)) {
		return FOR_TESTS;
	}

	if (inTest && !pieces.every(isAllOfATest)) {
		return IN_A_TEST;
	}

	if (isWhole(pieces)) {
		return 1;
	}

	return pieces.every(isInTests)
		? IN_TESTS
		: Math.max(kind === 'renamed' ? RENAMED : 1, isFragment ? FRAGMENT : 1);
};

const isBigEnough = ({kind, pieces, size}: Weighed): boolean => {
	if (pieces.every(piece => piece.inTest) && !pieces.every(isAllOfATest)) {
		return size >= DONE_IN_A_TEST;
	}

	if (kind === 'nearly') {
		return size >= NEARLY;
	}

	if (!isWhole(pieces)) {
		return size >= PART;
	}

	const names = new Set(pieces.map(piece => piece.definition?.name));
	return wholeSize(pieces, size) >= (names.size === pieces.length ? NAMED_APART : WHOLE);
};

const PLAIN = new Set<number>([
	IS.part,
	IS.arm,
	IS.patterns,
	IS.list,
	IS.object,
	IS.property,
	IS.sequence,
]);

/** Whether it's only some rows of a table, which are data rather than code. */
const isData = ({sort, module, stretches}: Piece): boolean => {
	const {names, forest} = module;
	const isConstructor = (node: number): boolean =>
		forest.marks[node] === IS.outer && /^\p{Lu}/u.test(names[forest.refs[node] ?? 0]?.name ?? '');

	return (
		sort === 'items' &&
		stretches.every(({from, to}) =>
			forest.marks.subarray(from, to).every((mark, index) => {
				const node = from + index;
				return (
					PLAIN.has(mark) ||
					(mark >= IS.string && mark <= IS.regex) ||
					isConstructor(mark === IS.call ? node + 1 : node)
				);
			}),
		)
	);
};

/** Whether what differs is types, which can't be passed to one like anything else can. */
const isOfTypes = ({kind, pieces}: Weighed): boolean =>
	kind === 'nearly' && pieces.some(piece => piece.sort === 'type');

/** Whether someone who looked at some copies would want them merged. */
export const isWorthIt = (weighed: Weighed, least: number): boolean => {
	const {size, saving, passed, isStuck} = weighed;

	return (
		!isStuck &&
		!isTestsOwn(weighed) &&
		!isOfTypes(weighed) &&
		!weighed.pieces.every(isData) &&
		passed <= MOST_PASSED &&
		passed * NODES_PASSED <= size &&
		isBigEnough(weighed) &&
		saving >= least * factorOf(weighed)
	);
};

/** Where a node's types are, when it has some. */
const typesUnder = (forest: Forest, node: number): readonly number[] => {
	switch (forest.marks[node]) {
		case IS.typed:
			return childrenOf(forest, node).slice(1);
		case IS.returns:
			return childrenOf(forest, node);
		default:
			return sortOf(forest.marks[node] ?? 0) === 'type' ? [node] : [];
	}
};

const isUnder = (forest: Forest, top: number, node: number): boolean =>
	top <= node && node < (forest.next[top] ?? 0);

/** Whether a node is part of a type. */
const isInType = (forest: Forest, top: number, node: number): boolean =>
	typesUnder(forest, top).some(type => isUnder(forest, type, node)) ||
	childrenOf(forest, top).some(
		child => isUnder(forest, child, node) && isInType(forest, child, node),
	);

/** The hash of the type that a local is given in some code, if it is. */
const typeOf = (forest: Forest, top: number, binding: number): number | null => {
	const at = forest.marks
		.subarray(top, forest.next[top])
		.findIndex(
			(mark, index) =>
				mark === IS.typed &&
				forest.marks[top + index + 1] === IS.local &&
				forest.refs[top + index + 1] === binding,
		);
	return at === -1 ? null : (forest.exact[top + at] ?? null);
};

/** The types of the locals that some code uses from around it, in order. */
const typesAround = ({module, definition, stretches}: Piece): readonly (number | null)[] => {
	const {marks, refs} = module.forest;
	const bindings = new Set(
		stretches.flatMap(({from, to}) =>
			[...refs.subarray(from, to)].filter((_ref, index) => marks[from + index] === IS.local),
		),
	);
	return [...bindings].map(binding =>
		definition === null ? null : typeOf(module.forest, definition.node, binding),
	);
};

/**
 * Whether copies are of different types. Gleam won't take a value of one type
 * where it wants another, however alike they are.
 */
export const isBoundToTypes = (copies: readonly Copy[], differing: readonly number[]): boolean => {
	const [first, ...rest] = copies;

	if (!first || first.piece.module.language !== 'gleam') {
		return false;
	}

	const {piece, normal} = first;
	const types = typesAround(piece);

	return (
		differing.some(index =>
			piece.nodes.some(top => isInType(piece.module.forest, top, normal.slots[index]?.node ?? -1)),
		) ||
		rest.some(other =>
			typesAround(other.piece).some((type, index) => {
				const ours = types[index] ?? null;
				return type !== null && ours !== null && type !== ours;
			}),
		)
	);
};

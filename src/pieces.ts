import {BIG, childrenOf, IS, sortOf, type Forest} from './forest.ts';
import {hashOf, mix} from './hash.ts';
import type {Definition, Module} from './module.ts';
import type {Stretch} from './normal.ts';
import {isTestFile} from './tests.ts';
import {unfold} from './unfold.ts';

/**
 * What a piece is. `statements` are some in a row. `items` are elements of a
 * list, children of a JSX element or arms of a `case`, in a row. `steps` are
 * some in the middle or at the end of a pipeline or a chain of calls.
 */
type PieceSort = 'function' | 'class' | 'type' | 'statements' | 'items' | 'steps' | 'expression';

/** Where some code is. */
type Place = {
	readonly module: Module;
	/** The top-level definition it's in or is, unless it runs as the module loads. */
	readonly definition: Definition | null;
	/** Whether it's in what a test does, rather than in a helper. */
	readonly inTest: boolean;
};

type Measured = {
	readonly size: number;
	readonly weight: number;
	readonly exact: number;
	readonly loose: number;
};

/** Each of the things a run is made of, or all of it. */
type Part = {readonly start: number; readonly end: number; readonly weight: number};

/** Some code that could be a copy of some other code. */
export type Piece = Place &
	Measured & {
		readonly sort: PieceSort;
		/** Whether it's the whole of `definition`. */
		readonly whole: boolean;
		/** The node that names it, when it's a function inside something else. */
		readonly namer: number | null;
		/** The nodes at the top of it. For a step it's the whole call. */
		readonly nodes: readonly number[];
		readonly parts: readonly Part[];
		readonly stretches: readonly Stretch[];
		readonly start: number;
		readonly end: number;
		/** What comes after it in the same block. */
		readonly after: readonly number[];
	};

type Item = Measured & {
	readonly node: number;
	readonly stretches: readonly Stretch[];
	readonly start: number;
	readonly end: number;
};

type Run = {
	readonly sort: 'statements' | 'items' | 'steps';
	readonly items: readonly Item[];
	readonly place: Place;
};

const SEED = hashOf('a run');
const STEP = hashOf('a step');

/** Runs longer than this aren't looked for inside a longer stretch. */
const LONGEST = 40;
/** Nobody has more runs than this worth looking at inside one, unless it's the same thing over and over. */
const MOST_RUNS = 20_000;

/** Whether a node could be a copy by itself. */
const stands = (forest: Forest, node: number, whole: boolean): boolean => {
	const mark = forest.marks[node] ?? 0;

	switch (sortOf(mark)) {
		case 'function':
		case 'class':
		case 'expression':
			return true;
		case 'type':
			return whole || mark === IS.record || mark === IS.union;
		case 'leaf':
		case 'block':
		case 'sequence':
		case 'statement':
		case 'part':
			return false;
	}
};

const pieceSortOf = (mark: number): PieceSort => {
	const sort = sortOf(mark);
	return sort === 'function' || sort === 'class' || sort === 'type' ? sort : 'expression';
};

const measuredAt = (forest: Forest, node: number): Measured => ({
	size: (forest.next[node] ?? node) - node,
	weight: forest.weights[node] ?? 0,
	exact: forest.exact[node] ?? 0,
	loose: forest.loose[node] ?? 0,
});

const itemAt = (forest: Forest, node: number): Item => ({
	...measuredAt(forest, node),
	node,
	stretches: [{token: 0, from: node, to: forest.next[node] ?? node}],
	start: forest.starts[node] ?? 0,
	end: forest.ends[node] ?? 0,
});

/**
 * What a call is made on, in a pipeline or a chain of methods: `a` in
 * `a.b()`, and in `a |> b`.
 */
const receiverOf = ({language, forest}: Module, call: number): number | null => {
	const {marks, next, starts} = forest;
	const callee = call + 1;
	const end = next[call] ?? 0;
	const isMethod = language === 'typescript';
	const receiver = isMethod ? callee + 1 : (next[callee] ?? end);

	return (!isMethod || marks[callee] === IS.member) &&
		receiver < end &&
		starts[receiver] === starts[call]
		? receiver
		: null;
};

/** The call before a call in a chain. */
const callBefore = (module: Module, call: number): number | null => {
	const receiver = receiverOf(module, call);
	return receiver !== null && module.forest.marks[receiver] === IS.call ? receiver : null;
};

/** One call of a chain, without what it's called on. */
const stepAt = (module: Module, call: number): Item | null => {
	const {forest} = module;
	const {next, own, exact, loose, weights} = forest;
	const before = receiverOf(module, call);

	if (before === null) {
		return null;
	}

	const callee = call + 1;
	const end = next[call] ?? call;
	const after = next[before] ?? end;
	const isMethod = module.language === 'typescript';
	const token = isMethod ? mix(STEP, own[callee] ?? 0) : STEP;
	const parts = childrenOf(forest, call).filter(
		child => child !== before && !(isMethod && child === callee),
	);

	return {
		node: call,
		stretches: [
			{token, from: isMethod ? after : callee, to: isMethod ? after : before},
			{token: 0, from: after, to: end},
		],
		size: parts.reduce((size, child) => size + (next[child] ?? child) - child, 1),
		weight: parts.reduce((weight, child) => weight + (weights[child] ?? 0), 1),
		exact: parts.reduce((hash, child) => mix(hash, exact[child] ?? 0), token),
		loose: parts.reduce((hash, child) => mix(hash, loose[child] ?? 0), token),
		start: forest.ends[before] ?? 0,
		end: forest.ends[call] ?? 0,
	};
};

/** A hash, and how many things in a row it's of. */
const keyOf = (hash: number, count: number): number => hash * 64 + Math.min(count, 63);

const STRIDE = 0x100000000;

const count = (counts: Map<number, number>, key: number, weight: number): void => {
	const known = counts.get(key) ?? 0;
	const most = Math.max(known % STRIDE, weight);
	counts.set(key, (Math.floor(known / STRIDE) + 1) * STRIDE + most);
};

/** A node that could be a copy by itself. */
type Candidate = {
	readonly place: Place;
	readonly node: number;
	readonly whole: boolean;
	readonly namer: number | null;
};

type Gathered = {readonly candidates: readonly Candidate[]; readonly runs: readonly Run[]};

/** The fewest nodes a whole function or type needs, anything else, and what isn't quite the same. */
export type Smallest = {readonly whole: number; readonly part: number; readonly nearly: number};

/** The place of the first of some nodes that's at least `least`, which are in order. */
const firstFrom = (nodes: Uint32Array, least: number): number => {
	const halve = (from: number, to: number): number => {
		const middle = (from + to) >>> 1;

		return from >= to
			? from
			: (nodes[middle] ?? 0) < least
				? halve(middle + 1, to)
				: halve(from, middle);
	};

	return halve(0, nodes.length);
};

/** The nodes of some modules that could be copies, and the runs in them. */
const gather = (modules: readonly Module[], smallest: Smallest): Gathered => {
	const candidates: Candidate[] = [];
	const runs: Run[] = [];
	const addRun = (run: Run): void => {
		if (run.items.length > 1 || run.sort === 'statements') {
			runs.push(run);
		}
	};

	modules.forEach(module => {
		const {forest} = module;
		const {marks, next, weights, big} = forest;
		const isTest = isTestFile(module.path);
		const nodes = smallest.whole < BIG ? Uint32Array.from(marks.keys()) : big;

		const visitTree = (place: Place, root: number, isDefinition: boolean): void => {
			const namers = new Map<number, number>();
			const inner = new Set<number>();

			nodes.subarray(firstFrom(nodes, root), firstFrom(nodes, next[root] ?? 0)).forEach(node => {
				const mark = marks[node] ?? 0;
				const weight = weights[node] ?? 0;

				if (weight < smallest.whole) {
					return;
				}

				const whole = isDefinition && node === root;
				const isBig = weight >= smallest.part || mark === IS.function || mark === IS.class || whole;

				if (isBig && stands(forest, node, whole)) {
					candidates.push({place, node, whole, namer: namers.get(node) ?? null});
				}

				if (mark === IS.let || mark === IS.property || mark === IS.method) {
					const named = mark === IS.let ? next[node + 1] : node + 1;

					if (named !== undefined) {
						namers.set(named, node);
					}
				}

				if (weight < smallest.part) {
					return;
				}

				if (mark === IS.block) {
					addRun({
						sort: 'statements',
						items: childrenOf(forest, node).map(each => itemAt(forest, each)),
						place,
					});
				} else if (mark === IS.sequence || mark === IS.list || mark === IS.object) {
					addRun({
						sort: 'items',
						items: childrenOf(forest, node).map(each => itemAt(forest, each)),
						place,
					});
				} else if (mark === IS.call && !inner.has(node)) {
					const calls = unfold<number>(node, call => callBefore(module, call));
					calls.slice(1).forEach(call => inner.add(call));

					if (calls.length > 1) {
						addRun({
							sort: 'steps',
							items: calls.toReversed().flatMap(call => stepAt(module, call) ?? []),
							place,
						});
					}
				}
			});
		};

		module.definitions.forEach(definition =>
			visitTree(
				{
					module,
					definition,
					inTest: isTest && holdsTests(module, definition),
				},
				definition.node,
				true,
			),
		);
		module.script.forEach(root =>
			visitTree({module, definition: null, inTest: isTest}, root, false),
		);
	});

	return {candidates, runs};
};

const TEST_WORDS = /^(describe|context|suite|it|test|specify)$/;

/** Whether a definition is a test, or has some in it. */
const holdsTests = ({language, names, forest}: Module, {name, node}: Definition): boolean => {
	if (language === 'gleam') {
		return name.endsWith('_test');
	}

	const refs = new Set(names.flatMap((use, ref) => (TEST_WORDS.test(use.name) ? [ref] : [])));

	return (
		refs.size > 0 &&
		forest.marks
			.subarray(node, forest.next[node])
			.some((mark, index) => mark === IS.outer && refs.has(forest.refs[node + index] ?? 0))
	);
};

type Extended = Measured & {readonly run: Run; readonly from: number; readonly to: number};

/** Every run of a run's items that are each there more than once. */
const extended = (
	run: Run,
	isRepeated: (item: Item) => boolean,
	smallest: number,
	into: Extended[],
): void => {
	const repeated = run.items.map(isRepeated);
	const least = run.sort === 'statements' ? 1 : 2;
	const before = into.length;

	run.items.some((_item, from) => {
		const end = Math.min(run.items.length, from + LONGEST);
		const stop = repeated.slice(from, end).indexOf(false);
		const last = stop === -1 ? end : from + stop;

		run.items.slice(from, last).reduce(
			(sofar, item, index) => {
				const size = sofar.size + item.size;
				const weight = sofar.weight + item.weight;
				const exact = mix(sofar.exact, item.exact);
				const loose = mix(sofar.loose, item.loose);

				if (weight >= smallest && index + 1 >= least) {
					into.push({size, weight, exact, loose, run, from, to: from + index + 1});
				}

				return {size, weight, exact, loose};
			},
			{size: 0, weight: 0, exact: SEED, loose: SEED},
		);

		return into.length - before > MOST_RUNS;
	});
};

const isRepeatedIn = (runs: readonly Run[]): ((sort: Run['sort']) => (item: Item) => boolean) => {
	const loose = new Map<number, number>();
	const exact = new Map<number, number>();

	runs.forEach(run => {
		const counts = run.sort === 'statements' ? loose : exact;
		run.items.forEach(item => {
			const hash = run.sort === 'statements' ? item.loose : item.exact;
			counts.set(hash, (counts.get(hash) ?? 0) + 1);
		});
	});

	return sort => item =>
		sort === 'statements' ? (loose.get(item.loose) ?? 0) > 1 : (exact.get(item.exact) ?? 0) > 1;
};

/** Whether there could be something in as many copies as there are of some shape. */
type MayBeWorth = (copies: number, weight: number, isPart: boolean) => boolean;

/**
 * Every piece with at least `smallest` nodes that there are copies of, going
 * by their shape. It counts shapes first, since nearly all of them are there
 * only once.
 */
export const piecesOf = (
	modules: readonly Module[],
	smallest: Smallest,
	mayBeWorth: MayBeWorth,
): Piece[] => {
	const {candidates, runs} = gather(modules, smallest);
	const isRepeated = isRepeatedIn(runs);
	const longer: Extended[] = [];
	runs.forEach(run => extended(run, isRepeated(run.sort), smallest.part, longer));

	const exactly = new Map<number, number>();
	const loosely = new Map<number, number>();
	const countIn = ({exact, loose, size, weight}: Measured, length: number): void => {
		count(exactly, keyOf(exact, length), weight);

		if (size >= smallest.nearly) {
			count(loosely, keyOf(loose, length), weight);
		}
	};

	candidates.forEach(({place, node}) => countIn(measuredAt(place.module.forest, node), 0));
	longer.forEach(each => countIn(each, each.to - each.from));

	const isWanted = ({exact, loose, size}: Measured, length: number, isPart: boolean): boolean => {
		const isThere = (known = 0): boolean =>
			mayBeWorth(Math.floor(known / STRIDE), known % STRIDE, isPart);

		return (
			isThere(exactly.get(keyOf(exact, length))) ||
			(size >= smallest.nearly && isThere(loosely.get(keyOf(loose, length))))
		);
	};

	return [
		...candidates.flatMap(({place, node, whole, namer}): Piece[] => {
			const {forest} = place.module;
			const sort = pieceSortOf(forest.marks[node] ?? 0);

			if (!isWanted(measuredAt(forest, node), 0, sort === 'expression' && !whole)) {
				return [];
			}

			const {size, weight, exact, loose, stretches, start, end} = itemAt(forest, node);

			return [
				{
					...place,
					size,
					weight,
					exact,
					loose,
					stretches,
					start,
					end,
					sort,
					whole,
					namer,
					nodes: [node],
					parts: [{start, end, weight}],
					after: [],
				},
			];
		}),
		...longer.flatMap(({run, from, to, size, weight, exact, loose}): Piece[] => {
			const items = run.items.slice(from, to);
			const first = items[0];
			const last = items.at(-1);

			return first && last && isWanted({size, weight, exact, loose}, to - from, true)
				? [
						{
							...run.place,
							sort: run.sort,
							whole: false,
							namer: null,
							nodes: items.map(item => item.node),
							parts: items,
							stretches: items.flatMap(item => item.stretches),
							size,
							weight,
							exact,
							loose,
							start: first.start,
							end: last.end,
							after: run.sort === 'statements' ? run.items.slice(to).map(item => item.node) : [],
						},
					]
				: [];
		}),
	];
};

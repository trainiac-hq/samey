import type {Copy, Kind} from './findings.ts';
import type {Definition, Module} from './module.ts';
import {IS} from './forest.ts';
import {byName, normalise, type Normal} from './normal.ts';
import {piecesOf, type Piece} from './pieces.ts';
import {linesOf} from './places.ts';
import type {Project} from './samey.ts';
import {costOfDiffering, mayDiffer} from './worth.ts';

/** Some code in the project that is like the code asked about. */
export type Match =
	| {readonly tag: 'same'; readonly kind: Kind; readonly of: Piece; readonly piece: Piece}
	/** `alike` is how much of the two is the same, from 0 to 1. */
	| {readonly tag: 'alike'; readonly alike: number; readonly of: Piece; readonly piece: Piece};

/** Smaller than this and everything is like everything. */
const SMALLEST = {whole: 8, part: 12, nearly: 0};
/** Less alike than this isn't worth looking at. */
const LEAST_ALIKE = 0.55;
/** A piece of the code asked about has to be this big to look for on its own. */
const SMALLEST_PART = 16;
const MOST_ALIKE = 5;

const ALL = (): boolean => true;

const selfOf = (piece: Piece): Definition | null => (piece.whole ? piece.definition : null);

const copyOf = (piece: Piece): Copy => ({
	piece,
	normal: normalise(piece.module, piece.stretches, selfOf(piece), byName),
});

const kindOf = (one: Copy, other: Copy): Kind | null => {
	const first: Normal = one.normal;
	const second: Normal = other.normal;

	if (first.renamed === second.renamed) {
		return first.exact === second.exact ? 'exact' : 'renamed';
	}

	const differing = first.slots.flatMap((slot, index) =>
		slot.value === second.slots[index]?.value ? [] : [index],
	);

	return first.loose === second.loose &&
		mayDiffer(one.piece.size, costOfDiffering([one, other], differing))
		? 'nearly'
		: null;
};

const overlaps = (one: Piece, other: Piece): boolean =>
	one.module === other.module && one.start < other.end && other.start < one.end;

const isInside = (inner: Piece, outer: Piece): boolean =>
	inner.module === outer.module && inner.start >= outer.start && inner.end <= outer.end;

/** The hash of every branch in a piece. */
const hashesIn = ({module, stretches}: Piece): ReadonlySet<number> => {
	const {marks, exact} = module.forest;

	return stretches.reduce((into, {from, to}) => {
		marks.subarray(from, to).forEach((mark, index) => {
			if (mark > IS.regex) {
				into.add(exact[from + index] ?? 0);
			}
		});
		return into;
	}, new Set<number>());
};

/** How many of a piece's nodes are in trees that are in `hashes`. */
const sharedWith = ({module, stretches}: Piece, hashes: ReadonlySet<number>): number => {
	const {marks, exact, next} = module.forest;

	return stretches.reduce(
		(shared, {from, to}) =>
			marks.subarray(from, to).reduce(
				(sofar, mark, index) => {
					const node = from + index;

					if (node >= sofar.after && mark > IS.regex && hashes.has(exact[node] ?? 0)) {
						const after = next[node] ?? node;
						sofar.nodes += after - node;
						sofar.after = after;
					}

					return sofar;
				},
				{nodes: shared, after: from},
			).nodes,
		0,
	);
};

const alikeness = (one: Piece, other: Piece): number =>
	Math.min(1, (2 * sharedWith(one, hashesIn(other))) / (one.size + other.size));

const isFunction = (piece: Piece): boolean => piece.sort === 'function' || piece.sort === 'class';

/** What in the project is like some pieces, the biggest first. */
const matchesFor = (asked: readonly Piece[], pieces: readonly Piece[]): Match[] => {
	const shapes = Map.groupBy(pieces, piece => `${piece.module.language} ${piece.loose}`);
	const biggest = asked.toSorted((a, b) => b.size - a.size);

	const same = biggest.reduce<Match[]>((found, piece) => {
		const isPart = biggest.some(other => other !== piece && isInside(piece, other));

		if (
			found.some(match => isInside(piece, match.of)) ||
			(isPart && piece.weight < SMALLEST_PART)
		) {
			return found;
		}

		const matches = (shapes.get(`${piece.module.language} ${piece.loose}`) ?? []).flatMap(
			(other): Match[] => {
				const kind =
					other.nodes.length !== piece.nodes.length || overlaps(piece, other)
						? null
						: kindOf(copyOf(piece), copyOf(other));
				return kind === null ? [] : [{tag: 'same', kind, of: piece, piece: other}];
			},
		);
		found.push(...matches);
		return found;
	}, []);

	const whole = biggest.find(isFunction);
	const alike = whole
		? pieces
				.filter(
					other =>
						isFunction(other) &&
						other.module.language === whole.module.language &&
						!overlaps(whole, other) &&
						other.size > whole.size * 0.4 &&
						other.size < whole.size * 2.5 &&
						!same.some(match => match.of === whole && match.piece === other),
				)
				.map((other): Match => ({
					tag: 'alike',
					alike: alikeness(whole, other),
					of: whole,
					piece: other,
				}))
				.filter(match => match.tag === 'alike' && match.alike >= LEAST_ALIKE)
				.toSorted((a, b) => (a.tag === 'alike' && b.tag === 'alike' ? b.alike - a.alike : 0))
				.slice(0, MOST_ALIKE)
		: [];

	return [...same, ...alike];
};

/** What's like the code at a line of a file in the project. */
export const findAt = (project: Project, module: Module, line: number): Match[] => {
	const pieces = piecesOf(project.modules, SMALLEST, ALL);
	const here = pieces.filter(piece => {
		const lines = linesOf(piece);
		return piece.module === module && lines.first <= line && line <= lines.last;
	});
	// From the function the line is in, or the whole definition when it's in none.
	const inner = here
		.filter(isFunction)
		.toSorted((a, b) => a.size - b.size)
		.find(piece => piece.size >= SMALLEST_PART);
	const asked = inner ? here.filter(piece => isInside(piece, inner)) : here;

	return matchesFor([...asked, ...here.filter(piece => piece.whole)], pieces);
};

/** What's like some code that isn't in the project. */
export const findLike = (project: Project, module: Module): Match[] => {
	const pieces = piecesOf([...project.modules, module], SMALLEST, ALL);

	return matchesFor(
		pieces.filter(piece => piece.module === module),
		pieces.filter(piece => piece.module !== module),
	);
};

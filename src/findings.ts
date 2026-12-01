import {needsOf, type Needs} from './cost.ts';
import {mix} from './hash.ts';
import type {Links} from './links.ts';
import type {Definition, Module} from './module.ts';
import {byName, normalise, shown, type Normal} from './normal.ts';
import type {Piece} from './pieces.ts';
import {isState} from './state.ts';
import {
	costOfDiffering,
	isBoundToTypes,
	isWorthIt,
	mayDiffer,
	mostDiffering,
	savingOf,
	type SharingOf,
	type Weighed,
} from './worth.ts';

/**
 * How alike the copies are: to the letter, once their locals are renamed, or
 * but for some literals and names from outside.
 */
export type Kind = 'exact' | 'renamed' | 'nearly';

export type Copy = {readonly piece: Piece; readonly normal: Normal};

type Group = {readonly kind: Kind; readonly copies: readonly Copy[]};

export type Finding = {
	/** The same for as long as the code is. */
	readonly id: string;
	readonly kind: Kind;
	readonly copies: readonly Copy[];
	/** Which of the things that may differ do, by where they come in `normal.slots`. */
	readonly differing: readonly number[];
	readonly needs: Needs;
	/** How many nodes each copy has. */
	readonly size: number;
	/** How many nodes fewer there'd be with one copy. */
	readonly saving: number;
};

const selfOf = (piece: Piece): Definition | null => (piece.whole ? piece.definition : null);

/** Whether it's something that changes, which each module may well want its own of. */
const holdsState = ({piece}: Copy): boolean =>
	piece.whole && piece.definition !== null && isState(piece.module, piece.definition);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const byPlace = (a: Copy, b: Copy): number =>
	compare(a.piece.module.path, b.piece.module.path) ||
	a.piece.start - b.piece.start ||
	b.piece.end - a.piece.end;

/** The copies in order, leaving out any that overlaps the one before it. */
const apart = (copies: readonly Copy[]): Copy[] =>
	copies.toSorted(byPlace).reduce<Copy[]>((kept, copy) => {
		const last = kept.at(-1);

		if (!last || last.piece.module !== copy.piece.module || last.piece.end <= copy.piece.start) {
			kept.push(copy);
		}

		return kept;
	}, []);

const differingIn = (copies: readonly Copy[]): number[] =>
	(copies[0]?.normal.slots ?? []).flatMap((first, index) =>
		copies.some(copy => copy.normal.slots[index]?.value !== first.value) ? [index] : [],
	);

/** Where two copies differ, or null when that's in more than `most` places. */
const differencesOf = (a: Copy, b: Copy, most: number): readonly number[] | null => {
	const found: number[] = [];
	const others = b.normal.slots;
	const isTooMany = a.normal.slots.some((slot, index) => {
		if (slot.value !== others[index]?.value) {
			found.push(index);
		}

		return found.length > most;
	});

	return isTooMany ? null : found;
};

type Near = {readonly copies: readonly Copy[]; readonly differing: readonly number[]};

/** Splits copies of the same shape into groups that don't differ much. */
const alikeIn = (copies: readonly Copy[]): Copy[][] => {
	const [first, ...rest] = copies;

	if (!first) {
		return [];
	}

	const {size} = first.piece;
	const near = rest
		.flatMap(copy => {
			const differing = differencesOf(first, copy, mostDiffering(size));
			return differing ? [{copy, differing}] : [];
		})
		.toSorted((a, b) => a.differing.length - b.differing.length)
		.reduce<Near>(
			(group, {copy, differing}) => {
				const all = {
					copies: group.copies.concat(copy),
					differing: [...new Set([...group.differing, ...differing])],
				};
				return mayDiffer(size, costOfDiffering(all.copies, all.differing)) ? all : group;
			},
			{copies: [first], differing: []},
		);

	return [[...near.copies], ...alikeIn(rest.filter(copy => !near.copies.includes(copy)))];
};

/** More than this many of the same shape are too many to tell apart. */
const MOST_ALIKE = 100;

const groupsIn = (loose: readonly Copy[]): Group[] => {
	const same = [...Map.groupBy(loose, copy => copy.normal.renamed).values()].map((each): Group => {
		const copies = apart(each);
		const isExact = new Set(copies.map(copy => copy.normal.exact)).size === 1;
		return {kind: isExact ? 'exact' : 'renamed', copies};
	});
	const mayBeNear =
		same.length > 1 && same.length <= MOST_ALIKE && mayDiffer(loose[0]?.piece.size ?? 0, 1);

	// Those that are the same differ from the rest in the same places.
	const all = new Map(same.flatMap(({copies}) => (copies[0] ? [[copies[0], copies]] : [])));
	const nearly = mayBeNear
		? alikeIn([...all.keys()].toSorted(byPlace)).map((each): Group => ({
				kind: 'nearly',
				copies: apart(each.flatMap(copy => all.get(copy) ?? [])),
			}))
		: [];

	return [...same, ...nearly].filter(group => group.copies.length > 1);
};

/** The pieces that are copies of each other, whatever they'd save. */
const groupsOf = (pieces: readonly Piece[], links: Links): Group[] =>
	[
		...Map.groupBy(
			pieces,
			piece => `${piece.module.language} ${piece.sort} ${piece.nodes.length} ${piece.loose}`,
		).values(),
	]
		.filter(alike => alike.length > 1)
		.flatMap(alike => {
			const copies = alike.map(piece => ({
				piece,
				normal: normalise(piece.module, piece.stretches, selfOf(piece), links.identity),
			}));

			return [...Map.groupBy(copies, copy => copy.normal.loose).values()].flatMap(groupsIn);
		});

const SORTS: readonly Piece['sort'][] = [
	'function',
	'class',
	'type',
	'statements',
	'expression',
	'items',
	'steps',
];

const biggestFirst = (a: Group, b: Group): number => {
	const [first] = a.copies;
	const [second] = b.copies;

	return first && second
		? second.piece.size - first.piece.size ||
				Number(a.kind === 'nearly') - Number(b.kind === 'nearly') ||
				SORTS.indexOf(first.piece.sort) - SORTS.indexOf(second.piece.sort) ||
				byPlace(first, second)
		: 0;
};

/** The hash of what's the same in every copy, with names as they're written. */
const idOf = (kind: Kind, first: Copy, differing: readonly number[]): string => {
	const {piece} = first;
	const normal = normalise(piece.module, piece.stretches, selfOf(piece), byName);

	if (kind !== 'nearly') {
		return shown(normal.renamed);
	}

	const left = new Set(differing);
	const shared = normal.slots.reduce(
		(hash, slot, index) => (left.has(index) ? hash : mix(hash, slot.value)),
		Math.floor(normal.loose / 0x100000),
	);
	return shared.toString(16).padStart(8, '0');
};

/** What it comes to when some copies are made one. */
const weigh = (
	{kind}: Group,
	copies: readonly Copy[],
	differing: readonly number[],
	needs: Needs,
	sharing: SharingOf,
): Weighed => {
	const pieces = copies.map(copy => copy.piece);
	const [first] = pieces;
	const size = (kind === 'nearly' ? first?.size : first?.weight) ?? 0;
	const passed = needs.inputs.length + needs.outputs.length + differing.length;

	return {
		kind,
		pieces,
		size,
		passed,
		isStuck: needs.isStuck,
		saving: savingOf(pieces, size, passed, sharing),
	};
};

type Looking = {
	readonly links: Links;
	readonly sharing: SharingOf;
	/** The most of some copies that could be one of them. */
	readonly together: (pieces: readonly Piece[]) => readonly Piece[];
	/** The fewest nodes that's worth saving. */
	readonly saving: number;
};

const NOTHING: Needs = {inputs: [], outputs: [], isStuck: false};
const FREE: SharingOf = () => 'import';

const findingOf = (group: Group, copies: readonly Copy[], looking: Looking): Finding | null => {
	const [first] = copies;
	const {kind} = group;
	const differing = kind === 'nearly' ? differingIn(copies) : [];

	// Most wouldn't be worth it even if they needed nothing.
	if (
		!first ||
		copies.length < 2 ||
		copies.some(holdsState) ||
		(kind === 'nearly' && differing.length === 0) ||
		!isWorthIt(weigh(group, copies, differing, NOTHING, FREE), looking.saving)
	) {
		return null;
	}

	const needs = needsOf(first.piece);
	const weighed = weigh(group, copies, differing, needs, looking.sharing);

	if (isBoundToTypes(copies, differing)) {
		return null;
	}

	if (isWorthIt(weighed, looking.saving)) {
		return {
			id: idOf(kind, first, differing),
			kind,
			copies,
			differing,
			needs,
			size: weighed.size,
			saving: weighed.saving,
		};
	}

	// Some of them may be in packages that have more to do with each other.
	const together = new Set(looking.together(copies.map(copy => copy.piece)));
	const fewer = copies.filter(copy => together.has(copy.piece));
	return fewer.length < copies.length ? findingOf(group, fewer, looking) : null;
};

type Stretch = {readonly start: number; readonly end: number};

/** Some code counts as covered when this much of it is. */
const MOSTLY = 0.7;

const isCovered = (piece: Piece, covered: readonly Stretch[]): boolean => {
	const isInside = (inner: Stretch): boolean =>
		covered.some(outer => inner.start >= outer.start && inner.end <= outer.end);
	const weight = piece.parts.reduce((sum, part) => (isInside(part) ? sum + part.weight : sum), 0);

	return isInside(piece) || (piece.parts.length > 1 && weight >= piece.weight * MOSTLY);
};

/** Gives each finding an id of its own. */
const distinct = (findings: readonly Finding[]): Finding[] => {
	const seen = new Map<string, number>();

	return findings.map(finding => {
		const times = (seen.get(finding.id) ?? 0) + 1;
		seen.set(finding.id, times);
		return times === 1 ? finding : {...finding, id: `${finding.id}-${times}`};
	});
};

/**
 * The copies worth merging, worst first. It finds the biggest ones and leaves
 * out the pieces of each: once some code is found to be a copy only the first
 * one still counts, since what's inside the others would go with them.
 */
export const findingsIn = (pieces: readonly Piece[], looking: Looking): Finding[] => {
	const covered = new Map<Module, Stretch[]>();

	const findings = groupsOf(pieces, looking.links)
		.toSorted(biggestFirst)
		.flatMap(group => {
			const copies = group.copies.filter(
				copy => !isCovered(copy.piece, covered.get(copy.piece.module) ?? []),
			);
			const finding = findingOf(group, copies, looking);

			if (!finding) {
				return [];
			}

			finding.copies.slice(1).forEach(({piece}) => {
				const list = covered.get(piece.module) ?? [];
				list.push(piece);
				covered.set(piece.module, list);
			});

			return [finding];
		});

	return distinct(
		findings.toSorted((a, b) => b.saving - a.saving || b.size - a.size || compare(a.id, b.id)),
	);
};

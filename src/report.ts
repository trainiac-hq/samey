import type {Advice} from './advice.ts';
import {BASELINE, type Known, type Stale} from './baseline.ts';
import {CONFIG} from './config.ts';
import type {Copy, Finding} from './findings.ts';
import {IS} from './forest.ts';
import type {Slot} from './normal.ts';
import {linesOf, nameOf} from './places.ts';

/** A finding and what there is to say about it. */
export type Reported = {
	readonly finding: Finding;
	readonly advice: Advice;
	/** The copies that have only just been written. */
	readonly added: readonly Copy[];
	/** What was known of it. */
	readonly was: readonly Known[];
};

const countLines = (copy: Copy): number => {
	const lines = linesOf(copy.piece);
	return lines.last - lines.first + 1;
};

const itemsOf = (mark: number | undefined, isJsx: boolean): string => {
	if (isJsx) {
		return 'elements';
	}

	switch (mark) {
		case IS.property:
			return 'properties';
		case IS.arm:
			return 'arms';
		default:
			return 'items';
	}
};

const whatItIs = ({kind, copies}: Finding): string => {
	const [first] = copies;

	if (!first) {
		return '';
	}

	const {sort, nodes, module} = first.piece;
	const {marks} = module.forest;
	const isJsx = nodes.some(node => marks[node] === IS.jsx);
	const nearly = kind === 'nearly' ? 'nearly the same' : 'the same';

	switch (sort) {
		case 'function':
		case 'class':
		case 'type':
			return `${nearly} ${sort}`;
		case 'statements':
			return `${nearly} code`;
		case 'expression':
			return `${nearly} ${isJsx ? 'JSX' : 'expression'}`;
		case 'items':
			return `${nearly} ${nodes.length} ${itemsOf(marks[nodes[0] ?? 0], isJsx)} in a row`;
		case 'steps':
			return `${nearly} ${nodes.length} calls in a row`;
	}
};

const aside = ({kind}: Finding): string =>
	kind === 'renamed' ? ', but for the names of locals' : '';

/** What a copy is called, or what it's in. */
const whatItIsCalled = ({piece}: Copy): string => {
	const name = nameOf(piece);

	return name !== null && (piece.whole || piece.sort === 'function')
		? name
		: piece.definition
			? `in ${piece.definition.name}`
			: '';
};

const LONGEST = 40;

const shorten = (text: string): string => {
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > LONGEST ? `${line.slice(0, LONGEST - 1)}…` : line;
};

/** What's in one of a copy's slots, as it's written. */
const slotText = ({piece, normal}: Copy, index: number): string[] => {
	const slot: Slot | undefined = normal.slots[index];

	if (!slot) {
		return [];
	}

	const {module} = piece;
	const {marks, refs, starts, ends} = module.forest;
	const name = marks[slot.node] === IS.outer ? module.names[refs[slot.node] ?? 0]?.name : undefined;
	return [name ?? shorten(module.text().slice(starts[slot.node], ends[slot.node]))];
};

/** More differences than this say no more than how many there are. */
const MOST_DIFFERENCES = 4;

/** What the copies differ in, a line for each thing. */
const differences = (finding: Finding): string[] => [
	...new Set(finding.differing.map(index => differenceAt(finding, index))),
];

const differenceAt = (finding: Finding, index: number): string => {
	const values = finding.copies.flatMap(copy => slotText(copy, index));
	const distinct = [...new Set(values)];

	return distinct.length === 1 ? `their own ${distinct.join('')}` : distinct.join(' / ');
};

const showDifferences = (finding: Finding): string[] => {
	const all = differences(finding);

	return all.length === 0
		? []
		: [
				`  They differ in ${all.slice(0, MOST_DIFFERENCES).join(', ')}${
					all.length > MOST_DIFFERENCES ? ` and ${all.length - MOST_DIFFERENCES} more` : ''
				}.`,
			];
};

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** An import that does for all of the others, so that it's only said once. */
const importForAll = ({imports}: Advice): string | null => {
	const distinct = new Set(imports.values());
	return imports.size > 1 && distinct.size === 1 ? ([...distinct][0] ?? null) : null;
};

/** How to write a path where it's shown. */
type ShowPath = (path: string) => string;

const showCopy = ({advice, added, finding}: Reported, copy: Copy, showPath: ShowPath): string => {
	const {path, first} = linesOf(copy.piece);
	const isFresh = added.includes(copy) && added.length < finding.copies.length;
	const own = importForAll(advice) === null ? advice.imports.get(copy) : undefined;
	const notes = [
		...(copy === advice.keep
			? [advice.why === null ? 'keep this one' : `keep this one: ${advice.why}`]
			: []),
		...(isFresh ? ['new'] : []),
		...(own === undefined ? [] : [own]),
	];
	const name = whatItIsCalled(copy);

	return `  ${showPath(path)}:${first}${name === '' ? '' : `  ${name}`}${
		notes.length === 0 ? '' : `  (${notes.join('; ')})`
	}`;
};

/** More copies than this are too many to list. */
const MOST_COPIES = 8;

/** The copies to list: the one to keep, then new ones, then the rest. */
const listed = ({finding, advice, added}: Reported): readonly Copy[] => {
	const rank = (copy: Copy): number => (copy === advice.keep ? 0 : added.includes(copy) ? 1 : 2);

	return finding.copies.length <= MOST_COPIES
		? finding.copies
		: finding.copies.toSorted((a, b) => rank(a) - rank(b)).slice(0, MOST_COPIES);
};

export const showFinding = (reported: Reported, showPath: ShowPath): string => {
	const {finding, advice, added, was} = reported;
	const [first] = finding.copies;
	const lines = first ? countLines(first) : 0;
	const copies = listed(reported);
	const left = finding.copies.length - copies.length;
	const all = importForAll(advice);

	return [
		`${finding.id}  ${capital(whatItIs(finding))}${aside(finding)}: ${finding.copies.length} copies of ${lines} ${lines === 1 ? 'line' : 'lines'}`,
		...copies.map(copy => showCopy(reported, copy, showPath)),
		...(left === 0 ? [] : [`  and ${left} more`]),
		...showDifferences(finding),
		...(was.length > 0 && added.length === 0
			? [
					'  It was accepted when it was smaller. Changing each copy again is the time to merge them.',
				]
			: []),
		`  ${advice.what}${all === null ? '' : ` (${all})`}`,
	].join('\n');
};

const wasPlaces = (copies: readonly string[]): string =>
	copies.map(copy => `  ${copy.replace('#', '  ')}`).join('\n');

/** What became of something that was known. */
export const showStale = (stale: Stale): string => {
	switch (stale.tag) {
		case 'gone':
			return `${stale.known.id}  These aren't copies any more\n${wasPlaces(stale.known.copies)}`;
		case 'fewer':
			return `${stale.known.id}  There are fewer copies of this than there were\n${wasPlaces(stale.known.copies)}`;
		case 'changed':
			return `${stale.known.id}  These were all changed in the same way, so they're still copies\n${wasPlaces(stale.known.copies)}`;
		case 'less':
			return `${stale.known.id}  These were the same and now only part of them is. If that was a fix to one, the others may need it too\n${wasPlaces(stale.known.copies)}`;
	}
};

/** What someone put in the baseline. */
export const showAdded = (added: readonly Known[]): string =>
	[
		...added.map(
			({id, copies}) => `${id}  This has been added to ${BASELINE}\n${wasPlaces(copies)}`,
		),
		`${BASELINE} only ever shrinks. Take these out of it, and merge the copies or say in ${CONFIG}'s exceptions why they're meant to be there.`,
	].join('\n\n');

export const jsonOf = ({finding, advice, added, was}: Reported) => ({
	id: finding.id,
	kind: finding.kind,
	sort: finding.copies[0]?.piece.sort ?? null,
	nodes: finding.size,
	saving: finding.saving,
	copies: finding.copies.map(copy => {
		const {path, first, last} = linesOf(copy.piece);
		return {
			path,
			line: first,
			endLine: last,
			name: nameOf(copy.piece),
			in: copy.piece.definition?.name ?? null,
			isNew: added.includes(copy),
			keep: copy === advice.keep,
			import: advice.imports.get(copy) ?? null,
		};
	}),
	was: was.map(each => each.id),
	differences: differences(finding),
	inputs: finding.needs.inputs,
	outputs: finding.needs.outputs,
	why: advice.why,
	what: advice.what,
});

const nowOf = (stale: Stale): readonly Finding[] => {
	switch (stale.tag) {
		case 'gone':
			return [];
		case 'fewer':
		case 'changed':
			return [stale.now];
		case 'less':
			return stale.now;
	}
};

export const jsonOfStale = (stale: Stale) => ({
	id: stale.known.id,
	tag: stale.tag,
	copies: stale.known.copies,
	now: nowOf(stale).map(finding => finding.id),
});

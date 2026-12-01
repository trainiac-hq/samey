import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Copy, Finding} from './findings.ts';
import {
	andThen,
	ok,
	parseList,
	parseNumber,
	parseObject,
	parseString,
	parseText,
	wrong,
	type Json,
	type Parsed,
} from './json.ts';
import {labelOf} from './places.ts';
import {version} from '../package.json';

export const BASELINE = 'samey.baseline.json';

/** Some copies that were there already. */
export type Known = {
	readonly id: string;
	readonly size: number;
	/** Where they are, by file and definition. */
	readonly copies: readonly string[];
};

export type Baseline = {
	/** The version of samey that made it. Another may find more. */
	readonly by: string;
	readonly known: readonly Known[];
};

export const EMPTY: Baseline = {by: version, known: []};

const FORMAT = 1;

const parseKnown = (json: Json, what: string): Parsed<Known> =>
	andThen(parseObject(json, what, ['id', 'size', 'copies']), object =>
		andThen(parseString(object['id'], `${what}.id`), id =>
			andThen(parseNumber(object['size'], `${what}.size`), size =>
				andThen(parseList(object['copies'], `${what}.copies`, parseString), copies =>
					ok({id, size, copies}),
				),
			),
		),
	);

const parseFormat = (json: Json): Parsed<Json> =>
	typeof json === 'object' && json !== null && 'format' in json && json['format'] === FORMAT
		? ok(json)
		: wrong(`"format" isn't ${FORMAT}, so it isn't from a samey like this one`);

const parseBaseline = (json: Json): Parsed<Baseline> =>
	andThen(parseFormat(json), () =>
		andThen(parseObject(json, 'it', ['format', 'samey', 'known']), object =>
			andThen(parseString(object['samey'], 'samey'), by =>
				andThen(parseList(object['known'], 'known', parseKnown), known => ok({by, known})),
			),
		),
	);

/** What's in the text of a baseline. */
export const readText = (text: string): Parsed<Baseline> => {
	const read = andThen(parseText(text), parseBaseline);
	return read.tag === 'wrong' ? wrong(`${BASELINE}: ${read.why}`) : read;
};

/** What was accepted before, or null when nothing has been. */
export const readBaseline = (root: string): Parsed<Baseline | null> => {
	const path = join(root, BASELINE);
	return existsSync(path) ? readText(readFileSync(path, 'utf8')) : ok(null);
};

/** One line for each, so that two branches that each fix something still merge. */
export const writeBaseline = (root: string, baseline: Baseline): void => {
	const lines = baseline.known
		.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.map(known => `\t\t${JSON.stringify(known)}`);

	writeFileSync(
		join(root, BASELINE),
		`{\n\t"format": ${FORMAT},\n\t"samey": "${baseline.by}",\n\t"known": [\n${lines.join(',\n')}\n\t]\n}\n`,
	);
};

export const knownOf = (finding: Finding): Known => ({
	id: finding.id,
	size: finding.size,
	copies: finding.copies.map(labelOf).toSorted(),
});

/** A finding with copies that weren't there before, or that's bigger than it was. */
export type Fresh = {
	readonly finding: Finding;
	readonly added: readonly Copy[];
	/** What was known of it. */
	readonly was: readonly Known[];
};

/** Something known that isn't as it was, and what it is now. */
export type Stale =
	| {readonly tag: 'gone'; readonly known: Known}
	| {readonly tag: 'fewer'; readonly known: Known; readonly now: Finding}
	/** All of the copies were changed in the same way. */
	| {readonly tag: 'changed'; readonly known: Known; readonly now: Finding}
	/** Only part of the copies is the same. */
	| {readonly tag: 'less'; readonly known: Known; readonly now: readonly Finding[]};

export type Compared = {
	readonly fresh: readonly Fresh[];
	readonly known: readonly Finding[];
	readonly stale: readonly Stale[];
};

/** The copies left once each label has been matched with one that was known. */
const unmatched = (copies: readonly Copy[], labels: readonly string[]): Copy[] =>
	copies.reduce<{left: string[]; added: Copy[]}>(
		(sofar, copy) => {
			const at = sofar.left.indexOf(labelOf(copy));

			if (at === -1) {
				sofar.added.push(copy);
			} else {
				sofar.left.splice(at, 1);
			}

			return sofar;
		},
		{left: [...labels], added: []},
	).added;

type Matched =
	| {readonly tag: 'same'; readonly finding: Finding; readonly known: Known}
	| {readonly tag: 'piece'; readonly finding: Finding; readonly known: Known}
	| {readonly tag: 'fresh'; readonly finding: Finding};

const isPartOf = (inner: readonly string[], outer: readonly string[]): boolean =>
	inner.reduce<readonly string[] | null>((left, each) => {
		const at = left?.indexOf(each) ?? -1;
		return left && at !== -1 ? left.toSpliced(at, 1) : null;
	}, outer) !== null;

/** Whether a finding is in the places that something known was in, or the other way around. */
const isWhere = ({copies}: Finding, known: Known): boolean => {
	const labels = copies.map(labelOf);
	return isPartOf(labels, known.copies) || isPartOf(known.copies, labels);
};

/**
 * Compares what's there with what was known. When someone edits one of two
 * copies the rest of them may still be alike, under another id. That isn't
 * new, so a finding between places already known to share code counts as a
 * piece of it, for as long as all of those together are no bigger than it was.
 */
export const compareWith = (baseline: Baseline, findings: readonly Finding[]): Compared => {
	const byId = new Map(baseline.known.map(known => [known.id, known]));
	const ids = new Set(findings.map(finding => finding.id));
	const room = new Map(
		baseline.known.filter(known => !ids.has(known.id)).map(known => [known, known.size]),
	);

	const matched = findings.map((finding): Matched => {
		const same = byId.get(finding.id);

		if (same) {
			return finding.copies.length > same.copies.length
				? {tag: 'fresh', finding}
				: {tag: 'same', finding, known: same};
		}

		const whole = [...room].find(
			([known, size]) =>
				finding.size <= size && unmatched(finding.copies, known.copies).length === 0,
		)?.[0];

		if (whole) {
			room.set(whole, (room.get(whole) ?? 0) - finding.size);
			return {tag: 'piece', finding, known: whole};
		}

		return {tag: 'fresh', finding};
	});

	const piecesOf = (known: Known): readonly Finding[] =>
		matched.flatMap(each => (each.tag === 'piece' && each.known === known ? [each.finding] : []));

	const left = baseline.known.filter(known => !ids.has(known.id) && piecesOf(known).length === 0);

	const fresh = matched.flatMap((each): Fresh[] => {
		if (each.tag !== 'fresh') {
			return [];
		}

		const {finding} = each;
		const same = byId.get(finding.id);
		const was = same ? [same] : left.filter(known => isWhere(finding, known));
		const labels = was.flatMap(known => known.copies);
		return [{finding, was, added: unmatched(finding.copies, labels)}];
	});

	const grown = new Set(fresh.flatMap(each => each.was));

	const stale = baseline.known.flatMap((known): Stale[] => {
		const pieces = piecesOf(known);
		const [first] = pieces;

		if (first) {
			return pieces.length === 1 &&
				first.size === known.size &&
				first.copies.length === known.copies.length
				? [{tag: 'changed', known, now: first}]
				: [{tag: 'less', known, now: pieces}];
		}

		if (!ids.has(known.id)) {
			return grown.has(known) ? [] : [{tag: 'gone', known}];
		}

		const same = matched.find(each => each.tag === 'same' && each.known === known);
		return same && same.finding.copies.length < known.copies.length
			? [{tag: 'fewer', known, now: same.finding}]
			: [];
	});

	return {
		fresh,
		known: matched.flatMap(each => (each.tag === 'fresh' ? [] : [each.finding])),
		stale,
	};
};

/** The baseline without what's been fixed. Nothing is ever added to it. */
export const pruned = (baseline: Baseline, findings: readonly Finding[]): Baseline => {
	const {fresh, known} = compareWith(baseline, findings);
	const grown = new Set(fresh.flatMap(each => each.was));

	return {by: baseline.by, known: [...known.map(knownOf), ...grown]};
};

/**
 * What a baseline has that it didn't before. It only ever shrinks, but what's
 * left of something can have a new id, and another samey can find more.
 */
export const addedTo = (before: Baseline, after: Baseline): readonly Known[] =>
	before.by === after.by
		? after.known.filter(
				({id, size, copies}) =>
					!before.known.some(
						was =>
							(was.id === id && copies.length <= was.copies.length) ||
							(size <= was.size && isPartOf(copies, was.copies)),
					),
			)
		: [];

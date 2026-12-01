import {adviceOn, filesOf, type Ages} from './advice.ts';
import {agesKept} from './cache.ts';
import {
	addedTo,
	BASELINE,
	compareWith,
	EMPTY,
	readBaseline,
	readText,
	type Baseline,
	type Compared,
	type Fresh,
	type Known,
} from './baseline.ts';
import {lap} from './clock.ts';
import {CONFIG, readConfig, type Config, type Exception} from './config.ts';
import {withoutExceptions} from './exceptions.ts';
import type {Copy, Finding} from './findings.ts';
import {matcher} from './glob.ts';
import {linesOf} from './places.ts';
import {jsonOf, jsonOfStale, showAdded, showFinding, showStale, type Reported} from './report.ts';
import {
	agesOf,
	changesSince,
	fileSince,
	HEAD,
	pathFrom,
	pathFromRoot,
	repositoryOf,
	type Changes,
	type Since,
} from './repository.ts';
import {failed, plural, type Done} from './done.ts';
import type {Unreadable} from './load.ts';
import {findAll, readProject, type Project} from './samey.ts';

export type Asked = {
	readonly root: string;
	readonly folder: string;
	/** Only findings with a copy in one of these, when there are any. */
	readonly paths: readonly string[];
	readonly since: string | undefined;
	readonly json: boolean;
};

const isChanged =
	(changes: Changes) =>
	(copy: Copy): boolean => {
		const {path, first, last} = linesOf(copy.piece);
		return (changes.get(path) ?? []).some(each => each.first <= last && each.last >= first);
	};

const NOTHING: Changes = new Map();
const UNCHANGED: Since = {tag: 'changes', changes: NOTHING};

/** What's only just been written of some findings: since a ref, or not committed yet. */
const changesFor = (asked: Asked, {untracked}: Project, findings: readonly Finding[]): Since =>
	findings.length === 0
		? UNCHANGED
		: changesSince(asked.root, asked.since ?? HEAD, filesOf(findings), untracked);

type Read = {
	readonly config: Config;
	readonly project: Project;
	readonly findings: readonly Finding[];
	readonly unused: readonly Exception[];
};

const MOST_UNREADABLE = 10;

const showUnreadable = (files: readonly Unreadable[]): string => {
	const more = files.length - MOST_UNREADABLE;

	return [
		...files.slice(0, MOST_UNREADABLE).map(each => `Couldn't parse ${each.path}: ${each.why}`),
		...(more > 0 ? [`and ${more} more`] : []),
		`If samey isn't meant to read ${files.length === 1 ? 'it, add it' : 'them, add them'} to "ignore" in ${CONFIG}.`,
	].join('\n');
};

/** Reads everything and finds what there is, or says why it can't. */
export const readEverything = async (root: string): Promise<Read | {readonly why: string}> => {
	const config = readConfig(root);

	if (config.tag === 'wrong') {
		return {why: config.why};
	}

	const project = await readProject(root, config.value);
	project.keep();
	lap('keeping what was read');
	const [bad] = project.unreadable;

	if (bad) {
		return {why: showUnreadable(project.unreadable)};
	}

	const {findings, unused} = withoutExceptions(
		findAll(project, config.value),
		config.value.exceptions,
	);
	return {config: config.value, project, findings, unused};
};

const reportOn = (
	project: Project,
	findings: readonly Fresh[],
	isNew: (copy: Copy) => boolean,
): Reported[] => {
	const ages: Ages = {
		files: agesKept(
			repositoryOf(project.root),
			filesOf(findings.map(each => each.finding)).filter(path => !project.untracked.includes(path)),
			paths => agesOf(project.root, paths),
		),
		isNew,
	};

	return findings.map(({finding, added, was}) => {
		const news = added.filter(copy => added.length < finding.copies.length || isNew(copy));
		return {finding, added: news, was, advice: adviceOn(project, finding, ages, news)};
	});
};

const inPaths = (asked: Asked): ((finding: Finding) => boolean) => {
	if (asked.paths.length === 0) {
		return () => true;
	}

	const paths = asked.paths.map(path => pathFromRoot(asked.root, asked.folder, path));
	const isIn = matcher(paths.map(path => (path === '' ? '**' : path)));
	return finding => finding.copies.some(copy => isIn(copy.piece.module.path));
};

const seconds = (from: number): string => `${((performance.now() - from) / 1000).toFixed(1)} s`;

/** What's been added to the baseline by hand, going by what it was. */
const addedByHand = (was: string | null, baseline: Baseline | null): readonly Known[] => {
	const before = was === null ? null : readText(was);
	return baseline && before?.tag === 'ok' ? addedTo(before.value, baseline) : [];
};

const showUnused = (unused: readonly Exception[]): string[] =>
	unused.map(
		each =>
			`An exception in ${CONFIG} covers nothing any more, so delete it: ${each.copies.join(', ')}`,
	);

const summary = (compared: Compared, shown: number, project: Project, from: number): string => {
	const known = compared.known.length;

	return `${shown === 0 ? 'Nothing new' : `${plural(shown, 'thing')} to merge`}${
		known === 0 ? '' : `, ${known} known already`
	}. Read ${plural(project.modules.length, 'file')} in ${seconds(from)}.`;
};

/** Says what has been copied that the baseline doesn't know of. */
export const check = async (asked: Asked): Promise<Done> => {
	const from = performance.now();
	const baseline = readBaseline(asked.root);

	if (baseline.tag === 'wrong') {
		return failed(baseline.why);
	}

	const showPath = pathFrom(asked.root, asked.folder);
	const isEverything = asked.paths.length === 0;
	const wasBaseline =
		isEverything && baseline.value ? fileSince(asked.root, asked.since ?? HEAD, BASELINE) : null;
	const all = await readEverything(asked.root);

	if ('why' in all) {
		return failed(all.why);
	}

	const compared = compareWith(baseline.value ?? EMPTY, all.findings);
	const changes = changesFor(
		asked,
		all.project,
		compared.fresh.map(each => each.finding),
	);

	if (changes.tag === 'failed' && asked.since !== undefined) {
		return failed(`Couldn't see what changed since ${asked.since}: ${changes.why}`);
	}

	const isNew = isChanged(changes.tag === 'changes' ? changes.changes : NOTHING);
	const isIn = inPaths(asked);
	const fresh = compared.fresh.filter(
		({finding}) => isIn(finding) && (asked.since === undefined || finding.copies.some(isNew)),
	);
	const stale = isEverything ? compared.stale : [];
	const unused = isEverything ? all.unused : [];
	const added = addedByHand(await wasBaseline, baseline.value);
	const reported = reportOn(all.project, fresh, isNew);
	const code = reported.length + stale.length + unused.length + added.length > 0 ? 1 : 0;

	if (asked.json) {
		return {
			out: JSON.stringify(
				{
					new: reported.map(jsonOf),
					stale: stale.map(jsonOfStale),
					addedToBaseline: added,
					unusedExceptions: unused,
					known: compared.known.length,
					files: all.project.modules.length,
				},
				null,
				'\t',
			),
			err: '',
			code,
		};
	}

	return {
		out: [
			...reported.map(each => showFinding(each, showPath)),
			...stale.map(showStale),
			...(stale.length > 0
				? [`${BASELINE} is out of date: run \`samey accept --prune\` and commit it.`]
				: []),
			...(added.length > 0 ? [showAdded(added)] : []),
			...showUnused(unused),
			summary(compared, reported.length, all.project, from) +
				(reported.length === 0
					? ''
					: `\nIf copies are meant to be there, say where and why in ${CONFIG}'s exceptions.`),
		].join('\n\n'),
		err: '',
		code,
	};
};

/** Says everything that has been copied. */
export const list = async (asked: Asked): Promise<Done> => {
	const from = performance.now();
	const all = await readEverything(asked.root);

	if ('why' in all) {
		return failed(all.why);
	}

	const changes = changesFor(asked, all.project, all.findings);

	if (changes.tag === 'failed' && asked.since !== undefined) {
		return failed(`Couldn't see what changed since ${asked.since}: ${changes.why}`);
	}

	const isNew = isChanged(changes.tag === 'changes' ? changes.changes : NOTHING);
	const isIn = inPaths(asked);
	const shown = all.findings.filter(
		finding => isIn(finding) && (asked.since === undefined || finding.copies.some(isNew)),
	);
	const reported = reportOn(
		all.project,
		shown.map(finding => ({finding, added: finding.copies, was: []})),
		isNew,
	);

	const showPath = pathFrom(asked.root, asked.folder);

	return {
		out: asked.json
			? JSON.stringify(
					{findings: reported.map(jsonOf), files: all.project.modules.length},
					null,
					'\t',
				)
			: [
					...reported.map(each => showFinding(each, showPath)),
					`${plural(reported.length, 'thing')} to merge. Read ${plural(all.project.modules.length, 'file')} in ${seconds(from)}.`,
				].join('\n\n'),
		err: '',
		code: 0,
	};
};

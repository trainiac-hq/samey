import type {Copy, Finding} from './findings.ts';
import {childrenOf, IS} from './forest.ts';
import {canImport, importOf, isApart, isShareable} from './imports.ts';
import type {Definition, Module} from './module.ts';
import {linesOf} from './places.ts';
import type {Project} from './samey.ts';
import {isTestFile} from './tests.ts';

export type Advice = {
	/** The copy to keep, when one of them can be. */
	readonly keep: Copy | null;
	/** Why that one. */
	readonly why: string | null;
	/** What to do, in a sentence or two. */
	readonly what: string;
	/** The import each other copy needs, where we know it. */
	readonly imports: ReadonlyMap<Copy, string>;
};

/** What's known about when code was written. */
export type Ages = {
	/** When each file was first committed, which takes a while to find out. */
	readonly files: () => ReadonlyMap<string, number>;
	/** Whether a copy has only just been written. */
	readonly isNew: (copy: Copy) => boolean;
};

const list = (words: readonly string[], and = 'and'): string =>
	words.length < 2
		? words.join('')
		: `${words.slice(0, -1).join(', ')} ${and} ${words.slice(-1).join('')}`;

const definitionOf = (copy: Copy): Definition | null =>
	copy.piece.whole ? copy.piece.definition : null;

/** The function that does nothing else than some code, which can be called instead. */
const bodyOwner = (copy: Copy): Definition | null => {
	const {module, definition, sort, nodes} = copy.piece;

	if (definition === null || (sort !== 'statements' && sort !== 'expression')) {
		return null;
	}

	const {forest} = module;
	const body =
		forest.marks[definition.node] === IS.function
			? childrenOf(forest, definition.node).at(-1)
			: undefined;
	const statements = body === undefined ? [] : childrenOf(forest, body);
	const [first = -1] = statements;
	const start = forest.marks[first] === IS.return ? first + 1 : first;

	return statements.length === nodes.length && (nodes[0] === first || nodes[0] === start)
		? definition
		: null;
};

/** A copy that could be the one that stays. */
type Choice = {
	readonly copy: Copy;
	readonly definition: Definition;
	/** How many of those that would use it could import it. */
	readonly importers: number;
	/** How many modules already do. */
	readonly users: number;
	readonly isNew: boolean;
	readonly isTest: boolean;
	/** How many modules it needs, which nothing it's in can be. */
	readonly reach: number;
	readonly age: () => number;
};

const compareUses = (a: Choice, b: Choice): number =>
	b.importers - a.importers ||
	Number(a.isTest) - Number(b.isTest) ||
	Number(a.isNew) - Number(b.isNew) ||
	Number(b.definition.exportedAs !== null) - Number(a.definition.exportedAs !== null) ||
	b.users - a.users;

const compareChoices = (a: Choice, b: Choice): number =>
	compareUses(a, b) ||
	a.reach - b.reach ||
	a.age() - b.age() ||
	(a.copy.piece.module.path < b.copy.piece.module.path ? -1 : 1);

/** Whether one copy could use another. A package isn't asked to show others what it keeps to itself. */
const canUse = (project: Project, from: Copy, to: Copy, definition: Definition): boolean =>
	canImport(project, from.piece.module, to.piece.module) &&
	!isApart(project, [from.piece, to.piece]) &&
	(definition.exportedAs !== null ||
		project.reach.packageOf(from.piece.module) === project.reach.packageOf(to.piece.module));

const choicesOf = (
	project: Project,
	copies: readonly Copy[],
	users: readonly Copy[],
	ages: Ages,
): Choice[] =>
	copies
		.flatMap((copy): Choice[] => {
			const definition = definitionOf(copy) ?? bodyOwner(copy);
			const {module} = copy.piece;

			return definition
				? [
						{
							copy,
							definition,
							importers: users.filter(other => canUse(project, other, copy, definition)).length,
							users: project.links.usersOf(definition).length,
							isNew: ages.isNew(copy),
							isTest: isTestFile(module.path),
							reach: project.links.reachedFrom(module).size,
							age: () => ages.files().get(module.path) ?? Number.POSITIVE_INFINITY,
						},
					]
				: [];
		})
		.toSorted(compareChoices);

const whyKeep = (best: Choice, others: readonly Choice[]): string | null => {
	const rivals = others.filter(other => compareUses(best, other) === 0);
	const reasons = [
		...(best.definition.exportedAs !== null && !best.isTest ? ["it's exported"] : []),
		...(best.users > 0
			? [`${best.users} ${best.users === 1 ? 'module uses' : 'modules use'} it`]
			: []),
		...(!best.isTest && others.some(other => other.isTest) ? ["it isn't in a test"] : []),
		...(!best.isNew && others.every(other => other.isNew)
			? ['it was there first']
			: rivals.length === 0
				? []
				: rivals.every(other => best.reach < other.reach)
					? [best.reach === 0 ? 'it imports none of the rest' : 'it imports the least']
					: rivals.every(other => best.reach === other.reach && best.age() < other.age())
						? ["it's the oldest"]
						: []),
	];

	return others.length === 0 || reasons.length === 0 ? null : list(reasons.slice(0, 2));
};

/** Somewhere all of the copies could get it from. */
const somewhere = (project: Project, copies: readonly Copy[]): string => {
	const modules = new Set(copies.map(copy => copy.piece.module));
	const packages = [...new Set(copies.map(copy => project.reach.packageOf(copy.piece.module)))];

	if (modules.size === 1) {
		return 'this file';
	}

	if (copies.every(copy => isTestFile(copy.piece.module.path))) {
		return 'a helper that the tests share';
	}

	if (packages.length === 1) {
		return 'a module they can all import';
	}

	const named = (each: string): string => each || 'the root';
	const both = packages.length === 2 ? 'both' : 'all';
	const shared = isApart(
		project,
		copies.map(copy => copy.piece),
	)
		? []
		: project.reach.shared(packages);
	const [own] = shared.filter(each => packages.includes(each));

	if (own !== undefined) {
		const others = packages.filter(each => each !== own).map(named);
		return `${named(own)}, which ${list(others)} ${others.length === 1 ? 'imports' : 'import'} from already`;
	}

	return shared.length === 0
		? `a package that ${list(packages.map(named))} can ${both} import`
		: `a package they can ${both} import, as they do ${list(shared.slice(0, 2).map(named))}`;
};

const isJsx = ({piece}: Copy): boolean =>
	piece.nodes.some(node => piece.module.forest.marks[node] === IS.jsx);

const isProperties = ({piece}: Copy): boolean =>
	piece.sort === 'items' &&
	piece.nodes.every(node => piece.module.forest.marks[node] === IS.property);

/** What to make of some copies, and what it takes and gives. */
const oneOf = (finding: Finding): string => {
	const [first] = finding.copies;
	const takes = [
		...finding.needs.inputs,
		...(finding.differing.length > 0 ? ['what differs'] : []),
	];
	const gives = [
		...finding.needs.outputs,
		...(first && isProperties(first) ? ['an object to spread'] : []),
	];
	const noun =
		first && isJsx(first) && first.piece.sort !== 'function'
			? 'component'
			: first?.piece.sort === 'type' || first?.piece.sort === 'class'
				? first.piece.sort
				: 'function';

	return `one ${noun}${takes.length === 0 ? '' : ` that takes ${list(takes)}`}${
		gives.length === 0 ? '' : `${takes.length === 0 ? ' that' : ' and'} gives back ${list(gives)}`
	}`;
};

const NONE: ReadonlyMap<Copy, string> = new Map();

const takeOut = (project: Project, finding: Finding): Advice => ({
	keep: null,
	why: null,
	what: `Make it ${oneOf(finding)}, in ${somewhere(project, finding.copies)}.`,
	imports: NONE,
});

type Found = {readonly module: Module; readonly definition: Definition};

/** The definitions in the project that some code names, in order. */
const namedIn = (project: Project, {piece}: Copy): Found[] => {
	const {module, stretches} = piece;
	const {marks, refs} = module.forest;

	return stretches.flatMap(({from, to}) =>
		[...marks.subarray(from, to)].flatMap((mark, index) => {
			const name = mark === IS.outer ? module.names[refs[from + index] ?? 0] : undefined;
			const place = name ? project.links.place(module, name) : null;
			return place?.tag === 'definition' && place.definition !== piece.definition ? [place] : [];
		}),
	);
};

/** The definitions of types that some code names, in order. */
const typesIn = (project: Project, copy: Copy): Definition[] =>
	namedIn(project, copy).flatMap(({definition}) =>
		definition.role === 'type' ? [definition] : [],
	);

/** A module that some code could go to, and the type of its that the code is about. */
type Home = {readonly module: Module; readonly type: Definition};

/**
 * The module that a Gleam function's type is in, where it would go if it
 * wasn't in any of these, when they could all get it from there.
 */
const homeOf = (project: Project, copies: readonly Copy[]): Home | null => {
	const [first] = copies;
	const isApart = (copy: Copy): boolean =>
		isTestFile(copy.piece.module.path) || /(^|\/)dev\//.test(copy.piece.module.path);

	if (!first || first.piece.module.language !== 'gleam' || copies.every(isApart)) {
		return null;
	}

	const named = namedIn(project, first);
	const needed = [...new Set(named.map(each => each.module))];
	const homes = named.filter(
		({module, definition}) =>
			definition.role === 'type' &&
			!copies.some(copy => copy.piece.module === module) &&
			copies.every(copy => canImport(project, copy.piece.module, module)) &&
			needed.every(other => canImport(project, module, other)) &&
			project.reach.packageOf(module) === project.reach.packageOf(first.piece.module),
	);
	const [best] = homes.toSorted(
		(a, b) => project.links.reachedFrom(b.module).size - project.links.reachedFrom(a.module).size,
	);

	return best ? {module: best.module, type: best.definition} : null;
};

/**
 * Types that each copy has its own of. Gleam won't take one for another, so
 * they have to be made one first.
 */
const typesToMerge = (project: Project, [first, second]: readonly Copy[]): string[] => {
	if (!first || !second || first.piece.module.language !== 'gleam') {
		return [];
	}

	const theirs = typesIn(project, second);
	const own = typesIn(project, first).filter(
		(definition, index) => theirs[index] !== undefined && theirs[index] !== definition,
	);
	return [...new Set(own.map(definition => definition.name))];
};

const mergingTypes = (project: Project, copies: readonly Copy[]): string => {
	const types = typesToMerge(project, copies);
	return types.length === 0
		? ''
		: `Merge ${list(types)} first, which ${types.length === 1 ? 'is a copy' : 'are copies'} too. `;
};

const isSameFile = (copies: readonly Copy[]): boolean =>
	new Set(copies.map(copy => copy.piece.module)).size === 1;

const theOther = (count: number): string => (count === 1 ? 'the other' : `the other ${count}`);

const makePublic = (module: Module, definition: Definition): string =>
	definition.exportedAs !== null
		? ''
		: module.language === 'gleam'
			? `Make ${definition.name} pub. `
			: `Export ${definition.name}. `;

const importing = (
	project: Project,
	best: Choice,
	others: readonly Copy[],
): ReadonlyMap<Copy, string> =>
	new Map(
		others.flatMap(other => {
			const text = importOf(project, other.piece.module, best.copy.piece.module, best.definition);
			return text === null ? [] : [[other, text] as const];
		}),
	);

/** Says which packages keep a copy of their own. */
const leaving = (project: Project, copies: readonly Copy[]): string => {
	const packages = [
		...new Set(copies.map(copy => project.reach.packageOf(copy.piece.module) || 'The root')),
	];
	return packages.length === 0
		? ''
		: ` ${list(packages)} ${packages.length === 1 ? 'keeps its' : 'keep their'} own.`;
};

/** Copies that are each a whole definition, and no different. */
const mergeWhole = (project: Project, finding: Finding, choices: readonly Choice[]): Advice => {
	const [best] = choices;

	if (!best) {
		return takeOut(project, finding);
	}

	const rest = finding.copies.filter(copy => copy !== best.copy);
	const {module} = best.copy.piece;
	const {name} = best.definition;
	const why = whyKeep(best, choices.slice(1));
	const first = mergingTypes(project, finding.copies);
	const home = first === '' && best.users === 0 ? homeOf(project, finding.copies) : null;

	if (home) {
		return {
			keep: best.copy,
			why: null,
			what: `Move ${name} to ${home.module.path}, where ${home.type.name} is, and import it in each.`,
			imports: new Map(
				finding.copies.flatMap(copy => {
					const text = importOf(project, copy.piece.module, home.module, best.definition);
					return text === null ? [] : [[copy, text] as const];
				}),
			),
		};
	}

	if (isSameFile(finding.copies)) {
		return {
			keep: best.copy,
			why,
			what: `Use ${name} for ${rest.length === 1 ? 'both' : 'all of them'} and delete ${theOther(rest.length)}.`,
			imports: NONE,
		};
	}

	const able = rest.filter(other => canUse(project, other, best.copy, best.definition));
	const stranded = rest.filter(other => !able.includes(other));
	const ours = project.reach.packageOf(module);
	const apart = stranded.filter(other => project.reach.packageOf(other.piece.module) !== ours);

	// What's in packages that can't import it can keep its own.
	if (able.length > 0 && apart.length === stranded.length && isShareable(module)) {
		return {
			keep: best.copy,
			why,
			what: `${first}${makePublic(module, best.definition)}Import it in ${theOther(able.length)} and delete ${able.length === 1 ? 'that one' : 'those'}.${leaving(project, stranded)}`,
			imports: importing(project, best, able),
		};
	}

	const circles = stranded.filter(
		other => module.language === 'gleam' && project.links.wouldCircle(other.piece.module, module),
	);
	const [circle] = circles;

	return {
		keep: best.copy,
		why,
		what: circle
			? `${first}Move ${name} to a module that imports none of these, because ${module.path} imports ${circle.piece.module.path} already, and import it in each.`
			: `${first}Move ${name} to ${somewhere(project, finding.copies)}, and import it in each.`,
		imports: NONE,
	};
};

/** What to do with copies that are only just written: use one that was there. */
const useInstead = (
	project: Project,
	finding: Finding,
	added: readonly Copy[],
	ages: Ages,
): Advice | null => {
	const old = finding.copies.filter(copy => !added.includes(copy));
	const [best, ...others] = choicesOf(project, old, added, ages);
	const [first] = added;

	if (!best || !first || best.importers < added.length) {
		return null;
	}

	const {name} = best.definition;
	const {module} = best.copy.piece;
	const isInFile = added.every(copy => copy.piece.module === module);
	const ready = isInFile
		? ''
		: mergingTypes(project, [best.copy, first]) + makePublic(module, best.definition);
	const news = added.length === 1 ? 'the new one' : `the ${added.length} new ones`;

	return {
		keep: best.copy,
		why: whyKeep(best, others) ?? 'it was there first',
		what: finding.copies.every(copy => copy.piece.whole)
			? `${ready}${isInFile ? `Use ${name}` : 'Import it'} and delete ${news}.`
			: `${name} does this already. ${ready}Call it in ${news} instead.`,
		imports: importing(project, best, added),
	};
};

/** What to do about a finding, given which of its copies are only just written. */
export const adviceOn = (
	project: Project,
	finding: Finding,
	ages: Ages,
	added: readonly Copy[],
): Advice => {
	if (finding.kind === 'nearly') {
		return takeOut(project, finding);
	}

	const instead =
		added.length > 0 && added.length < finding.copies.length
			? useInstead(project, finding, added, ages)
			: null;

	if (instead) {
		return instead;
	}

	const choices = choicesOf(project, finding.copies, finding.copies, ages);

	if (finding.copies.every(copy => copy.piece.whole)) {
		return mergeWhole(project, finding, choices);
	}

	const [best] = choices;
	const rest = finding.copies.filter(copy => copy !== best?.copy);

	// When one of them is a function already, the others can call it.
	return best &&
		rest.every(copy => canImport(project, copy.piece.module, best.copy.piece.module)) &&
		!isApart(
			project,
			finding.copies.map(copy => copy.piece),
		)
		? {
				keep: best.copy,
				why: null,
				what: `${best.definition.name} does this already. ${isSameFile(finding.copies) ? '' : makePublic(best.copy.piece.module, best.definition)}Call it in ${theOther(rest.length)}.`,
				imports: importing(project, best, rest),
			}
		: takeOut(project, finding);
};

/** The files whose age matters to some findings. */
export const filesOf = (findings: readonly Finding[]): string[] => [
	...new Set(findings.flatMap(finding => finding.copies.map(copy => linesOf(copy.piece).path))),
];

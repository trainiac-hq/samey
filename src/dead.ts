import {lap} from './clock.ts';
import {CONFIG, readConfig, type Used} from './config.ts';
import {dependenciesIn, type Unneeded} from './dependencies.ts';
import {failed, plural, type Done} from './done.ts';
import {entriesOf, outsidersIn} from './entries.ts';
import {childrenOf, IS, type Forest} from './forest.ts';
import {matcher} from './glob.ts';
import {lineStartsOf} from './lines.ts';
import {gleamModule} from './links.ts';
import {manifestsIn, type Manifest} from './manifests.ts';
import type {Definition, Module, Use} from './module.ts';
import {lineAt} from './places.ts';
import {packageOf} from './projects.ts';
import {pathFrom, pathFromRoot} from './repository.ts';
import {readProject, type Project} from './samey.ts';
import {isTestFile} from './tests.ts';
import {ownOf} from './tree.ts';
import {isModule, reach, usesOf, type Thing, type Uses} from './uses.ts';

/** Who uses something, when it's fewer than it's there for. */
export type By = 'nothing' | 'tests' | 'its own file';

export type Dead =
	| {readonly tag: 'package'; readonly folder: string; readonly by: By; readonly lines: number}
	| {readonly tag: 'module'; readonly module: Module; readonly by: By; readonly lines: number}
	| {
			readonly tag: 'definition';
			readonly module: Module;
			readonly definition: Definition;
			readonly by: By;
			readonly lines: number;
	  }
	/** A name that a file gives on. */
	| {
			readonly tag: 'reexport';
			readonly module: Module;
			readonly name: string;
			readonly by: By;
			readonly lines: number;
	  }
	| ({readonly tag: 'dependency'} & Unneeded);

export type Found = {
	readonly dead: readonly Dead[];
	readonly stale: readonly Used[];
	/** Manifests whose packages aren't installed, so there's no knowing what they give. */
	readonly unknown: readonly string[];
};

const countLines = (module: Module): number => lineStartsOf(module.text().trimEnd()).length;

const linesOf = (module: Module, {start, end}: Definition): number =>
	lineAt(module, Math.max(start, end - 1)) - lineAt(module, start) + 1;

/** Whether it says that it's only public for what's next to it, such as tests. */
const isInternal = (module: Module, {start}: Definition): boolean => {
	const isAside = (line: string): boolean => /^\s*(@|\/\/|\/\*|\*)/.test(line);
	const above = module.text().slice(0, start).split('\n').slice(0, -1);
	const from = above.findLastIndex(line => !isAside(line)) + 1;
	const below = module.text().slice(start).split('\n');
	return [
		...above.slice(from),
		...below.slice(
			0,
			below.findIndex(line => !isAside(line)),
		),
	].some(line => /@internal\b/.test(line));
};

const isExported = ({exportedAs}: Definition): boolean => exportedAs !== null;

/** The names in what a definition looks like from outside: not in what it does. */
const outwardNames = (module: Module, definition: Definition): readonly Use[] => {
	const {marks, next, refs} = module.forest;
	const end = next[definition.node] ?? 0;
	const bodies = definition.role === 'function' ? bodyOf(module.forest, definition.node) : null;

	return [
		...definition.besides,
		...[...marks.subarray(definition.node, end)].flatMap((mark, index) => {
			const node = definition.node + index;
			const isInBody = bodies !== null && node >= bodies;
			const use = mark === IS.outer && !isInBody ? module.names[refs[node] ?? 0] : undefined;
			return use ? [use] : [];
		}),
	];
};

/** Where what a function does starts. It's the last thing under it. */
const bodyOf = ({marks, next}: Forest, node: number): number | null => {
	const end = next[node] ?? 0;

	const last = (child: number): number => {
		const after = next[child] ?? end;
		return after < end ? last(after) : child;
	};

	const found = node + 1 < end ? last(node + 1) : null;
	return found !== null && marks[found] === IS.block ? found : null;
};

/** Whether a Gleam function says what it takes and returns, all of it. */
const saysTypes = ({marks, next}: Forest, {node, role, besides}: Definition): boolean => {
	if (role !== 'function') {
		return true;
	}

	const params = node + 1;
	const end = next[params] ?? 0;

	const areTyped = (param: number): boolean =>
		param >= end || (marks[param] === IS.typed && areTyped(next[param] ?? end));

	return marks[params] === IS.params && areTyped(params + 1) && besides.length > 0;
};

/**
 * What has to stay public because something public mentions it: Gleam won't
 * have a private type in what another module can see.
 */
const alsoPublic = (
	module: Module,
	definitions: readonly Definition[],
	seen: Set<Definition>,
): Set<Definition> => {
	const byName = new Map(
		module.definitions.flatMap(each =>
			[each.name, ...each.alsoNames].map(name => [name, each] as const),
		),
	);

	definitions.forEach(definition => {
		if (seen.has(definition)) {
			return;
		}

		seen.add(definition);
		const names = isOpaque(module, definition)
			? []
			: saysTypes(module.forest, definition)
				? outwardNames(module, definition)
				: [...outwardNames(module, definition), ...everyName(module, definition)];
		alsoPublic(
			module,
			names
				.filter(use => use.from === '')
				.flatMap(use => byName.get(use.name) ?? [])
				.filter(each => each.role === 'type'),
			seen,
		);
	});

	return seen;
};

/** Whether only its own module sees what's in a Gleam type. */
const isOpaque = ({forest}: Module, {node, role}: Definition): boolean =>
	role === 'type' &&
	forest.own[node] === ownOf('custom type', 'opaque', childrenOf(forest, node).length);

const everyName = (module: Module, {node}: Definition): readonly Use[] => {
	const {marks, next, refs} = module.forest;
	return [...marks.subarray(node, next[node])].flatMap((mark, index) => {
		const use = mark === IS.outer ? module.names[refs[node + index] ?? 0] : undefined;
		return use ? [use] : [];
	});
};

/** What's used by another module, or something that isn't code. */
const usedElsewhere = (
	modules: readonly Module[],
	entries: readonly Thing[],
	uses: Uses,
): ReadonlySet<Definition> => {
	const found = new Set<Definition>();
	const note = (from: Module | undefined, thing: Thing): void => {
		if (!isModule(thing) && uses.home(thing) !== from) {
			found.add(thing);
		}
	};

	entries.forEach(thing => note(undefined, thing));
	modules.forEach(module =>
		[module, ...module.definitions].forEach(thing =>
			uses.of(thing).forEach(each => note(module, each)),
		),
	);
	return found;
};

const by = (thing: Thing, alive: ReadonlySet<Thing>, tested: ReadonlySet<Thing>): By | null =>
	alive.has(thing) ? null : tested.has(thing) ? 'tests' : 'nothing';

const isAnyIn = (things: readonly Thing[], set: ReadonlySet<Thing>): boolean =>
	things.some(each => set.has(each));

/** A module's own word on whether it's used: that it's loaded, or in Gleam that anything in it is. */
const signsOf = (module: Module): readonly Thing[] =>
	module.language === 'gleam' ? module.definitions : [module];

const whose = (
	signs: readonly Thing[],
	alive: ReadonlySet<Thing>,
	tested: ReadonlySet<Thing>,
): By | null => (isAnyIn(signs, alive) ? null : isAnyIn(signs, tested) ? 'tests' : 'nothing');

const isGleamSource = (project: Project, module: Module): boolean => {
	const found = gleamModule(module.path, project.packages.gleam);
	return (
		found !== null && module.path.startsWith(`${found.folder === '' ? '' : `${found.folder}/`}src/`)
	);
};

export const findDead = (project: Project, used: readonly Used[]): Found => {
	const manifests = manifestsIn(project.root, project.files);
	const outsiders = outsidersIn(project);
	const modules = [...project.modules, ...outsiders];
	lap(`reading ${outsiders.length} other files`);
	const uses = usesOf(modules, project.links);
	const entries = entriesOf(project, outsiders, manifests, uses, used);
	lap('finding what starts');
	const started = reach(entries.code, uses);
	const tested = reach([...entries.code, ...entries.tests], uses);
	const forTests = project.modules
		.filter(module => !isTestFile(module.path))
		.flatMap(module =>
			module.definitions.filter(
				each => tested.has(each) && !started.has(each) && isInternal(module, each),
			),
		);
	const alive = forTests.length === 0 ? started : reach([...entries.code, ...forTests], uses);
	lap('following what they use');
	const elsewhere = usedElsewhere(modules, [...entries.code, ...entries.tests], uses);
	lap('following everything else');

	const isGiven = new Set(elsewhere);

	const inModule = (module: Module): Dead[] => {
		const isTests = isTestFile(module.path);
		const stays =
			module.language === 'gleam'
				? alsoPublic(
						module,
						module.definitions.filter(each => isExported(each) && isGiven.has(each)),
						new Set(),
					)
				: new Set<Definition>();

		return module.definitions.flatMap((definition): Dead[] => {
			const found = by(definition, alive, tested);
			const isLess = isExported(definition) && !isGiven.has(definition) && !stays.has(definition);
			const who =
				found === 'nothing' || (found === 'tests' && !isTests)
					? found
					: isLess
						? 'its own file'
						: null;

			return who === null
				? []
				: [
						{
							tag: 'definition',
							module,
							definition,
							by: who,
							lines: linesOf(module, definition),
						},
					];
		});
	};

	const givenOn = (module: Module): Dead[] =>
		module.reexports
			.filter(each => each.from !== '' && each.exportedAs !== '*')
			.filter(each => !uses.isWanted(module, each.exportedAs))
			.map(each => ({tag: 'reexport', module, name: each.exportedAs, by: 'nothing', lines: 1}));

	const gone = (module: Module): By | null => {
		const found = whose(signsOf(module), alive, tested);
		return found === 'tests' && isTestFile(module.path) ? null : found;
	};

	const inPackage = ({kind, folder}: Manifest): Dead[] => {
		const own = project.modules.filter(
			module =>
				packageOf(project.packages, module.path) === folder &&
				!isTestFile(module.path) &&
				(kind === 'gleam' ? isGleamSource(project, module) : module.language === 'typescript'),
		);
		const signs = own.flatMap(signsOf);
		const found = own.length === 0 ? null : whose(signs, alive, tested);
		return found === null
			? []
			: [
					{
						tag: 'package',
						folder,
						by: found,
						lines: own.reduce((sum, module) => sum + countLines(module), 0),
					},
				];
	};

	const packages = manifests.flatMap(inPackage);
	const isInDeadPackage = (path: string): boolean => {
		const folder = packageOf(project.packages, path);
		return packages.some(each => each.tag === 'package' && each.folder === folder);
	};

	const others = project.modules
		.filter(module => module.definitions.length + module.reexports.length > 0)
		.filter(module => !isInDeadPackage(module.path))
		.flatMap((module): Dead[] => {
			const found = gone(module);
			return found === null
				? [...inModule(module), ...givenOn(module)]
				: [{tag: 'module', module, by: found, lines: countLines(module)}];
		});

	lap('looking at files');
	const {unneeded, unknown} = dependenciesIn(
		project,
		manifests.filter(each => !isInDeadPackage(each.path)),
		modules,
		used,
	);

	lap('looking at packages');

	return {
		dead: [...packages, ...others, ...unneeded.map((each): Dead => ({tag: 'dependency', ...each}))],
		stale: entries.stale,
		unknown,
	};
};

export type Asked = {
	readonly root: string;
	readonly folder: string;
	/** Only what's in one of these, when there are any. */
	readonly paths: readonly string[];
	readonly json: boolean;
};

const pathOf = (dead: Dead): string => {
	switch (dead.tag) {
		case 'package':
			return dead.folder;
		case 'module':
		case 'definition':
		case 'reexport':
			return dead.module.path;
		case 'dependency':
			return dead.manifest;
	}
};

const WORDS: Readonly<Record<By, string>> = {
	'nothing': 'nothing uses it',
	'tests': 'only tests use it',
	'its own file': 'only its own file uses it',
};

const saying = (dead: Dead): string => {
	switch (dead.tag) {
		case 'package':
		case 'module':
			return `${WORDS[dead.by]} (${plural(dead.lines, 'line')})`;
		case 'reexport':
			return 'is given on from here, and nothing takes it';
		case 'definition':
			return dead.by === 'its own file'
				? `${WORDS[dead.by]}, so it needn't be ${dead.module.language === 'gleam' ? 'public' : 'exported'}`
				: `${WORDS[dead.by]} (${plural(dead.lines, 'line')})`;
		case 'dependency':
			return dead.by === 'tests'
				? `only tests use it, so it's a dev dependency`
				: 'nothing uses it';
	}
};

/** Where a file gives a name on. */
const givenAt = (module: Module, name: string): number => {
	const found = new RegExp(
		`\\bexport\\s+(type\\s+)?(\\{[^}]*?\\b${name}\\b|\\*\\s+as\\s+${name}\\b)`,
	).exec(module.text());
	return found ? found.index + found[0].length : 0;
};

const lineOf = (dead: Dead): number | null => {
	switch (dead.tag) {
		case 'definition':
			return lineAt(dead.module, dead.definition.start);
		case 'reexport':
			return lineAt(dead.module, givenAt(dead.module, dead.name));
		case 'package':
		case 'module':
		case 'dependency':
			return null;
	}
};

const nameOf = (dead: Dead): string => {
	switch (dead.tag) {
		case 'definition':
			return dead.definition.name;
		case 'reexport':
		case 'dependency':
			return dead.name;
		case 'package':
		case 'module':
			return '';
	}
};

const showOne = (dead: Dead, showPath: (path: string) => string): string => {
	const line = lineOf(dead);
	const name = nameOf(dead);
	const path = showPath(pathOf(dead));
	const where = path === '' ? '.' : path;

	return `${where}${line === null ? '' : `:${line}`}${name === '' ? '' : `  ${name}`}  ${saying(dead)}`;
};

const jsonOf = (dead: Dead) => ({
	kind: dead.tag,
	path: pathOf(dead),
	line: lineOf(dead),
	name: nameOf(dead) === '' ? null : nameOf(dead),
	usedBy: dead.by,
	lines: dead.tag === 'dependency' ? null : dead.lines,
});

const showStale = ({files, names}: Used): string =>
	`${CONFIG} says that something uses ${names.length === 0 ? files.join(', ') : `${names.join(', ')} in ${files.join(', ')}`}, which isn't there.`;

const summary = (dead: readonly Dead[], files: number): string => {
	const count = (by: By): number => dead.filter(each => each.by === by).length;
	const lines = dead.reduce(
		(sum, each) => sum + (each.tag !== 'dependency' && each.by !== 'its own file' ? each.lines : 0),
		0,
	);

	return dead.length === 0
		? `Everything is used. Read ${plural(files, 'file')}.`
		: [
				`Nothing uses ${count('nothing')}, only tests use ${count('tests')} and only its own file uses ${count('its own file')}. The first two are ${plural(lines, 'line')}. Read ${plural(files, 'file')}.`,
				`If something outside of the code uses one, say what in ${CONFIG}'s used.`,
			].join('\n');
};

export const dead = async ({root, folder, paths, json}: Asked): Promise<Done> => {
	const config = readConfig(root);

	if (config.tag === 'wrong') {
		return failed(config.why);
	}

	const project = await readProject(root, config.value);
	project.keep();
	const [bad] = project.unreadable;

	if (bad) {
		return failed(`Couldn't parse ${bad.path}: ${bad.why}`);
	}

	const {dead: all, stale, unknown} = findDead(project, config.value.used);
	const isIn = matcher(paths.map(path => pathFromRoot(root, folder, path)));
	const found = paths.length === 0 ? all : all.filter(each => isIn(pathOf(each)));
	const code = found.length + stale.length > 0 ? 1 : 0;

	if (json) {
		return {
			out: JSON.stringify({dead: found.map(jsonOf), stale, unknown}, null, '\t'),
			err: '',
			code,
		};
	}

	const showPath = pathFrom(root, folder);
	return {
		out: [
			...found.map(each => showOne(each, showPath)),
			...stale.map(showStale),
			...(unknown.length === 0
				? []
				: [
						`What these need isn't installed, so samey can't tell what's used of it: ${unknown.map(showPath).join(', ')}`,
					]),
			...(found.length + stale.length + unknown.length === 0 ? [] : ['']),
			summary(found, project.modules.length),
		].join('\n'),
		err: '',
		code,
	};
};

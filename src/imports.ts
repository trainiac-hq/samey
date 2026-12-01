import {isBuiltin} from 'node:module';
import {posix} from 'node:path';
import {folderOf} from './files.ts';
import {IS} from './forest.ts';
import {gleamModule} from './links.ts';
import type {Definition, Import, Module, Use} from './module.ts';
import type {Piece} from './pieces.ts';
import {installOf} from './projects.ts';
import type {Project} from './samey.ts';
import {isTestFile} from './tests.ts';

/** Whether a file can only be imported by some of the places it's written for. */
const isForOnePlatform = (path: string): boolean =>
	/\.(ios|android|native|web|windows|macos)\.[cm]?[jt]sx?$/.test(path);

/** Whether importing it would run tests. */
const runsTests = (path: string): boolean => /[._-](test|spec)\.[a-z]+$/.test(path);

/** Whether other code should import from a file. */
export const isShareable = (module: Module): boolean =>
	!isForOnePlatform(module.path) && !runsTests(module.path);

const withoutEnding = (path: string): string => path.replace(/\.[cm]?[jt]sx?$/, '');

const lastPart = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

type Written = {readonly specifier: string; readonly to: Module};

const known = new WeakMap<Project, Map<string, readonly Written[]>>();

/** How the files of a package write what they import by name rather than by path. */
const writtenIn = (project: Project, folder: string): readonly Written[] => {
	const folders = known.get(project) ?? new Map<string, readonly Written[]>();
	known.set(project, folders);
	const written =
		folders.get(folder) ??
		project.modules
			.filter(module => project.reach.packageOf(module) === folder)
			.flatMap(module =>
				[...module.imports, ...module.reexports].flatMap((each): Written[] => {
					const to = each.from.startsWith('.') ? null : project.links.resolve(module, each.from);
					return to ? [{specifier: each.from, to}] : [];
				}),
			);
	folders.set(folder, written);
	return written;
};

const mostCommon = (words: readonly string[]): string | null => {
	const counts = words.reduce(
		(sofar, word) => sofar.set(word, (sofar.get(word) ?? 0) + 1),
		new Map<string, number>(),
	);
	return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/** What `to` would be called, going by what something else in its folder is. */
const besides = (written: readonly Written[], to: Module): string | null =>
	mostCommon(
		written
			.filter(
				each =>
					folderOf(each.to.path) === folderOf(to.path) &&
					lastPart(withoutEnding(each.to.path)) === lastPart(withoutEnding(each.specifier)),
			)
			.map(each => {
				const ending = /\.[cm]?[jt]sx?$/.exec(each.specifier)?.[0] ?? '';
				const folder = each.specifier.slice(0, each.specifier.lastIndexOf('/') + 1);
				return `${folder}${lastPart(withoutEnding(to.path))}${ending}`;
			}),
	);

const isRelative = ({from}: Import): boolean => from.startsWith('.');

const hasEnding = ({from}: Import): boolean => /\.[cm]?[jt]sx?$/.test(from);

/** Whether a file would import another with its ending: if it does already, or those around it do. */
const keepsEnding = (project: Project, from: Module): boolean => {
	const own = from.imports.filter(isRelative);

	return own.length > 0
		? own.some(hasEnding)
		: project.modules.some(
				module =>
					project.reach.packageOf(module) === project.reach.packageOf(from) &&
					module.imports.some(each => isRelative(each) && hasEnding(each)),
			);
};

const relativeTo = (project: Project, from: Module, to: Module): string => {
	const path = posix.relative(folderOf(from.path), to.path);
	const bare = keepsEnding(project, from) ? path : withoutEnding(path).replace(/\/index$/, '');
	return bare.startsWith('.') ? bare : `./${bare}`;
};

/** What one TypeScript file would write to import another, or null when it can't. */
const specifierFor = (project: Project, from: Module, to: Module): string | null => {
	const ours = project.reach.packageOf(from);
	const written = writtenIn(project, ours);
	const usual = mostCommon(written.filter(each => each.to === to).map(each => each.specifier));

	if (usual !== null) {
		return usual;
	}

	return project.reach.packageOf(to) === ours
		? relativeTo(project, from, to)
		: besides(written, to);
};

/** Whether the code in one module could import from another. */
export const canImport = (project: Project, from: Module, to: Module): boolean => {
	if (from === to) {
		return true;
	}

	if (!isShareable(to) || (isTestFile(to.path) && !isTestFile(from.path))) {
		return false;
	}

	return from.language === 'gleam'
		? project.reach.reaches(project.reach.packageOf(from), project.reach.packageOf(to)) &&
				!project.links.wouldCircle(from, to)
		: specifierFor(project, from, to) !== null;
};

/** Whether some code uses a package that has to be installed. */
const usesInstalled = (project: Project, {module, stretches}: Piece): boolean => {
	const {marks, refs} = module.forest;
	const isInstalled = ({from}: Use): boolean =>
		from !== '' &&
		!from.startsWith('.') &&
		!isBuiltin(from) &&
		!from.startsWith('bun:') &&
		project.links.resolve(module, from) === null;

	return stretches.some(({from, to}) =>
		marks.subarray(from, to).some((mark, index) => {
			const name = mark === IS.outer ? module.names[refs[from + index] ?? 0] : undefined;
			return mark === IS.jsx || (name !== undefined && isInstalled(name));
		}),
	);
};

/**
 * Whether some code uses packages that another module has its own of. What
 * got it from there would have both, and two Reacts in one app don't work.
 */
export const isApartFrom = (project: Project, piece: Piece, module: Module): boolean =>
	module.language === 'typescript' &&
	installOf(project.packages, piece.module.path) !== installOf(project.packages, module.path) &&
	usesInstalled(project, piece);

/** Whether some copies use packages that each has its own of. */
export const isApart = (project: Project, pieces: readonly Piece[]): boolean =>
	pieces.some(piece => pieces.some(({module}) => isApartFrom(project, piece, module)));

/**
 * What it takes for some copies to be one: nothing much, a package that they
 * could all import from already, or a new one.
 */
export type Sharing = 'import' | 'package' | 'new package';

export const sharingOf = (project: Project, pieces: readonly Piece[]): Sharing => {
	const modules = pieces.map(({module}) => module);
	const packages = [...new Set(modules.map(project.reach.packageOf))];

	if (isApart(project, pieces)) {
		return 'new package';
	}

	return packages.length === 1 ||
		modules.some(to => modules.every(from => canImport(project, from, to)))
		? 'import'
		: project.reach.shared(packages).length > 0
			? 'package'
			: 'new package';
};

/** The most of some copies that could be one of them. */
export const togetherIn = (project: Project, pieces: readonly Piece[]): readonly Piece[] =>
	pieces
		.map(to =>
			pieces.filter(
				from =>
					project.reach.packageOf(from.module) === project.reach.packageOf(to.module) ||
					(canImport(project, from.module, to.module) && !isApart(project, [from, to])),
			),
		)
		.reduce<readonly Piece[]>((most, some) => (some.length > most.length ? some : most), []);

const isScript = ({path}: Module): boolean => /\.(cjs|jsx?)$/.test(path);

/** Whether a file requires the first thing it gets, or null when it gets nothing. */
const requiresFirst = (module: Module): boolean | null => {
	const [first] = module.imports;
	return first
		? [`require('${first.from}')`, `require("${first.from}")`].some(text =>
				module.text().includes(text),
			)
		: null;
};

/** Whether a file gets what it needs with `require`, or would, going by what's around it. */
const requires = (project: Project, module: Module): boolean => {
	if (!isScript(module) || module.path.endsWith('.cjs')) {
		return isScript(module);
	}

	const own = requiresFirst(module) ?? (/^(module\.)?exports\b/m.test(module.text()) || null);

	if (own !== null) {
		return own;
	}

	const around = project.modules.filter(
		other => isScript(other) && project.reach.packageOf(other) === project.reach.packageOf(module),
	);
	const requiring = around.filter(other => requiresFirst(other) === true);
	const importing = around.filter(other => requiresFirst(other) === false);
	return requiring.length > importing.length;
};

/** The import that brings a definition into another module. */
export const importOf = (
	project: Project,
	from: Module,
	to: Module,
	definition: Definition,
): string | null => {
	if (from === to) {
		return null;
	}

	if (to.language === 'gleam') {
		const name = gleamModule(to.path, project.packages.gleam)?.name;
		return name === undefined ? null : `import ${name}, then ${lastPart(name)}.${definition.name}`;
	}

	const specifier = specifierFor(project, from, to);

	if (specifier === null) {
		return null;
	}

	const isDefault = definition.exportedAs === 'default';
	const name = isDefault ? definition.name : `{${definition.exportedAs ?? definition.name}}`;
	return requires(project, from)
		? `const ${name} = require('${specifier}')`
		: `import ${name} from '${specifier}'`;
};

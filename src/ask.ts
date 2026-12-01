import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {readConfig} from './config.ts';
import {findAt, findLike, type Match} from './find.ts';
import {forestIn} from './forest.ts';
import {pack, type Language, type Module, type Packed} from './module.ts';
import {canImport, importOf, isApartFrom} from './imports.ts';
import {linesOf, nameOf} from './places.ts';
import {parse} from './read.ts';
import {languageOf} from './written.ts';
import {pathFrom, pathFromRoot} from './repository.ts';
import {failed, type Done} from './done.ts';
import {readProject, type Project} from './samey.ts';

export type Question = {
	readonly root: string;
	readonly folder: string;
	readonly what: readonly string[];
	/** The file some code on stdin would be in. */
	readonly as: string | undefined;
	readonly json: boolean;
	readonly readInput: () => Promise<string>;
};

const howAlike = (match: Match): string => {
	const {first, last} = linesOf(match.of);
	const lines = first === last ? `line ${first}` : `lines ${first} to ${last}`;

	if (match.tag === 'alike') {
		return `${Math.round(match.alike * 100)}% like ${lines}`;
	}

	switch (match.kind) {
		case 'exact':
			return `the same as ${lines}`;
		case 'renamed':
			return `the same as ${lines} but for the names of locals`;
		case 'nearly':
			return `the same as ${lines} but for a few names or literals`;
	}
};

/** What it takes to use a match in a module: an import, or why there isn't one. */
type Use = {readonly tag: 'import'; readonly text: string} | {readonly tag: 'private'} | null;

const useOf = (project: Project, from: Module, {piece}: Match): Use => {
	const {module, definition} = piece;

	if (!piece.whole || definition === null || module.path === from.path) {
		return null;
	}

	if (definition.exportedAs === null) {
		return {tag: 'private'};
	}

	const text =
		canImport(project, from, module) && !isApartFrom(project, piece, from)
			? importOf(project, from, module, definition)
			: null;
	return text === null ? null : {tag: 'import', text};
};

const showUse = (use: Use, {piece}: Match): string => {
	switch (use?.tag) {
		case 'import':
			return `; ${use.text}`;
		case 'private':
			return piece.module.language === 'gleam' ? "; it isn't pub" : "; it isn't exported";
		case undefined:
			return '';
	}
};

const jsonOfMatch = (match: Match, use: Use) => {
	const {path, first, last} = linesOf(match.piece);
	const of = linesOf(match.of);
	return {
		path,
		line: first,
		endLine: last,
		name: nameOf(match.piece),
		in: match.piece.definition?.name ?? null,
		exported: match.piece.whole ? (match.piece.definition?.exportedAs ?? null) : null,
		import: use?.tag === 'import' ? use.text : null,
		how: match.tag === 'same' ? match.kind : 'alike',
		alike: match.tag === 'same' ? 1 : match.alike,
		of: {line: of.first, endLine: of.last},
	};
};

/** Says what there is like some code that's in a module, or would be. */
const answer = (
	project: Project,
	from: Module,
	found: readonly Match[],
	{root, folder, json}: Question,
): Done => {
	const showPath = pathFrom(root, folder);
	const matches = found.map(match => ({match, use: useOf(project, from, match)}));

	const show = ({match, use}: (typeof matches)[number]): string => {
		const {path, first} = linesOf(match.piece);
		const {definition} = match.piece;
		const what = nameOf(match.piece) ?? (definition ? `in ${definition.name}` : '');
		return `${showPath(path)}:${first}  ${what}  (${howAlike(match)}${showUse(use, match)})`;
	};

	return {
		out: json
			? JSON.stringify(
					{matches: matches.map(({match, use}) => jsonOfMatch(match, use))},
					null,
					'\t',
				)
			: matches.length === 0
				? 'Nothing like it.'
				: matches.map(show).join('\n'),
		err: '',
		code: 0,
	};
};

const looksLikeGleam = (source: string): boolean =>
	/(^|\n)\s*(pub )?fn \w+\(|\|>|<-|(^|\n)\s*(pub )?(opaque )?type \w+(\(.*\))? \{/.test(source);

const moduleOf = (path: string, source: string, {outline, buffer}: Packed): Module => ({
	...outline,
	path,
	language: languageOf(path) ?? 'typescript',
	forest: forestIn(buffer, 0, outline.count, outline.big),
	text: () => source,
});

/** The imports that some Gleam leaves out, going by what the project imports by those names. */
const importsFor = (project: Project, source: string): string => {
	const given = new Set(
		[...source.matchAll(/\bimport\s+([\w/]+)(?:\.\{[^}]*\})?(?:\s+as\s+(\w+))?/g)].map(
			([, module = '', name = module.slice(module.lastIndexOf('/') + 1)]) => name,
		),
	);
	const wanted = new Set(
		[...source.matchAll(/(?<![\w.])([a-z][a-z0-9_]*)\.[a-zA-Z]/g)].map(([, name = '']) => name),
	);
	const counts = project.modules
		.filter(module => module.language === 'gleam')
		.flatMap(module => [...new Set(module.imports.map(each => each.from))])
		.reduce(
			(sofar, from) => sofar.set(from, (sofar.get(from) ?? 0) + 1),
			new Map<string, number>(),
		);

	return [...counts]
		.toSorted((a, b) => b[1] - a[1])
		.reduce<string[]>((imports, [from]) => {
			const name = from.slice(from.lastIndexOf('/') + 1);

			if (wanted.has(name) && !given.has(name)) {
				given.add(name);
				imports.push(`import ${from} `);
			}

			return imports;
		}, [])
		.join('');
};

/** Parses some code by itself, as a file or as what's inside a function. */
const parseLoose = (project: Project, path: string, source: string): Module | string => {
	const isGleam = languageOf(path) === 'gleam';
	// These go on the first line, so that the lines stay as they were given.
	const imports = isGleam ? importsFor(project, source) : '';
	const text = imports + source;
	const whole = parse(path, text);

	if (whole.tag === 'read') {
		return moduleOf(path, text, pack(whole.read));
	}

	const wrapped = isGleam
		? `${imports}fn asked() { ${source}\n}`
		: `const asked = () => { ${source}\n}`;
	const inside = parse(path, wrapped);
	return inside.tag === 'read' ? moduleOf(path, wrapped, pack(inside.read)) : whole.why;
};

const ENDINGS: Readonly<Record<Language, string>> = {gleam: 'asked.gleam', typescript: 'asked.tsx'};

const askAbout = async (question: Question, project: Project): Promise<Done> => {
	const source = await question.readInput();
	const path =
		question.as === undefined
			? ENDINGS[looksLikeGleam(source) ? 'gleam' : 'typescript']
			: pathFromRoot(question.root, question.folder, question.as);
	const module = parseLoose(project, path, source);

	return typeof module === 'string'
		? failed(`Couldn't parse it: ${module}`)
		: answer(
				project,
				project.modules.find(each => each.path === path) ?? module,
				findLike(project, module),
				question,
			);
};

const askAt = (question: Question, project: Project, place: string): Done => {
	const [, file = place, line] = /^(.*?):(\d+)(?::\d+)?$/.exec(place) ?? [];

	if (line === undefined) {
		return failed(`Say which line: samey find ${file}:12`);
	}

	if (!existsSync(join(question.folder, file))) {
		return failed(`There is no ${file}`);
	}

	const path = pathFromRoot(question.root, question.folder, file);
	const module = project.modules.find(each => each.path === path);

	return module
		? answer(project, module, findAt(project, module, Number(line)), question)
		: failed(`samey doesn't read ${path}`);
};

/** Says whether there's something like some code already. */
export const find = async (question: Question): Promise<Done> => {
	const [place] = question.what;

	if (place === undefined) {
		return failed('Say what to look for: samey find <file>:<line>, or samey find - and some code');
	}

	const config = readConfig(question.root);

	if (config.tag === 'wrong') {
		return failed(config.why);
	}

	const project = await readProject(question.root, config.value);
	project.keep();
	return place === '-' ? askAbout(question, project) : askAt(question, project, place);
};

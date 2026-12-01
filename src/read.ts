import {parseGleam} from './languages/gleam/lower.ts';
import {parseTypeScript} from './languages/typescript.ts';
import {pack, type Packed, type Parsed} from './module.ts';
import {languageOf} from './written.ts';

const GENERATED_WORDS =
	/@generated\b|\bdo not (edit|modify)\b|\bauto(matically)?[- ]?generated\b|^\W*(this (file|code) (is|was|has been) |code )?generated (by|with|using|from)\b/i;

/** Where a file says it was made by a program, it's in its first comment. */
const HEAD = 600;

const isGenerated = (source: string): boolean => {
	const head = source.slice(0, HEAD);
	return (
		/generated|do not/i.test(head) &&
		head.split('\n').some(line => /^\s*(\/\/|\/\*|\*)/.test(line) && GENERATED_WORDS.test(line))
	);
};

/** Whether it's in Flow, which is another language that looks like JavaScript. */
const isFlow = (path: string, source: string): boolean =>
	/\.jsx?$/.test(path) && /^\s*(\*|\/\*\*?|\/\/).*@flow\b/m.test(source.slice(0, HEAD));

/** Nobody writes lines this long, going by all of them. */
const LONG_LINES = 300;

/** Whether it's been squeezed, or is data that's there to be read by programs. */
const isSqueezed = (path: string, source: string): boolean =>
	languageOf(path) === 'typescript' &&
	source.length > 5000 &&
	source.length / source.split('\n').length > LONG_LINES;

export const parse = (path: string, source: string): Parsed => {
	switch (languageOf(path)) {
		case 'gleam':
			return parseGleam(source);
		case 'typescript':
			return parseTypeScript(path, source);
		case null:
			return {tag: 'unreadable', why: 'it is neither TypeScript nor Gleam'};
	}
};

/** What there is to know of a file. */
type Contents =
	| {readonly tag: 'module'; readonly packed: Packed}
	| {readonly tag: 'generated'}
	| {readonly tag: 'unreadable'; readonly why: string};

export const contentsOf = (path: string, source: string): Contents => {
	if (isGenerated(source) || isSqueezed(path, source) || isFlow(path, source)) {
		return {tag: 'generated'};
	}

	const parsed = parse(path, source);
	return parsed.tag === 'read' ? {tag: 'module', packed: pack(parsed.read)} : parsed;
};

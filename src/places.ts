import {nameAt} from './cost.ts';
import type {Copy} from './findings.ts';
import {IS} from './forest.ts';
import {lineStartsOf} from './lines.ts';
import type {Module} from './module.ts';
import type {Piece} from './pieces.ts';

/** A copy, as it's shown: which lines of which file. */
type Lines = {readonly path: string; readonly first: number; readonly last: number};

const starts = new WeakMap<Module, readonly number[]>();

export const lineAt = (module: Module, offset: number): number => {
	const lines = starts.get(module) ?? lineStartsOf(module.text());
	starts.set(module, lines);
	return lines.findLastIndex(start => start <= offset) + 1;
};

/** The lines a piece is on, without the space around it. */
export const linesOf = ({module, start, end}: Piece): Lines => {
	const text = module.text().slice(start, end);
	const before = text.length - text.trimStart().length;
	const after = text.length - text.trimEnd().length;

	return {
		path: module.path,
		first: lineAt(module, start + before),
		last: lineAt(module, Math.max(start + before, end - after - 1)),
	};
};

/** What a piece is called, when it's a whole thing with a name. */
export const nameOf = ({module, whole, definition, namer}: Piece): string | null => {
	if (whole) {
		return definition?.name ?? null;
	}

	if (namer === null) {
		return null;
	}

	const {forest} = module;
	const node = forest.marks[namer] === IS.let ? namer + 1 : namer;
	const text = module.text().slice(forest.starts[node] ?? 0, (forest.starts[node] ?? 0) + 100);
	const name = nameAt(text.replace(/^(async|static|get|set|['"])\s*/, ''), 0);
	return name === '' ? null : name;
};

/** Where a copy is, in a way that stays the same when the lines around it change. */
export const labelOf = ({piece}: Copy): string =>
	piece.definition === null ? piece.module.path : `${piece.module.path}#${piece.definition.name}`;

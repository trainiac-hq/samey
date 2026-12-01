import {hashOf, mix} from './hash.ts';

// A syntax tree with the language taken out of it. Each front end in
// `languages/` makes these, and nothing after that knows which language it's
// looking at.

export type Span = {readonly start: number; readonly end: number};

/**
 * What a branch is, as far as finding copies goes. A run of what's in a
 * `block` or a `sequence` can be a copy. A `part` never is on its own.
 */
export type Sort =
	'function' | 'class' | 'block' | 'sequence' | 'statement' | 'expression' | 'type' | 'part';

type LiteralKind = 'string' | 'number' | 'boolean' | 'regex';

type Measured = Span & {
	/** What's always compared, hashed: a branch's kind and text, a name, or a literal. */
	readonly own: number;
	/** How many nodes there are, this one included. A long string counts as several. */
	readonly weight: number;
	/** The same for two trees that are alike but for what their locals and what's ours are called. */
	readonly exact: number;
	/** The same for two trees that are alike but for their names and their literals. */
	readonly loose: number;
};

export type Branch = Measured & {
	readonly role: 'branch';
	readonly sort: Sort;
	readonly kind: string;
	/** An operator, a member's name, a label, a flag: whatever is always compared. */
	readonly text: string;
	readonly children: readonly Tree[];
};

/** A name bound inside a function. Two are the same one when their `binding` is. */
type Local = Measured & {
	readonly role: 'local';
	readonly name: string;
	readonly binding: number;
};

/** A name from the module or from outside it. `from` is the module it's imported from. */
type Outer = Measured & {
	readonly role: 'outer';
	readonly name: string;
	readonly from: string;
};

type Literal = Measured & {
	readonly role: 'literal';
	readonly kind: LiteralKind;
	readonly value: string;
};

export type Tree = Branch | Local | Outer | Literal;

const LOCAL = hashOf('a local');
const OUTER = hashOf('an outer name');

/** A string this long counts as one more node. */
const CHARACTERS_A_NODE = 24;

/** What a branch's own hash is, for something with so much under it. */
export const ownOf = (kind: string, text: string, children: number): number =>
	mix(mix(hashOf(kind), hashOf(text)), children);

export const branch = (
	sort: Sort,
	kind: string,
	text: string,
	children: readonly Tree[],
	span: Span,
): Branch => {
	const own = ownOf(kind, text, children.length);

	return {
		role: 'branch',
		sort,
		kind,
		text,
		own,
		children,
		start: span.start,
		end: span.end,
		weight: children.reduce((weight, child) => weight + child.weight, 1),
		exact: children.reduce((hash, child) => mix(hash, child.exact), own),
		loose: children.reduce((hash, child) => mix(hash, child.loose), own),
	};
};

export const expression = (
	kind: string,
	text: string,
	children: readonly Tree[],
	span: Span,
): Branch => branch('expression', kind, text, children, span);

export const local = (name: string, binding: number, span: Span): Local => ({
	role: 'local',
	own: hashOf(name),
	name,
	binding,
	start: span.start,
	end: span.end,
	weight: 1,
	exact: LOCAL,
	loose: LOCAL,
});

export const outer = (name: string, from: string, span: Span): Outer =>
	outerAs(name, name, from, span);

/**
 * A name that may be for something in the project, which can have others. What
 * it stands for only becomes clear once everything is read.
 */
export const ours = (name: string, from: string, span: Span): Outer =>
	outerAs('ours', name, from, span);

/** A definition's name inside itself, which is the same whatever it's called. */
export const itself = (name: string, span: Span): Outer => outerAs('itself', name, '', span);

const outerAs = (hashed: string, name: string, from: string, span: Span): Outer => ({
	role: 'outer',
	own: hashOf(name),
	name,
	from,
	start: span.start,
	end: span.end,
	weight: 1,
	exact: mix(OUTER, hashOf(hashed)),
	loose: OUTER,
});

export const literal = (kind: LiteralKind, value: string, span: Span): Literal => {
	const loose = hashOf(kind);
	const exact = mix(loose, hashOf(value));

	return {
		role: 'literal',
		own: exact,
		kind,
		value,
		start: span.start,
		end: span.end,
		weight: 1 + (kind === 'string' ? Math.floor(value.length / CHARACTERS_A_NODE) : 0),
		exact,
		loose,
	};
};

/** A keyword or a name that is always compared, with nothing under it. */
export const word = (text: string, span: Span): Branch => branch('part', 'word', text, [], span);

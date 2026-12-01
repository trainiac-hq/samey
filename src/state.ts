import {IS, type Forest} from './forest.ts';
import type {Definition, Module} from './module.ts';
import {ownOf} from './tree.ts';

// Something at the top of a TypeScript module that changes is a different
// thing from what's in another, however alike the code that makes it is.

const CHANGERS = [
	'add',
	'append',
	'clear',
	'copyWithin',
	'delete',
	'fill',
	'pop',
	'push',
	'reverse',
	'set',
	'shift',
	'sort',
	'splice',
	'unshift',
];

/** How members with these names are kept. */
const CHANGING = new Set(
	CHANGERS.flatMap(name => [ownOf('member', `.${name}`, 1), ownOf('member', `?.${name}`, 1)]),
);
const DELETING = ownOf('unary', 'delete', 1);

/** What can be made of these doesn't change by itself. */
const VALUES = /^(Date|Error|Intl|Map|RegExp|Set|TextDecoder|TextEncoder|URL|URLPattern)$/;

/** What `a.b[c].d` starts from. */
const startOf = (forest: Forest, node: number): number =>
	forest.marks[node] === IS.member || forest.marks[node] === IS.index
		? startOf(forest, node + 1)
		: node;

const changedIn = new WeakMap<Module, ReadonlySet<string>>();

/** What a module defines and then changes. */
const findChanged = ({names, forest}: Module): ReadonlySet<string> => {
	const {marks, own, refs} = forest;
	const changed = new Set<string>();

	const note = (node: number): void => {
		const use = marks[node] === IS.outer ? names[refs[node] ?? 0] : undefined;

		if (use?.from === '') {
			changed.add(use.name);
		}
	};

	marks.forEach((mark, node) => {
		if (mark === IS.assign || own[node] === DELETING) {
			note(startOf(forest, node + 1));
		} else if (
			mark === IS.call &&
			marks[node + 1] === IS.member &&
			CHANGING.has(own[node + 1] ?? 0)
		) {
			note(startOf(forest, node + 2));
		}
	});

	return changed;
};

/** Whether something is made that could change by itself, like a store or a connection. */
const isMade = ({names, forest}: Module, {node}: Definition): boolean => {
	const {marks, next, refs} = forest;

	if (marks[node] !== IS.new) {
		return false;
	}

	const of = startOf(forest, node + 1);
	const use = marks[of] === IS.outer ? names[refs[of] ?? 0] : undefined;
	const isEmpty = next[node + 1] === next[node];
	return isEmpty || use?.from !== '' || !VALUES.test(use.name);
};

/** Whether a definition holds something that changes. */
export const isState = (module: Module, definition: Definition): boolean => {
	if (module.language === 'gleam') {
		return false;
	}

	if (definition.role !== 'constant') {
		return definition.role === 'variable';
	}

	const changed = changedIn.get(module) ?? findChanged(module);
	changedIn.set(module, changed);
	return changed.has(definition.name) || isMade(module, definition);
};

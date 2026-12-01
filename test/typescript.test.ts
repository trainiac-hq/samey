import {describe, expect, test} from 'bun:test';
import {compare} from './support.ts';

const are = (one: string, other: string) => compare('typescript', one, other);

describe('the same', () => {
	[
		[
			'comments and formatting',
			'const f = (a: number) => { /* adds */ return a + 1; };',
			'const f = (a: number) => {\n\treturn (\n\t\ta + 1 // one more\n\t);\n};',
		],
		['quotes', `const f = () => "it's";`, `const f = () => 'it\\'s';`],
		['a template with nothing in it', 'const f = () => `hello`;', "const f = () => 'hello';"],
		[
			'braces',
			'const f = (a) => { if (a) return 1; return 2; };',
			'const f = (a) => { if (a) { return 1; } return 2; };',
		],
		[
			'braces around else',
			'const f = (a, b) => { if (a) g(); else if (b) h(); };',
			'const f = (a, b) => { if (a) { g(); } else { if (b) { h(); } } };',
		],
		[
			'a body that is only what it returns',
			'const f = (a) => a + 1;',
			'const f = (a) => { return a + 1; };',
		],
		[
			'a function and an arrow',
			'function f(a: number) { return a + 1; }',
			'const f = (a: number) => a + 1;',
		],
		['a function expression', 'const f = function (a) { return a + 1; };', 'const f = a => a + 1;'],
		[
			'a generator is still itself',
			'function* f(a) { yield a; }',
			'const f = function* (a) { yield a; };',
		],
		['parentheses', 'const f = (a, b) => (a + b) * 2;', 'const f = (a, b) => ((a) + (b)) * (2);'],
		[
			'const and let',
			'const f = () => { const a = g(); return a; };',
			'const f = () => { let a = g(); return a; };',
		],
		[
			'two in one const',
			'const f = () => { const a = g(), b = h(); return a + b; };',
			'const f = () => { const a = g(); const b = h(); return a + b; };',
		],
		['short properties', 'const f = (a) => ({a, b: 1});', 'const f = (a) => ({a: a, "b": 1});'],
		[
			'a method in an object',
			'const f = () => ({go(a) { return a; }});',
			'const f = () => ({go: a => a});',
		],
		['members by name', "const f = (a) => a['b'].c;", 'const f = (a) => a.b.c;'],
		['numbers', 'const f = () => 1_000 + 0x10;', 'const f = () => 1000 + 16;'],
		[
			'array types',
			'const f = (a: Array<string>, b: ReadonlyArray<number>) => a;',
			'const f = (a: string[], b: readonly number[]) => a;',
		],
		[
			'an interface and a type',
			'interface A { a: number; b?: string }',
			'type A = { b?: string; a: number };',
		],
		[
			'the order of a union',
			"type A = 'one' | 'two' | 'three';",
			"type A = 'three' | 'one' | 'two';",
		],
		['empty elements', 'const f = () => <A b></A>;', 'const f = () => <A b={true} />;'],
		[
			'text in elements',
			'const f = () => <A>\n\thello\n</A>;',
			"const f = () => <A>{'hello'}</A>;",
		],
		[
			'what it imports, by any name',
			"import {go} from './go';\nconst f = () => go(1);",
			"import {go as start} from './go';\nconst f = () => start(1);",
		],
		[
			'a whole module',
			"import {go} from './go';\nconst f = () => go(1);",
			"import * as away from './go';\nconst f = () => away.go(1);",
		],
		[
			'calling itself',
			'const f = (a) => a === 0 ? 1 : f(a - 1);',
			'const g = (a) => a === 0 ? 1 : g(a - 1);',
		],
		[
			'what it says it returns',
			'function f(a: A) { return g(a); }',
			'function f(a: A): Promise<B> { return g(a); }',
		],
		[
			'a type that names itself',
			'type A = {a: A | null; b: string};',
			'type B = {a: B | null; b: string};',
		],
		['empty statements', 'const f = () => { g();; };', 'const f = () => { g(); };'],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(are(one, other)).toBe('exact')),
	);
});

describe('the same once locals are renamed', () => {
	[
		['parameters', 'const f = (a, b) => a + b;', 'const f = (x, y) => x + y;'],
		[
			'what is declared',
			'const f = () => { const a = g(); return a; };',
			'const f = () => { const b = g(); return b; };',
		],
		['patterns', 'const f = ({a: x, b: [y]}) => x + y;', 'const f = ({a: p, b: [q]}) => p + q;'],
		[
			'loops',
			'const f = (xs) => { for (const x of xs) g(x); };',
			'const f = (ys) => { for (const y of ys) g(y); };',
		],
		[
			'what is caught',
			'const f = () => { try { g(); } catch (error) { h(error); } };',
			'const f = () => { try { g(); } catch (cause) { h(cause); } };',
		],
		[
			'functions inside',
			'const f = () => { function go(a) { return a; } return go(1); };',
			'const f = () => { function run(b) { return b; } return run(1); };',
		],
		['type parameters', 'const f = <T,>(a: T): T[] => [a];', 'const f = <U,>(a: U): U[] => [a];'],
		[
			'types inside',
			'const f = (a) => { type A = {a: number}; return a as A; };',
			'const f = (a) => { type B = {a: number}; return a as B; };',
		],
		[
			'var',
			'function f() { if (g()) { var a = 1; } return a; }',
			'function f() { if (g()) { var b = 1; } return b; }',
		],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(are(one, other)).toBe('renamed')),
	);
});

describe('not the same', () => {
	[
		[
			'names that are not renamed consistently',
			'const f = (a, b) => a + b + a;',
			'const f = (a, b) => a + b + b;',
		],
		['an operator', 'const f = (a, b) => a + b;', 'const f = (a, b) => a - b;'],
		['a member', 'const f = (a) => a.first;', 'const f = (a) => a.last;'],
		['a key', 'const f = (a) => ({first: a});', 'const f = (a) => ({last: a});'],
		['an optional chain', 'const f = (a) => a?.b;', 'const f = (a) => a.b;'],
		['async', 'const f = async (a) => g(a);', 'const f = (a) => g(a);'],
		['its own this', 'const f = function () { return this.a; };', 'const f = () => this.a;'],
		[
			'its own arguments',
			'const f = function () { return arguments.length; };',
			'const f = () => arguments.length;',
		],
		[
			'the order of statements',
			'const f = () => { g(); h(1); };',
			'const f = () => { h(1); g(); };',
		],
		['the order of properties', 'const f = (a, b) => ({a, b});', 'const f = (a, b) => ({b, a});'],
		['a hole in an array', 'const f = (a) => [, a];', 'const f = (a) => [a];'],
		[
			'which part of a loop',
			'const f = (a) => { for (; a; ) g(); };',
			'const f = (a) => { for (a; ; ) g(); };',
		],
		['an element', 'const f = () => <A />;', 'const f = () => <B />;'],
		['an attribute', 'const f = () => <A b={1} />;', 'const f = () => <A c={1} />;'],
		['a fragment', 'const f = () => <><A /></>;', 'const f = () => <div><A /></div>;'],
		['a type', 'const f = (a: string) => a;', 'const f = (a: number) => a;'],
		['a literal type', "type A = {kind: 'one'};", "type A = {kind: 'two'};"],
		['something optional', 'type A = {a?: number};', 'type A = {a: number};'],
		['a local and a name from outside', 'const f = (a) => g(a);', 'const f = (a, g) => g(a);'],
		[
			'a getter',
			'const f = () => ({get a() { return 1; }});',
			'const f = () => ({a() { return 1; }});',
		],
		[
			'a label',
			'const f = () => { a: for (;;) break a; };',
			'const f = () => { b: for (;;) break b; };',
		],
		['a spread', 'const f = (a) => g(...a);', 'const f = (a) => g(a);'],
		['a default', 'const f = (a = 1) => a;', 'const f = (a) => a;'],
		['using', 'const f = () => { using a = g(); };', 'const f = () => { const a = g(); };'],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(are(one, other)).toBe('different')),
	);
});

describe('the same but for what is in the slots', () => {
	[
		['a number', 'const f = () => 1;', 'const f = () => 2;'],
		['a string', "const f = () => 'a';", "const f = () => 'b';"],
		['a name from outside', 'const f = () => g(1);', 'const f = () => h(1);'],
		['text', 'const f = () => <A>one</A>;', 'const f = () => <A>two</A>;'],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(are(one, other)).toBe('nearly')),
	);
});

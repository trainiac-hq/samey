import {describe, expect, test} from 'bun:test';
import {compare} from './support.ts';

const are = (one: string, other: string) => compare('gleam', one, other);

describe('the same', () => {
	[
		['comments and formatting', 'fn f(a) {\n  // adds\n  a + 1\n}', 'fn f(a) { a+1 }'],
		['a pipeline and calls', 'fn f(a) { a |> g(1) |> h }', 'fn f(a) { h(g(a, 1)) }'],
		['a pipeline into a hole', 'fn f(a) { a |> g(1, _) }', 'fn f(a) { g(1, a) }'],
		['a pipeline into a label', 'fn f(a) { a |> g(1, of: _) }', 'fn f(a) { g(1, of: a) }'],
		[
			'a pipeline into a module',
			'import a/b\nfn f(a) { a |> b.g }',
			'import a/b\nfn f(a) { b.g(a) }',
		],
		['use', 'fn f(a) { use b <- g(a) h(b) }', 'fn f(a) { g(a, fn(b) { h(b) }) }'],
		['use with nothing to call with', 'fn f(a) { use <- a h() }', 'fn f(a) { a(fn() { h() }) }'],
		[
			'use twice',
			'fn f(a) { use b <- g(a) use c <- g(b) c }',
			'fn f(a) { g(a, fn(b) { g(b, fn(c) { c }) }) }',
		],
		['short labels', 'fn f(a) { G(a:, b: 1) }', 'fn f(a) { G(a: a, b: 1) }'],
		['the order of labels', 'fn f(a, b) { G(a:, b:) }', 'fn f(a, b) { G(b:, a:) }'],
		['blocks round one thing', 'fn f(a) { { a + 1 } * 2 }', 'fn f(a) { { { a + 1 } } * 2 }'],
		['numbers', 'fn f() { 1_000_000 }', 'fn f() { 1000000 }'],
		[
			'what it says it returns',
			'fn f(a: Int) { g(a) }',
			'fn f(a: Int) -> Result(Int, Nil) { g(a) }',
		],
		[
			'imports that are not qualified',
			'import a/b.{Some}\nfn f(a) { Some(a) }',
			'import a/b\nfn f(a) { b.Some(a) }',
		],
		[
			'imports by another name',
			'import a/b as c\nfn f(a) { c.g(a) }',
			'import a/b\nfn f(a) { b.g(a) }',
		],
		[
			'a type that is not qualified',
			'import a/b.{type T}\nfn f(a: T) { a }',
			'import a/b\nfn f(a: b.T) { a }',
		],
		['labels on parameters', 'fn f(a a, b b) { a + b }', 'fn f(a, b) { a + b }'],
		['what it does with what it ignores', 'fn f(_a) { 1 }', 'fn f(_) { 1 }'],
		['calling itself', 'fn f(a) { f(a - 1) }', 'fn g(a) { g(a - 1) }'],
		['being public', 'pub fn f(a) { a }', 'fn f(a) { a }'],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(are(one, other)).toBe('exact')),
	);
});

describe('the same once locals are renamed', () => {
	[
		['parameters', 'fn f(a, b) { a + b }', 'fn f(x, y) { x + y }'],
		['what is declared', 'fn f() { let a = g() a }', 'fn f() { let b = g() b }'],
		[
			'declared again',
			'fn f(a) { let a = g(a) let a = h(a) a }',
			'fn f(a) { let b = g(a) let c = h(b) c }',
		],
		[
			'patterns',
			'fn f(a) { case a { Ok(b) -> b Error(c) -> c } }',
			'fn f(x) { case x { Ok(y) -> y Error(z) -> z } }',
		],
		[
			'alternatives',
			'fn f(a) { case a { Ok(b) | Error(b) -> b } }',
			'fn f(x) { case x { Ok(y) | Error(y) -> y } }',
		],
		['functions', 'fn f(xs) { g(xs, fn(x) { x }) }', 'fn f(ys) { g(ys, fn(y) { y }) }'],
		['use', 'fn f(a) { use b <- g(a) b }', 'fn f(x) { use y <- g(x) y }'],
		['type variables', 'fn f(a: List(a)) -> a { g(a) }', 'fn f(a: List(b)) -> b { g(a) }'],
		[
			'what a string starts with',
			'fn f(a) { case a { "x" <> rest -> rest _ -> a } }',
			'fn f(b) { case b { "x" <> more -> more _ -> b } }',
		],
		['a capture', 'fn f() { g(1, _) }', 'fn f() { fn(x) { g(1, x) } }'],
		[
			'as',
			'fn f(a) { case a { Ok(_) as b -> b c -> c } }',
			'fn f(x) { case x { Ok(_) as y -> y z -> z } }',
		],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(['renamed', 'exact']).toContain(are(one, other))),
	);
});

describe('not the same', () => {
	[
		[
			'names that are not renamed consistently',
			'fn f(a, b) { a + b + a }',
			'fn f(a, b) { a + b + b }',
		],
		['an operator', 'fn f(a, b) { a + b }', 'fn f(a, b) { a - b }'],
		['a float operator', 'fn f(a, b) { a + b }', 'fn f(a, b) { a +. b }'],
		['a field', 'fn f(a) { a.first }', 'fn f(a) { a.last }'],
		['a label', 'fn f(a) { g(from: a) }', 'fn f(a) { g(to: a) }'],
		[
			'a constructor in a pattern',
			'fn f(a) { case a { Ok(b) -> b _ -> a } }',
			'fn f(a) { case a { Error(b) -> b _ -> a } }',
		],
		[
			'a literal in a pattern',
			'fn f(a) { case a { 1 -> a _ -> a } }',
			'fn f(a) { case a { 2 -> a _ -> a } }',
		],
		[
			'what a pattern starts with',
			'fn f(a) { case a { "x" <> b -> b _ -> a } }',
			'fn f(a) { case a { "y" <> b -> b _ -> a } }',
		],
		[
			'a spread in a pattern',
			'fn f(a) { case a { G(b, ..) -> b } }',
			'fn f(a) { case a { G(b) -> b } }',
		],
		['let assert', 'fn f(a) { let assert Ok(b) = a b }', 'fn f(a) { let Ok(b) = a b }'],
		[
			'a guard',
			'fn f(a) { case a { b if b -> b _ -> a } }',
			'fn f(a) { case a { b -> b _ -> a } }',
		],
		['the order of arguments', 'fn f(a, b) { g(a, h(b)) }', 'fn f(a, b) { g(h(b), a) }'],
		['a tuple index', 'fn f(a) { a.0 }', 'fn f(a) { a.1 }'],
		['which function is called', 'fn f(a, g) { g(a) }', 'fn f(a) { g(a) }'],
		[
			'the order of labels when it matters',
			'fn f() { G(a: g(), b: h(1)) }',
			'fn f() { G(b: h(1), a: g()) }',
		],
		[
			'a function it takes from outside',
			'@external(erlang, "a", "b")\nfn f(a: Int) -> Int',
			'@external(erlang, "a", "c")\nfn f(a: Int) -> Int',
		],
		['bits', 'fn f(a) { <<a:8>> }', 'fn f(a) { <<a:16>> }'],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(are(one, other)).toBe('different')),
	);
});

describe('the same but for what is in the slots', () => {
	[
		[
			'what it returns, when that is elsewhere',
			'@external(erlang, "a", "b")\nfn f(a: Int) -> Int',
			'@external(erlang, "a", "b")\nfn f(a: Int) -> Float',
		],
		['a number', 'fn f() { 1 }', 'fn f() { 2 }'],
		['a string', 'fn f() { "a" }', 'fn f() { "b" }'],
		['a name from outside', 'fn f() { g(1) }', 'fn f() { h(1) }'],
		['a constructor', 'fn f(a) { Ok(a) }', 'fn f(a) { Error(a) }'],
		['a module', 'import a\nfn f() { a.g(1) }', 'import b\nfn f() { b.h(1) }'],
	].forEach(([what = '', one = '', other = '']) =>
		test(what, () => expect(are(one, other)).toBe('nearly')),
	);
});

test('a pipeline into a hole after something that does something stays as it is', () => {
	// `b()` happens before `a()` in one and after it in the other.
	expect(are('fn f() { a() |> g(b(), _) }', 'fn f() { g(b(), a()) }')).toBe('different');
});

test('variables with the name of a module', () => {
	const call = 'import gleam/list\nfn f(list) { list.map(list, g) }';
	expect(are(call, 'import gleam/list\nfn f(xs) { list.map(xs, g) }')).toBe('renamed');
});

describe('types', () => {
	test('are the same with the same constructors', () => {
		expect(are('type A { B(c: Int) D }', 'pub type E { B(c: Int) D }')).toBe('exact');
	});

	test('are not with others', () => {
		expect(are('type A { B(c: Int) D }', 'type A { B(c: Int) E }')).toBe('different');
		expect(are('type A { B(c: Int) D }', 'type A { B(c: String) D }')).toBe('nearly');
		expect(are('pub opaque type A { B }', 'type A { B }')).toBe('different');
	});
});

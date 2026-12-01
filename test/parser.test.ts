import {describe, expect, test} from 'bun:test';
import {parseModule} from '../src/languages/gleam/parse.ts';
import {compareParsers} from './glance/convert.ts';

/** Some of everything there is in Gleam. */
const EVERYTHING = `//// A module.

import gleam/list
import gleam/option.{type Option, None, Some as Just, map as change}
import one/two/three as four
import five as _six

/// A type.
pub type Shape {
  Circle(radius: Float)
  @deprecated("Use Circle")
  Square(Float)
  Nothing
  Empty()
}

pub opaque type Box(a, b) {
  Box(inner: a, other: fn(a, b) -> #(a, b))
}

type Away

pub type Alias(a) =
  Result(List(a), four.Error(_, Nil))

pub const answer: Int = 42

const words = ["a", "b", ..others]

const bytes = <<1, 2:size(8), "x":utf8, 3:16-unit(2)-little>>

@external(erlang, "a", "b")
@external(javascript, "./a.mjs", "b")
pub fn away(x: Int, with y: String) -> Nil

@internal
pub fn labelled(for a: Int, _b, with _c: fn() -> Nil, d) -> Result(Int, Nil) {
  let x = -1
  let y: Int = a - 1
  let z = a-1
  let assert Ok(one) = thing(a, b: 2, c:) as "one"
  let assert [first, ..] = words
  let #(left, right) = #(1.5, 2.0e-3)
  use <- when(a > 1 && b || !c)
  use p, q: Int <- list.each(x)
  use #(r, _) <- four.go
  assert x == y
  assert x != y as "they are " <> "the same"
  echo x
  echo x as "shown"
  x |> echo |> list.map(fn(it) { it })
  a |> change(_, fn(v) { v + 1 }) |> Just |> four.make(1, _, 3)
  Box(..box, inner: 1, other:)
  four.Box(..box)
  x.0.1
  x.name.other(1).2
  { x + 1 } * 2
  case a, "text" {
    1, _ | 2, _ -> Nil
    n, "pre" <> rest if n > 1 && { rest == "x" || False } -> rest
    n, "pre" as start <> _rest -> start
    _, "a" as whole -> whole
    Circle(radius: r, ..), [] -> r
    four.Square(side), [one, two, ..more] as all -> all
    Circle(radius:), [1, 2] -> radius
    Nothing, <<a:8, size:int, rest:bits-size({ size - 1 } * 8)>> -> rest
    #(a, _b), 1.0 -> a
    _, -5 -> 0xff_ff + 0b1010 + 0o17 % 1_000
  }
  fn(a: Int, _) -> Int { a <= 1 }
  fn() { todo }
  todo as "later"
  panic as { "no" <> "pe" }
  list.map(x, go(1, _))
  go(with: _, to: 1)
  go(_)
  go(a, label: _,)
  [1, 2, 3,]
  [..x]
  #()
  "a \\"quoted\\" \\u{1F600} text
  over lines"
  a +. b -. c *. d /. e <. f
  a >=. b == c >. d
  panic
}

pub fn no_body() -> Nil
`;

describe('our Gleam parser', () => {
	test('reads everything as glance does', () => {
		expect(compareParsers(EVERYTHING)).toBe('agree');
	});

	test('reads each thing as glance does', () => {
		EVERYTHING.split(/\n\n(?=[@/a-z])/).forEach(part => {
			expect([part, compareParsers(part)]).toEqual([part, 'agree']);
		});
	});

	test('counts characters as JavaScript does', () => {
		const source = 'const a = "£ – 😀"\n\nconst b = 1\n';
		const parsed = parseModule(source);
		const spans =
			parsed.tag === 'ok' ? parsed.module.constants.map(({definition}) => definition.location) : [];
		expect(spans.map(({start, end}) => source.slice(start, end))).toEqual([
			'const a = "£ – 😀"',
			'const b = 1',
		]);
	});

	const wrong = [
		'fn',
		'pub fn a(',
		'fn a() { 1',
		'fn a() { let = 1 }',
		'fn a() { case x { } ',
		'const a',
		'type a { B }',
		'import',
		'fn a() { [1, 2 }',
		'fn a() { f(1 2) }',
		'fn a() { "never closed }',
		'fn a() { 1 + }',
		'fn a() { [..] }',
		'let a = 1',
		'fn a() { x |> }',
		'pub opaque fn a() { 1 }',
	];

	wrong.forEach(source =>
		test(`won't read ${source}`, () => {
			expect(parseModule(source).tag).toBe('unexpected');
		}),
	);

	test('says where it stopped', () => {
		expect(parseModule('const a = 1\n\nconst b = )')).toEqual({tag: 'unexpected', at: 23});
	});
});

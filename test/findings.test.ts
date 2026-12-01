import {describe, expect, test} from 'bun:test';
import {briefly, find, findingsIn, total} from './support.ts';

const totalInGleam = (name: string, item = 'item'): string => `pub fn ${name}(basket: Basket) {
  let prices = list.map(basket.items, fn(${item}) { ${item}.price * ${item}.count })
  let before = int.sum(prices)
  let discount = case basket.code {
    Some(code) -> before * code.off / 100
    None -> 0
  }
  before - discount
}
`;

describe('functions', () => {
	test('in two files', async () => {
		expect(await find({'src/a.ts': total('total'), 'src/b.ts': total('sum')})).toEqual([
			'exact function src/a.ts:1 src/b.ts:1',
		]);
	});

	test('in one file', async () => {
		expect(await find({'src/a.ts': total('total') + total('sum')})).toEqual([
			'exact function src/a.ts:1 src/a.ts:7',
		]);
	});

	test('with other names for locals', async () => {
		expect(await find({'src/a.ts': total('total'), 'src/b.ts': total('sum', 'each')})).toEqual([
			'renamed function src/a.ts:1 src/b.ts:1',
		]);
	});

	test('but for a literal', async () => {
		const other = total('sum').replace(': 0;', ': 1;');
		expect(await find({'src/a.ts': total('total'), 'src/b.ts': other})).toEqual([
			'nearly function src/a.ts:1 src/b.ts:1',
		]);
	});

	test('in Gleam', async () => {
		const start = 'import gleam/int\nimport gleam/list\nimport gleam/option.{None, Some}\n';
		expect(
			await find({
				'src/a.gleam': start + totalInGleam('total'),
				'src/b.gleam': start + totalInGleam('sum', 'each'),
			}),
		).toEqual(['renamed function src/a.gleam:4 src/b.gleam:4']);
	});

	test('in two languages are never the same', async () => {
		expect(
			await find({
				'src/a.ts': 'export const f = (a, b) => g(a, h(b, i(a, b)), j(a, k(b)), l(a, b));',
				'src/b.gleam': 'pub fn f(a, b) { g(a, h(b, i(a, b)), j(a, k(b)), l(a, b)) }',
			}),
		).toEqual([]);
	});
});

describe('only the biggest', () => {
	test('not the pieces of it', async () => {
		const found = await findingsIn({
			'src/a.ts': total('total'),
			'src/b.ts': total('sum'),
			'src/c.ts': total('whole'),
		});
		expect(briefly(found)).toEqual(['exact function src/a.ts:1 src/b.ts:1 src/c.ts:1']);
	});

	test('but a piece that is somewhere else too', async () => {
		const lines = total('total').split('\n').slice(1, 5);
		const part = `export const shown = (basket: Basket, show: Show) => {
	show.start('basket');
	${lines.slice(0, 3).join('\n')}
	show.end(before, discount, prices.length);
};
`;
		expect(
			await find({'src/a.ts': total('total'), 'src/b.ts': total('sum'), 'src/c.ts': part}),
		).toEqual(['exact function src/a.ts:1 src/b.ts:1', 'exact statements src/a.ts:2 src/c.ts:3']);
	});

	test('and a piece repeated inside the one that stays', async () => {
		const twice = (name: string): string => `export const ${name} = (a: Order, b: Order) => {
	const one = round(a.items.filter(item => item.count > a.least).map(item => item.price * item.count).reduce((x, y) => x + y, a.fee) / (a.rate - a.off) + a.tip, a.places ?? 2);
	const two = round(b.items.filter(item => item.count > b.least).map(item => item.price * item.count).reduce((x, y) => x + y, b.fee) / (b.rate - b.off) + b.tip, b.places ?? 2);
	return one > two ? one : two;
};
`;
		expect(await find({'src/a.ts': twice('most'), 'src/b.ts': twice('max')})).toEqual([
			'exact function src/a.ts:1 src/b.ts:1',
			'renamed statements src/a.ts:2 src/a.ts:3',
		]);
	});
});

describe('runs', () => {
	const steps = `	const raw = await fetch(url + '/orders?page=' + page);
	if (!raw.ok) throw new Error('orders: ' + raw.status);
	const body = await raw.json();
	const orders = body.orders.filter(order => order.state !== 'draft');
`;

	test('of statements', async () => {
		expect(
			await find({
				'src/a.ts': `export const all = async (url, page) => {\n\tstart(url);\n${steps}\treturn orders;\n};\n`,
				'src/b.ts': `export const some = async (url, page, most) => {\n${steps}\tstop(most);\n\treturn orders.slice(0, most);\n};\n`,
			}),
		).toEqual(['exact statements src/a.ts:3 src/b.ts:2']);
	});

	test('of elements', async () => {
		const rows = `<Row label="Name" value={user.name} onPress={() => edit('name')} />
			<Row label="Email" value={user.email} onPress={() => edit('email')} />
			<Row label="Phone" value={user.phone} onPress={() => edit('phone')} />
			<Row label="Town" value={user.town} onPress={() => edit('town')} />`;
		expect(
			await find({
				'src/a.tsx': `export const A = ({user, edit}) => <Page><Title>You</Title>${rows}</Page>;`,
				'src/b.tsx': `export const B = ({user, edit, done}) => <Sheet>${rows}<Button onPress={done} /></Sheet>;`,
			}),
		).toEqual(['exact items src/a.tsx:1 src/b.tsx:1']);
	});

	test('of arms', async () => {
		const arms = `    "gbp" -> money.show(code, in: Pounds, symbol: "£", places: 2)
    "eur" -> money.show(code, in: Euros, symbol: "€", places: 2)
    "jpy" -> money.show(code, in: Yen, symbol: "¥", places: 0)
    "usd" -> money.show(code, in: Dollars, symbol: "$", places: 2)
`;
		expect(
			await find({
				'src/a.gleam': `pub fn a(code) {\n  case code {\n${arms}    _ -> unknown(code)\n  }\n}\n`,
				'src/b.gleam': `pub fn b(code, other) {\n  case code {\n    "xxx" -> other\n${arms}    _ -> other\n  }\n}\n`,
			}),
		).toEqual(['exact items src/a.gleam:3 src/b.gleam:4']);
	});

	test('of calls in a pipeline', async () => {
		const calls = `  |> list.filter(fn(order) { order.paid && order.total > 0 })
  |> list.sort(fn(a, b) { int.compare(a.placed, b.placed) })
  |> list.map(fn(order) { #(order.id, order.total) })
  |> dict.from_list
`;
		expect(
			await find({
				'src/a.gleam': `pub fn a(shop) {\n  shop.orders\n${calls}}\n`,
				'src/b.gleam': `pub fn b(a, b) {\n  list.append(a, b)\n${calls}}\n`,
			}),
		).toEqual(['exact steps src/a.gleam:3 src/b.gleam:3']);
	});

	test('of calls in a chain of methods', async () => {
		const calls = `
		.filter(order => order.paid && order.total > 0)
		.sort((a, b) => a.placed - b.placed || a.id - b.id)
		.map(order => [order.id, order.total, order.placed]);
`;
		expect(
			await find({
				'src/a.ts': `export const a = (shop) => shop.orders()${calls}`,
				'src/b.ts': `export const b = (one, two) => one.concat(two, one)${calls}`,
			}),
		).toEqual(['exact steps src/a.ts:2 src/b.ts:2']);
	});
});

describe('types', () => {
	test('whole', async () => {
		const type = `{id: string; name: string; email: string | null; joined: Date; left: Date | null; tags: string[]; admin: boolean; note?: string; aliases: string[]}`;
		expect(
			await find({
				'src/a.ts': `export type User = ${type};`,
				'src/b.ts': `export interface Person ${type}`,
			}),
		).toEqual(['exact type src/a.ts:1 src/b.ts:1']);
	});

	test('in Gleam', async () => {
		const type = (name: string): string =>
			`pub type ${name} {\n  Started(at: Int, by: String)\n  Paused(at: Int, why: Option(String))\n  Stopped(at: Int, by: String, code: Int)\n  Lost(at: Int, seen: Option(Int))\n}\n`;
		expect(await find({'src/a.gleam': type('A'), 'src/b.gleam': type('B')})).toEqual([
			'exact type src/a.gleam:1 src/b.gleam:1',
		]);
	});

	test('a union of words', async () => {
		const union =
			"'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun' | 'any' | 'weekday' | 'weekend' | 'holiday' | 'never'";
		expect(
			await find({
				'src/a.ts': `export type Day = ${union};`,
				'src/b.ts': `export type When = ${union};`,
			}),
		).toEqual(['exact type src/a.ts:1 src/b.ts:1']);
	});
});

test('constants', async () => {
	const table = `{
	a: [1, 2, 3, 4, 5, 6],
	b: [2, 3, 4, 5, 6, 7],
	c: [3, 4, 5, 6, 7, 8],
	d: [4, 5, 6, 7, 8, 9],
}`;
	expect(
		await find({
			'src/a.ts': `export const A = ${table};`,
			'src/b.ts': `export const B = ${table};`,
		}),
	).toEqual(['exact expression src/a.ts:1 src/b.ts:1']);
});

test('a long text', async () => {
	const text = 'select id, name, email from people where joined > now() and left is null '.repeat(
		8,
	);
	expect(
		await find({
			'src/a.ts': `export const A = (n) => query('${text}', n);`,
			'src/b.ts': `export const B = (m) => query('${text}', m);`,
		}),
	).toEqual(['renamed function src/a.ts:1 src/b.ts:1']);
});

test('the same order every time', async () => {
	const files = {
		'src/a.ts': total('a'),
		'src/b.ts': total('b') + total('c', 'each'),
		'src/c.ts': total('d'),
	};
	const backwards = Object.fromEntries(Object.entries(files).toReversed());
	expect(await find(files)).toEqual(await find(backwards));
});

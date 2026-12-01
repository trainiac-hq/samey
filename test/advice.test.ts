import {describe, expect, test} from 'bun:test';
import {folderWith, repositoryWith, samey, writeInto, type Files} from './support.ts';

type Told = {
	readonly what: string;
	readonly why: string | null;
	readonly keep: string | null;
	readonly imports: Readonly<Record<string, string>>;
	readonly differences: readonly string[];
};

type Answer = {
	readonly findings: ReadonlyArray<{
		readonly what: string;
		readonly why: string | null;
		readonly differences: readonly string[];
		readonly copies: ReadonlyArray<{
			readonly path: string;
			readonly line: number;
			readonly keep: boolean;
			readonly import: string | null;
		}>;
	}>;
};

/** What samey says to do about each thing there is. */
const told = async (files: Files): Promise<Told[]> => {
	const {out} = await samey(folderWith(files), 'list', '--json');
	const answer: Answer = JSON.parse(out);

	return answer.findings.map(({what, why, differences, copies}) => ({
		what,
		why,
		keep: copies.filter(copy => copy.keep).map(copy => `${copy.path}:${copy.line}`)[0] ?? null,
		imports: Object.fromEntries(
			copies.flatMap(copy => (copy.import === null ? [] : [[copy.path, copy.import]])),
		),
		differences,
	}));
};

const total = (name: string, before = 'export '): string => `${before}const ${name} = (basket) => {
	const prices = basket.items.map(item => item.price * item.count);
	const sum = prices.reduce((sofar, price) => sofar + price, 0);
	return Math.round(sum - (basket.code ? sum * basket.code.off : 0));
};
`;

const low = (name: string, before = ''): string => `${before}fn ${name}(stock, limit) {
  stock
  |> list.filter(fn(item) { item.count < limit && !item.discontinued })
  |> list.sort(fn(a, b) { int.compare(a.count, b.count) })
  |> list.map(fn(item) { item.name <> ": " <> int.to_string(item.count) })
  |> string.join("\\n")
}
`;

const IMPORTS = 'import gleam/int\nimport gleam/list\nimport gleam/string\n';

describe('in TypeScript', () => {
	test('the one to keep is the one that is exported and used', async () => {
		expect(
			await told({
				'src/a.ts': total('sum', ''),
				'src/lib/z.ts': total('total'),
				'src/page.ts': "import {total} from './lib/z';\nshow(total(basket));\n",
			}),
		).toEqual([
			{
				what: 'Import it in the other and delete that one.',
				why: "it's exported and 1 module uses it",
				keep: 'src/lib/z.ts:1',
				imports: {'src/a.ts': "import {total} from './lib/z'"},
				differences: [],
			},
		]);
	});

	test('one that is not exported has to be', async () => {
		const [first] = await told({'src/a.ts': total('a', ''), 'src/b.ts': total('b', '')});
		expect(first?.what).toBe('Export a. Import it in the other and delete that one.');
	});

	test('imports are written as they are in the package', async () => {
		const [first] = await told({
			'package.json': '{"name": "shop"}',
			'tsconfig.json': '{"compilerOptions": {"paths": {"@/*": ["./src/*"]}}}',
			'src/lib/total.ts': total('total'),
			'src/lib/rate.ts': 'export const rate = 20;',
			'src/pages/one.ts':
				"import {total} from '@/lib/total';\nimport {rate} from '@/lib/rate';\nshow(total(basket), rate);",
			'src/pages/two.ts': total('sum'),
		});
		expect(first?.imports).toEqual({'src/pages/two.ts': "import {total} from '@/lib/total'"});
	});

	test('a file that nothing imports yet is imported like those beside it', async () => {
		const [first] = await told({
			'packages/money/package.json': '{"name": "@shop/money", "exports": {"./*": "./src/*.ts"}}',
			'packages/money/src/total.ts': total('total'),
			'packages/money/src/rate.ts': 'export const rate = 20;',
			'apps/till/package.json': '{"name": "till"}',
			'apps/till/src/rate.ts': "import {rate} from '@shop/money/rate';\nshow(rate);",
			'apps/till/src/total.ts': total('total', ''),
		});
		expect(first?.imports).toEqual({
			'apps/till/src/total.ts': "import {total} from '@shop/money/total'",
		});
	});

	test('a default export is imported as one', async () => {
		const [first] = await told({
			'src/a.ts': total('a', ''),
			'src/z.ts': `${total('total', '')}export default total;\n`,
			'src/page.ts': "import total from './z.ts';\nshow(total(basket));",
		});
		expect(first?.imports).toEqual({'src/a.ts': "import total from './z.ts'"});
	});

	test('nothing is imported from a file for one platform', async () => {
		const [first] = await told({'src/a.ios.ts': total('a'), 'src/b.android.ts': total('b')});
		expect(first?.what).toBe('Move a to a module they can all import, and import it in each.');
	});

	test('two in a file', async () => {
		const [first] = await told({'src/a.ts': total('a', '') + total('b', '')});
		expect(first?.what).toBe('Use a for both and delete the other.');
	});

	test('tests share their helpers', async () => {
		const [first] = await told({'src/a.test.ts': total('a', ''), 'src/b.test.ts': total('a', '')});
		expect(first?.what).toBe('Move a to a helper that the tests share, and import it in each.');
	});

	test('something that a function does already', async () => {
		const [first] = await told({
			'src/a.ts': total('total'),
			'src/b.ts': `export const show = (basket) => {
	start(basket);
	const text = write(basket, () => {
		const prices = basket.items.map(item => item.price * item.count);
		const sum = prices.reduce((sofar, price) => sofar + price, 0);
		return Math.round(sum - (basket.code ? sum * basket.code.off : 0));
	});
	return stop(basket, text);
};
`,
		});
		expect(first).toMatchObject({
			what: 'total does this already. Call it in the other.',
			keep: 'src/a.ts:2',
			imports: {'src/b.ts': "import {total} from './a'"},
		});
	});

	test('lines that need things and make things', async () => {
		const lines = `	const raw = await fetch(url + '/orders?page=' + page);
	if (!raw.ok) throw new Error('orders: ' + raw.status);
	const body = await raw.json();
	const orders = body.orders.filter(order => order.state !== 'draft');
`;
		const [first] = await told({
			'src/a.ts': `export const all = async (url, page) => {\n\tstart(url);\n${lines}\treturn orders;\n};\n`,
			'src/b.ts': `export const some = async (url, page, most) => {\n${lines}\tstop(most);\n\treturn orders.slice(0, most);\n};\n`,
		});
		expect(first?.what).toBe(
			'Make it one function that takes url and page and gives back orders, in a module they can all import.',
		);
	});

	test('elements', async () => {
		const row = (name: string): string =>
			`<Row onPress={() => edit('${name}')} style={styles.row}><Icon name="pencil" size={12} color={colors.text} /><Text size={14} color={colors.text} bold>{user.name}</Text><Text size={12} color={colors.faint}>{user.email}</Text></Row>`;
		const [first] = await told({
			'src/a.tsx': `export const A = ({user, edit, colors}) => <Page><Title>You</Title>${row('name')}</Page>;`,
			'src/b.tsx': `export const B = ({user, edit, colors}) => <Sheet>${row('nick')}<Button onPress={stop} /></Sheet>;`,
		});
		expect(first?.what).toBe(
			'Make it one component that takes edit, colors, user and what differs, in a module they can all import.',
		);
		expect(first?.differences).toEqual(["'name' / 'nick'"]);
	});
});

describe('what has only just been written', () => {
	const toldAfter = async (before: Files, after: Files): Promise<string> => {
		const root = repositoryWith(before);
		writeInto(root, after);
		return (await samey(root)).out;
	};

	test('is told what it can import, whatever the others do', async () => {
		const out = await toldAfter(
			{
				'apps/shop/package.json': '{"name": "shop"}',
				'apps/shop/src/total.ts': total('total'),
				'apps/shop/src/page.ts': "import {total} from './total.ts';\nshow(total(basket));",
				'apps/till/package.json': '{"name": "till"}',
				'apps/till/src/total.ts': total('sum'),
			},
			{'apps/shop/src/new.ts': total('priceOf')},
		);
		expect(out).toContain(
			"  apps/shop/src/new.ts:1  priceOf  (new; import {total} from './total.ts')",
		);
		expect(out).toContain(
			"  apps/shop/src/total.ts:1  total  (keep this one: it's exported and 1 module uses it)",
		);
		expect(out).toContain('\n  Import it and delete the new one.\n');
	});

	test('is told what to call', async () => {
		const out = await toldAfter(
			{'gleam.toml': 'name = "shop"', 'src/stock.gleam': `${IMPORTS}\n${low('low')}`},
			{
				'src/report.gleam': `${IMPORTS}
pub fn report(stock, limit) {
  let lines =
    stock
    |> list.filter(fn(item) { item.count < limit && !item.discontinued })
    |> list.sort(fn(a, b) { int.compare(a.count, b.count) })
    |> list.map(fn(item) { item.name <> ": " <> int.to_string(item.count) })
    |> string.join("\\n")
  "Running out\\n" <> lines
}
`,
			},
		);
		expect(out).toContain('  src/report.gleam:7  in report  (new; import stock, then stock.low)');
		expect(out).toContain(
			'\n  low does this already. Make low pub. Call it in the new one instead.\n',
		);
	});

	test('in the same file', async () => {
		const out = await toldAfter(
			{'src/a.ts': total('total', '')},
			{'src/a.ts': total('total', '') + total('sum', '')},
		);
		expect(out).toContain('\n  Use total and delete the new one.\n');
	});
});

describe('in Gleam', () => {
	test('a function is imported with its module', async () => {
		expect(
			await told({
				'gleam.toml': 'name = "shop"',
				'src/shop/stock.gleam': `${IMPORTS}\n${low('low', 'pub ')}`,
				'src/shop/page.gleam': 'import shop/stock\n\npub fn page(all) {\n  stock.low(all, 5)\n}\n',
				'src/shop/report.gleam': `${IMPORTS}\n${low('nearly_gone')}`,
			}),
		).toEqual([
			{
				what: 'Import it in the other and delete that one.',
				why: "it's exported and 1 module uses it",
				keep: 'src/shop/stock.gleam:5',
				imports: {'src/shop/report.gleam': 'import shop/stock, then stock.low'},
				differences: [],
			},
		]);
	});

	test('one that is not public has to be', async () => {
		const [first] = await told({
			'gleam.toml': 'name = "shop"',
			'src/a.gleam': `${IMPORTS}\n${low('low')}`,
			'src/b.gleam': `${IMPORTS}\n${low('low')}`,
		});
		expect(first?.what).toBe('Make low pub. Import it in the other and delete that one.');
	});

	test('modules may not import each other', async () => {
		const [first] = await told({
			'gleam.toml': 'name = "shop"',
			'src/a.gleam': `${IMPORTS}import b\nimport c\n\n${low('low')}\npub fn a(x) {\n  b.b(c.c(x))\n}\n`,
			'src/b.gleam': `${IMPORTS}\n${low('low')}\npub fn b(x) {\n  x\n}\n`,
			'src/c.gleam': `${IMPORTS}import a\n\n${low('low')}\npub fn c(x) {\n  a.a(x)\n}\n`,
		});
		expect(first).toMatchObject({
			what: 'Make low pub. Import it in the other 2 and delete those.',
			keep: 'src/b.gleam:5',
		});
	});

	test('when they would, it goes somewhere else', async () => {
		const [first] = await told({
			'gleam.toml': 'name = "shop"',
			'src/a.gleam': `${IMPORTS}import b\n\n${low('low', 'pub ')}\npub fn a(x) {\n  b.b(x)\n}\n`,
			'src/b.gleam': `${IMPORTS}import c\n\npub fn b(x) {\n  c.c(x)\n}\n`,
			'src/c.gleam': `${IMPORTS}import d\n\n${low('low')}\npub fn c(x) {\n  d.d(x)\n}\n`,
			'src/d.gleam': `${IMPORTS}import a\n\n${low('low')}\npub fn d(x) {\n  a.a(x)\n}\n`,
		});
		expect(first?.what).toBe(
			'Move low to a module that imports none of these, because src/a.gleam imports src/c.gleam already, and import it in each.',
		);
	});

	const about = (name: string, before = ''): string => `${before}fn ${name}(item: Item) -> Bool {
  case item.kind, item.count {
    Sold, count if count > 10 && !item.held -> item.price > 100
    Kept, _ -> item.price < 5
    Sold, _ -> False
  }
}
`;
	const ITEM =
		'pub type Item {\n  Item(kind: Kind, count: Int, held: Bool, price: Int)\n}\n\npub type Kind {\n  Sold\n  Kept\n}\n';
	const ITEMS = 'import shop/item.{type Item, Kept, Sold}\n';

	test('a function about a type goes where the type is', async () => {
		expect(
			await told({
				'gleam.toml': 'name = "shop"',
				'src/shop/item.gleam': ITEM,
				'src/shop/stock.gleam': `${ITEMS}\n${about('is_dear')}`,
				'src/shop/report.gleam': `${ITEMS}\n${about('costly')}`,
			}),
		).toMatchObject([
			{
				what: 'Move costly to src/shop/item.gleam, where Item is, and import it in each.',
				imports: {
					'src/shop/stock.gleam': 'import shop/item, then item.costly',
					'src/shop/report.gleam': 'import shop/item, then item.costly',
				},
			},
		]);
	});

	test('unless one of them is imported already', async () => {
		const [first] = await told({
			'gleam.toml': 'name = "shop"',
			'src/shop/item.gleam': ITEM,
			'src/shop/stock.gleam': `${ITEMS}\n${about('is_dear', 'pub ')}`,
			'src/shop/report.gleam': `${ITEMS}\n${about('costly')}`,
			'src/shop/page.gleam': 'import shop/stock\n\npub fn page(item) {\n  stock.is_dear(item)\n}\n',
		});
		expect(first?.what).toBe('Import it in the other and delete that one.');
	});

	test('or it needs what the type is needed by', async () => {
		const [first] = await told({
			'gleam.toml': 'name = "shop"',
			'src/shop/item.gleam': ITEM,
			'src/shop/rate.gleam':
				'import shop/item.{type Item}\n\npub fn of(item: Item) {\n  item.price\n}\n',
			'src/shop/stock.gleam': `${ITEMS}import shop/rate\n\n${about('is_dear').replace('item.price > 100', 'rate.of(item) > 100')}`,
			'src/shop/report.gleam': `${ITEMS}import shop/rate\n\n${about('costly').replace('item.price > 100', 'rate.of(item) > 100')}`,
		});
		expect(first?.what).toBe('Make costly pub. Import it in the other and delete that one.');
	});

	test('the one that imports the least is kept', async () => {
		expect(
			await told({
				'gleam.toml': 'name = "shop"',
				'src/a.gleam': `${IMPORTS}import b\n\n${low('low')}\npub fn a(x) {\n  b.b(x)\n}\n`,
				'src/b.gleam': `${IMPORTS}\npub fn b(x) {\n  x\n}\n`,
				'src/c.gleam': `${IMPORTS}\n${low('low')}`,
			}),
		).toMatchObject([{keep: 'src/c.gleam:5', why: 'it imports none of the rest'}]);
	});

	test('a package keeps what it has to itself', async () => {
		const [first] = await told({
			'apps/shop/gleam.toml': 'name = "shop"',
			'apps/shop/src/shop/a.gleam': `${IMPORTS}import money\n\n${low('low')}\npub fn a(x) {\n  money.of(x)\n}\n`,
			'apps/shop/src/shop/b.gleam': `${IMPORTS}\n${low('low')}`,
			'packages/money/gleam.toml': 'name = "money"',
			'packages/money/src/money.gleam': `${IMPORTS}\n${low('low')}\npub fn of(x) {\n  x\n}\n`,
		});
		expect(first).toMatchObject({
			keep: 'apps/shop/src/shop/b.gleam:5',
			what: 'Make low pub. Import it in the other and delete that one. packages/money keeps its own.',
			imports: {'apps/shop/src/shop/a.gleam': 'import shop/b, then b.low'},
		});
	});

	test('but what it shows can be imported', async () => {
		const [first] = await told({
			'apps/shop/gleam.toml': 'name = "shop"',
			'apps/shop/src/shop/a.gleam': `${IMPORTS}import money\n\n${low('low')}\npub fn a(x) {\n  money.of(x)\n}\n`,
			'apps/shop/src/shop/b.gleam': `${IMPORTS}\n${low('low')}`,
			'packages/money/gleam.toml': 'name = "money"',
			'packages/money/src/money.gleam': `${IMPORTS}\n${low('low', 'pub ')}\npub fn of(x) {\n  x\n}\n`,
		});
		expect(first).toMatchObject({
			keep: 'packages/money/src/money.gleam:5',
			what: 'Import it in the other 2 and delete those.',
		});
	});

	test('types are merged first', async () => {
		const type = 'pub type Item {\n  Item(name: String, count: Int, discontinued: Bool)\n}\n\n';
		const typed = (name: string): string =>
			low(name, 'pub ').replace('stock,', 'stock: List(Item),');
		const all = await told({
			'gleam.toml': 'name = "shop"',
			'src/a.gleam': `${IMPORTS}\n${type}${typed('low')}`,
			'src/b.gleam': `${IMPORTS}\n${type}${typed('low')}`,
		});
		expect(all.map(each => each.what)).toContain(
			'Merge Item first, which is a copy too. Import it in the other and delete that one.',
		);
	});

	test('something that a function does already', async () => {
		const [first] = await told({
			'gleam.toml': 'name = "shop"',
			'src/shop/stock.gleam': `${IMPORTS}\n${low('low', 'pub ')}`,
			'src/shop/report.gleam': `${IMPORTS}
pub fn report(stock, limit) {
  let lines =
    stock
    |> list.filter(fn(item) { item.count < limit && !item.discontinued })
    |> list.sort(fn(a, b) { int.compare(a.count, b.count) })
    |> list.map(fn(item) { item.name <> ": " <> int.to_string(item.count) })
    |> string.join("\\n")
  "Running out\\n" <> lines
}
`,
		});
		expect(first).toMatchObject({
			what: 'low does this already. Call it in the other.',
			keep: 'src/shop/stock.gleam:6',
			imports: {'src/shop/report.gleam': 'import shop/stock, then stock.low'},
		});
	});
});

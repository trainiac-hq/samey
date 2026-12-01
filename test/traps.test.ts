import {describe, expect, test} from 'bun:test';
import {join} from 'node:path';
import {find, folderWith, repositoryWith, samey, type Files} from './support.ts';

describe('what looks alike but is not', () => {
	test('matches on other constructors', async () => {
		const match = (name: string, variants: readonly string[]): string =>
			`pub fn ${name}(value) {\n  case value {\n${variants.map(variant => `    ${variant}(inner) -> Some(inner)`).join('\n')}\n    _ -> None\n  }\n}\n`;
		expect(
			await find({
				'src/a.gleam': match('a', ['Red', 'Amber', 'Green', 'Blue']),
				'src/b.gleam': match('b', ['Mon', 'Tue', 'Wed', 'Thu']),
			}),
		).toEqual([]);
	});

	test('matches on other text', async () => {
		const match = (name: string, words: readonly string[]): string =>
			`pub fn ${name}(value) {\n  case value {\n${words.map(word => `    "${word}" -> Ok(True)`).join('\n')}\n    _ -> Error(Nil)\n  }\n}\n`;
		expect(
			await find({
				'src/a.gleam': match('a', ['red', 'amber', 'green', 'blue', 'black']),
				'src/b.gleam': match('b', ['mon', 'tue', 'wed', 'thu', 'fri']),
			}),
		).toEqual([]);
	});

	test('components that differ in what they say', async () => {
		const page = (name: string, texts: readonly string[]): string =>
			`export const ${name} = () => <Page>${texts.map(text => `<Text size={2} bold>${text}</Text>`).join('')}</Page>;`;
		expect(
			await find({
				'src/a.tsx': page('A', ['One', 'Two', 'Three', 'Four', 'Five']),
				'src/b.tsx': page('B', ['Six', 'Seven', 'Eight', 'Nine', 'Ten']),
			}),
		).toEqual([]);
	});

	test('overloads', async () => {
		const overloads = `export function read(path: string, options: {as: 'text'; from: number; to: number}): string;
export function read(path: string, options: {as: 'lines'; from: number; to: number}): string[];
`;
		expect(
			await find({
				'src/a.ts': `${overloads}export function read(path, options) { return one(path, options); }`,
				'src/b.ts': `${overloads}export function read(path, options) { return two(options, path, 1); }`,
			}),
		).toEqual([]);
	});

	test('arms of a switch', async () => {
		const arms = (name: string): string => `export const ${name} = (kind) => {
	switch (kind) {
		case 'a':
			return start(kind, 1);
		case 'b':
			return start(kind, 2);
		case 'c':
			return start(kind, 3);
		default:
			return stop('${name}', kind, name);
	}
};
`;
		expect(await find({'src/a.ts': arms('one')})).toEqual([]);
	});

	test('calls to helpers of the same name that do other things', async () => {
		const uses = (body: string): string => `const tidy = (text: string) => ${body};
export const label = (first: string, second: string, third: string) => {
	const one = tidy(first);
	const two = tidy(second);
	return one + ' and ' + two + ' and ' + tidy(third);
};
`;
		expect(
			await find({
				'src/a.ts': uses('text.trim().toLowerCase()'),
				'src/b.ts': uses("text.replace(/[^a-z]/g, '-')"),
			}),
		).toEqual([]);
	});

	test('constructors of types of the same name', async () => {
		const actor = (extra: string): string => `pub type Message {\n  Tick\n  ${extra}\n}\n
pub fn start(every, then) {
  actor.new(every)
  |> actor.on(fn(state, message) { handle(state, message, then) })
  |> actor.then(fn(self) { process.send_after(self, every, Tick) })
  |> actor.start
}
`;
		expect(
			await find({'src/a.gleam': actor('Stop(Int)'), 'src/b.gleam': actor('Go(String, Int)')}),
		).toEqual([]);
	});

	test('small things', async () => {
		expect(
			await find({
				'src/a.ts': 'export const add = (a: number, b: number) => a + b;',
				'src/b.ts': 'export const plus = (a: number, b: number) => a + b;',
			}),
		).toEqual([]);
	});

	test('small things by different names', async () => {
		const rule = (name: string): string =>
			`export const ${name} = (user: User): boolean => user.admin ?? false;\n`;
		const same = await find({
			'src/a.ts': rule('isAdmin'),
			'src/b.ts': rule('isAdmin'),
			'src/c.ts': rule('isAdmin'),
			'src/d.ts': rule('isAdmin'),
		});
		expect(same).toHaveLength(1);
		expect(
			await find({
				'src/a.ts': rule('mayEdit'),
				'src/b.ts': rule('mayInvite'),
				'src/c.ts': rule('mayDelete'),
				'src/d.ts': rule('mayPublish'),
			}),
		).toEqual([]);
	});

	test('types that differ in what they are made of', async () => {
		const type = (name: string, inner: string): string =>
			`export type ${name}<T> = {
	[K in keyof T]: T[K] extends (infer Each)[]
		? ${inner}<Each>[]
		: T[K] extends Record<string, unknown>
			? ${name}<T[K]>
			: T[K] extends Promise<infer Value>
				? Promise<${inner}<Value>>
				: ${inner}<T[K]>;
};
`;
		expect(
			await find({'src/a.ts': type('Read', 'Seen'), 'src/b.ts': type('Written', 'Kept')}),
		).toEqual([]);
	});

	test('some rows of a table', async () => {
		const rows = Array.from({length: 20}, (_each, index) => `\tk${index}: 'value ${index}',`).join(
			'\n',
		);
		expect(
			await find({
				'src/a.ts': `export const a = {\n\tfirst: 'x',\n${rows}\n};`,
				'src/b.ts': `export const b = {\n${rows}\n\tlast: 'y',\n};`,
			}),
		).toEqual([]);
		expect(
			await find({
				'src/a.gleam': `pub fn a(of) {\n  case of {\n    0 -> Ok(1)\n${Array.from({length: 20}, (_each, index) => `    ${index + 10} -> Ok(${index * 7})`).join('\n')}\n    _ -> Error(Nil)\n  }\n}\n`,
				'src/b.gleam': `pub fn b(of) {\n  case of {\n${Array.from({length: 20}, (_each, index) => `    ${index + 10} -> Ok(${index * 7})`).join('\n')}\n    1000 -> Ok(5)\n    _ -> Error(Nil)\n  }\n}\n`,
			}),
		).toEqual([]);
	});

	test('functions of different types in Gleam', async () => {
		const total = (name: string, type: string): string =>
			`pub fn ${name}(of: ${type}) -> Int {
  of.items
  |> list.filter(fn(item) { item.count > 0 && !item.free })
  |> list.map(fn(item) { item.price * item.count + item.tax })
  |> list.fold(0, fn(sum, price) { sum + price })
}
`;
		const one = {'src/a.gleam': `import gleam/list\n\n${total('basket', 'Basket')}`};
		expect(
			await find({...one, 'src/b.gleam': `import gleam/list\n\n${total('order', 'Order')}`}),
		).toEqual([]);
		expect(
			await find({...one, 'src/b.gleam': `import gleam/list\n\n${total('order', 'Basket')}`}),
		).toHaveLength(1);
	});

	test('some lines about different types in Gleam', async () => {
		const lines = (name: string, type: string, after: string): string =>
			`import gleam/list

pub fn ${name}(of: ${type}) -> Int {
  let free = list.filter(of.items, fn(item) { item.free && item.count > 0 })
  let paid = list.filter(of.items, fn(item) { !item.free && item.count > 0 })
  let price = list.fold(paid, 0, fn(sum, item) { sum + item.price * item.count })
  ${after}(list.length(free), price)
}
`;
		expect(
			await find({
				'src/a.gleam': lines('basket', 'Basket', 'int.add'),
				'src/b.gleam': lines('order', 'Order', 'int.multiply'),
			}),
		).toEqual([]);
		expect(
			await find({
				'src/a.gleam': lines('basket', 'Basket', 'int.add'),
				'src/b.gleam': lines('order', 'Basket', 'int.multiply'),
			}),
		).not.toEqual([]);
	});

	test('imports', async () => {
		const imports = Array.from(
			{length: 12},
			(_each, index) => `import {a${index}, b${index}, c${index}} from './m${index}';`,
		).join('\n');
		const exports = imports.replaceAll('import', 'export').replaceAll('./', './x/');
		expect(
			await find({'src/a.ts': `${imports}\n${exports}`, 'src/b.ts': `${imports}\n${exports}`}),
		).toEqual([]);
	});
});

describe('what cannot be taken out', () => {
	const lines = `	const order = orders.find(each => each.id === id && each.state !== 'draft');
	if (!order) return null;
	const price = order.items.reduce((sum, item) => sum + item.price * item.count, 0);
`;

	test('a return in the middle', async () => {
		expect(
			await find({
				'src/a.ts': `export const a = (orders, id) => {\n${lines}\treturn {price, order};\n};`,
				'src/b.ts': `export const b = (orders, id) => {\n\tlog(id);\n${lines}\treturn [order, price, 'b'];\n};`,
			}),
		).toEqual([]);
	});

	test('an assignment to something around it', async () => {
		const counts = `		total += order.items.reduce((sum, item) => sum + item.price * item.count, 0);
		seen.push({id: order.id, at: order.placed, by: order.person.name});
`;
		expect(
			await find({
				'src/a.ts': `export const a = (orders) => {\n\tlet total = 0;\n\tconst seen = [];\n\tfor (const order of orders) {\n${counts}\t}\n\treturn [total, seen];\n};`,
				'src/b.ts': `export const b = (orders, log) => {\n\tlet total = 1;\n\tconst seen = [];\n\tfor (const order of orders) {\n\t\tlog(order);\n${counts}\t}\n\treturn {total, seen};\n};`,
			}),
		).toEqual([]);
	});
});

describe('tests', () => {
	const steps = `	const shop = open({name: 'Corner', items: [{id: 'a', price: 3, count: 2}]});
	const basket = shop.basket();
	basket.add('a', 2);
`;

	test('may say a few things twice', async () => {
		const cases = ['expect(basket.total()).toBe(6)', "expect(basket.items).toEqual(['a'])"]
			.map(line => `test('that ${line.length}', () => {\n${steps}\t${line};\n});\n`)
			.join('\n');
		expect(await find({'src/shop.test.ts': cases})).toEqual([]);
	});

	test('may check the same things many times', async () => {
		const checks = `	expect(basket.total()).toBe(shop.prices.a * 2 + shop.prices.b);
	expect(basket.items.map(item => item.id)).toEqual(['a', 'b', 'c']);
	expect(basket.items.map(item => item.count)).toEqual([2, 1, 4]);
`;
		const cases = Array.from(
			{length: 9},
			(_each, index) =>
				`test('it ${index}', () => {\n\tconst basket = shop.basket(${index});\n${checks}\tbasket.close(${index});\n});\n`,
		).join('\n');
		expect(await find({'src/shop.test.ts': cases})).toEqual([]);
	});

	test('but not set up the same thing at length in many', async () => {
		const cases = ['checkout', 'refund', 'invoice', 'receipt']
			.map(
				name =>
					`test('a ${name}', async () => {\n${steps}	const till = await shop.till({at: 'door', open: true, floats: [10, 20, 50]});
	await till.sell(basket, {card: '4242', name: 'Sam'});
	await till.sell(shop.basket(['b', 'c']), {card: '4343', name: 'Jo', tip: 5});
	expect(till.${name}(basket)).toBe(true);\n});\n`,
			)
			.join('\n');
		expect(await find({'src/shop.test.ts': cases})).toEqual([
			'exact statements src/shop.test.ts:2 src/shop.test.ts:12 src/shop.test.ts:22 src/shop.test.ts:32',
		]);
	});

	test('and not be there twice', async () => {
		const gleam = (name: string): string => `pub fn ${name}_test() {
  let basket = shop.basket([#("a", 2), #("b", 1), #("c", 4)])
  let price = shop.total(basket, with: shop.Tax(20))
  assert shop.receipt(basket, price) == "a 2, b 1, c 4"
}
`;
		expect(await find({'test/shop_test.gleam': gleam('total') + gleam('total_2')})).toEqual([
			'exact function test/shop_test.gleam:1 test/shop_test.gleam:6',
		]);

		const script = `describe('a basket', () => {
	test('has a total', () => {
		const basket = shop.basket([['a', 2], ['b', 1], ['c', 4]]);
		expect(shop.total(basket, {tax: 20})).toBe(84);
		expect(shop.receipt(basket)).toBe('a 2, b 1, c 4');
	});
	test('can be empty', () => {
		expect(shop.total(shop.basket([]), {tax: 20})).toBe(0);
	});
});
`;
		expect(await find({'src/a.test.ts': script, 'src/b.test.ts': script})).toEqual([
			'exact expression src/a.test.ts:1 src/b.test.ts:1',
		]);
	});

	test('may have their own copy of something private', async () => {
		const helper = (name: string): string => `fn ${name}(order) {
  order.items
  |> list.map(fn(item) { item.price * item.count })
  |> list.fold(0, fn(sum, price) { sum + price })
}
`;
		const files = {'test/shop_test.gleam': helper('total')};
		expect(await find({...files, 'src/shop.gleam': helper('total')})).toEqual([]);
		expect(await find({...files, 'src/shop.gleam': `pub ${helper('total')}`})).toEqual([
			'exact function src/shop.gleam:1 test/shop_test.gleam:1',
		]);
	});

	test('but not whole helpers', async () => {
		const helper = `const order = (id: string, count: number) => ({
	id,
	count,
	placed: new Date(0),
	person: {name: 'Sam', email: 'sam@example.com'},
	items: [{id: 'a', price: 3, count}],
});
`;
		expect(await find({'src/a.test.ts': helper, 'src/b.test.ts': helper})).toEqual([
			'exact function src/a.test.ts:1 src/b.test.ts:1',
		]);
	});
});

describe('packages', () => {
	const code = `export const total = (basket) => {
	const prices = basket.items.map(item => item.price * item.count);
	const before = prices.reduce((sum, price) => sum + price, 0);
	return Math.round(before - (basket.code ? before * basket.code.off : 0));
};
`;
	const two = {
		'apps/shop/package.json': '{"name": "shop"}',
		'apps/till/package.json': '{"name": "till"}',
		'apps/shop/src/total.ts': code,
		'apps/till/src/total.ts': code,
	};

	test('that have nothing to do with each other may have the same code', async () => {
		expect(await find(two)).toEqual([]);
	});

	test('that have nothing to do with the rest do not hide them', async () => {
		const small = `export const initials = (name) =>
	name.split(/ +/).slice(0, 2).map(word => word.charAt(0).toUpperCase()).join('');
`;
		expect(
			await find({
				...two,
				'apps/shop/src/total.ts': small,
				'apps/till/src/total.ts': small,
				'apps/till/src/names.ts': small,
			}),
		).toEqual(['exact function apps/till/src/names.ts:1 apps/till/src/total.ts:1']);
	});

	test('that import from each other may not', async () => {
		expect(
			await find({
				...two,
				'apps/shop/src/rate.ts': 'export const rate = 20;',
				'apps/till/src/main.ts': "import {rate} from 'shop/rate';\nstart(rate);",
			}),
		).toEqual(['exact function apps/shop/src/total.ts:1 apps/till/src/total.ts:1']);
	});

	test('that import from the same one may not either, when there is enough of it', async () => {
		const shared = {
			...two,
			'packages/money/package.json': '{"name": "money"}',
			'packages/money/src/index.ts': 'export const rate = 20;',
			'apps/shop/src/main.ts': "import {rate} from 'money';\nstart(rate, 'shop');",
			'apps/till/src/main.ts': "import {rate} from 'money';\nstart(rate, 'till');",
		};
		expect(await find(shared)).toHaveLength(1);
	});

	describe('installed apart', () => {
		const hook = (from: string): string => `import {useEffect, useState} from '${from}';

export function useNow(every: number): number {
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), every);

		return () => clearInterval(timer);
	}, [every]);

	return now;
}
`;
		const files = (code: string): Files => ({
			'apps/shop/package.json': '{"name": "shop"}',
			'apps/till/package.json': '{"name": "till"}',
			'apps/shop/src/now.ts': code,
			'apps/till/src/now.ts': code,
			'apps/shop/src/rate.ts': 'export const rate = 20;',
			'apps/till/src/main.ts': "import {rate} from 'shop/rate';\nstart(rate);",
		});
		const locks = {'apps/shop/bun.lock': '', 'apps/till/bun.lock': ''};
		const both = ['exact function apps/shop/src/now.ts:3 apps/till/src/now.ts:3'];

		test('may each have what uses what they install', async () => {
			expect(await find({...files(hook('react')), ...locks})).toEqual([]);
		});

		test('may have the same when they install together', async () => {
			expect(await find({...files(hook('react')), 'bun.lock': ''})).toEqual(both);
			expect(await find(files(hook('react')))).toEqual(both);
		});

		test('may not each have what uses nothing they install', async () => {
			expect(await find({...files(hook('node:timers')), ...locks})).toEqual(both);
			expect(
				await find({
					...files(hook('./hooks')),
					...locks,
					'apps/shop/src/hooks.ts': 'export const useEffect = 1, useState = 2;',
					'apps/till/src/hooks.ts': 'export const useEffect = 1, useState = 2;',
				}),
			).toEqual(both);
		});

		test('may not each have the same components when there is plenty of them', async () => {
			const field = (name: string): string =>
				`<label className="field"><span className="name">{${name}.label}</span><input type="text" value={${name}.value} disabled={${name}.off} onChange={event => ${name}.change(event.target.value.trim())} /></label>`;
			const form = `export function Form({a, b, c}) {\n\treturn <form>${field('a')}${field('b')}${field('c')}</form>;\n}\n`;
			const {out} = await samey(
				folderWith({
					...files(hook('react')),
					...locks,
					'apps/shop/src/form.tsx': form,
					'apps/till/src/form.tsx': form,
				}),
				'list',
			);
			expect(out).toContain('Move Form to a package that apps/shop and apps/till can both import');
		});
	});
});

describe('files that stand alone', () => {
	const code = `export const total = (basket) => {
	const prices = basket.items.map(item => item.price * item.count);
	const before = prices.reduce((sum, price) => sum + price, 0);
	return Math.round(before - (basket.code ? before * basket.code.off : 0));
};
`;

	[
		'examples/a.ts',
		'test/fixtures/a.ts',
		'templates/shop/a.ts',
		'benchmarks/a.ts',
		'server/migrations/a.ts',
		'a.config.ts',
	].forEach(path =>
		test(`are left out: ${path}`, async () => {
			expect(await find({'src/a.ts': code, [path]: code})).toEqual([]);
		}),
	);

	test('are not everything with such a name', async () => {
		expect(await find({'src/a.ts': code, 'src/examples.ts': code})).toHaveLength(1);
		expect(await find({'src/a.ts': code, 'src/templates/a.ts': code})).toHaveLength(1);
	});
});

describe('generated files', () => {
	const code = `export const total = (basket) => {
	const prices = basket.items.map(item => item.price * item.count);
	const before = prices.reduce((sum, price) => sum + price, 0);
	return Math.round(before - (basket.code ? before * basket.code.off : 0));
};
`;

	test('are left out by their name', async () => {
		expect(await find({'src/a.ts': code, 'src/a.generated.ts': code, 'build/a.ts': code})).toEqual(
			[],
		);
	});

	[
		'// Code generated by a tool. DO NOT EDIT.',
		'/** @generated */',
		'// This file is auto-generated by a tool',
		'// This file was automatically generated.',
		'/**\n * Shop\n * DO NOT MODIFY - This file has been generated using a tool.\n */',
		'/* eslint-disable */\n// Generated by `make` from shop.yaml',
	].forEach(head =>
		test(`are left out by what they say: ${head}`, async () => {
			expect(await find({'src/a.ts': code, 'src/b.ts': `${head}\n${code}`})).toEqual([]);
		}),
	);

	[
		'// Totals for baskets, and for what is generated from them',
		'// The generated pages use this',
		'// Generated prices are kept elsewhere',
	].forEach(head =>
		test(`are not any that mention it: ${head}`, async () => {
			expect(await find({'src/a.ts': code, 'src/b.ts': `${head}\n${code}`})).toHaveLength(1);
		}),
	);

	test('but not for mentioning it', async () => {
		expect(
			await find({'src/a.ts': code, 'src/b.ts': `${code}const words = 'DO NOT EDIT';\n`}),
		).toHaveLength(1);
	});
});

describe('without git', () => {
	// As a small container is: the files are there, and git isn't.
	const listed = (root: string) => {
		const ran = Bun.spawnSync([process.execPath, join(import.meta.dir, '../src/cli.ts'), 'list'], {
			cwd: root,
			env: {...process.env, PATH: root},
		});
		return {code: ran.exitCode, err: ran.stderr.toString().trim()};
	};
	const files = {'src/a.ts': 'export const a = 1;\n'};

	test('a repository is not read', () => {
		expect(listed(repositoryWith(files))).toEqual({
			code: 2,
			err: "samey asks git which files there are, and there's no git here.",
		});
	});

	test('a folder of files is', () => {
		expect(listed(folderWith(files))).toEqual({code: 0, err: ''});
	});
});

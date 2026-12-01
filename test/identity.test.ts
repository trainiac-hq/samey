import {describe, expect, test} from 'bun:test';
import {find, type Files} from './support.ts';

describe('something from outside is the same whatever it is called', () => {
	const files = {
		'src/money.ts':
			'export const price = (pence: number) => pence * 100;\nexport default price;\nexport {price as amount};\n',
		'src/index.ts':
			"import {price} from './money';\nexport * from './money';\nexport {price as cost} from './money';\nexport {price as fee};\n",
		'tsconfig.json': '{"compilerOptions": {"paths": {"@/*": ["./src/*"]}}}',
	};
	const using = (name: string, call: string, from: string): string =>
		`${from}\nexport const ${name} = (items) => items.filter(item => item.ok).map(item => ${call}(item.pence, item.tax));\n`;

	[
		['another name', 'p', "import {price as p} from './money';"],
		['part of a module', 'm.price', "import * as m from './money';"],
		['a default', 'price', "import price from './money';"],
		['a default by another name', 'cost', "import cost from './money';"],
		['another export of it', 'amount', "import {amount} from './money';"],
		['by way of another module', 'price', "import {price} from './index';"],
		['by way of another module, by another name', 'cost', "import {cost} from './index';"],
		['exported by another module', 'fee', "import {fee} from './index';"],
		['another path', 'price', "import {price} from '@/money';"],
	].forEach(([what = '', call = '', from = '']) =>
		test(what, async () => {
			expect(
				await find({
					...files,
					'src/a.ts': using('a', 'price', "import {price} from './money';"),
					'src/b.ts': using('b', call, from),
				}),
			).toEqual(['exact function src/a.ts:2 src/b.ts:2']);
		}),
	);

	test('but not something else', async () => {
		expect(
			await find({
				...files,
				'src/money.ts': `${files['src/money.ts']}export const rate = (pence: number) => pence / 100;\n`,
				'src/a.ts': using('a', 'price', "import {price} from './money';"),
				'src/b.ts': using('b', 'price', "import {rate as price} from './money';"),
			}),
		).toEqual([]);
	});

	test('nor something of the same name from elsewhere', async () => {
		expect(
			await find({
				'src/a.ts': using('a', 'price', "import {price} from 'shop';"),
				'src/b.ts': using('b', 'price', "import {price} from 'till';"),
			}),
		).toEqual([]);
	});

	test('exports that go round in circles do no harm', async () => {
		expect(
			await find({
				'src/one.ts': "export * from './two';\nexport {a} from './two';\n",
				'src/two.ts': "export * from './one';\nexport {a} from './one';\n",
				'src/a.ts': using('a', 'x', "import {a as x} from './one';"),
				'src/b.ts': using('b', 'x', "import {a as x} from './two';"),
			}),
		).toEqual([]);
	});
});

describe('what each module has of its own', () => {
	const using = (name: string, made: string): string => `${made}
export function ${name}(listener: () => void) {
	listeners.add(listener);
	start(listener, {once: true, quietly: false});
	return () => {
		listeners.delete(listener);
		stop(listener);
	};
}
`;
	const both = (made: string): Promise<string[]> =>
		find({'src/a.ts': using('onSave', made), 'src/b.ts': using('onSave', made)});

	test('is different when it changes', async () => {
		expect(await both('const listeners = new Set<() => void>();')).toEqual([]);
		expect(await both('const listeners = {add: [], delete: []};')).toEqual([]);
		expect(await both('let listeners = none;')).toEqual([]);
	});

	const looking = (name: string, made: string): string => `${made}
export const ${name} = (code: string, places: number) => {
	const found = known.get(code) ?? known.get(code.toUpperCase());
	return found === undefined ? null : {...found, places, text: show(found, places)};
};
`;
	const lookingBoth = (made: string): Promise<string[]> =>
		find({'src/a.ts': looking('look', made), 'src/b.ts': looking('look', made)});

	test('is the same when it does not', async () => {
		const made = "const known = new Map([['gbp', '£'], ['eur', '€']]);";
		expect(await lookingBoth(made)).toEqual(['exact function src/a.ts:2 src/b.ts:2']);
	});

	test('is different when it could change by itself', async () => {
		expect(await lookingBoth("const known = new Store('known');")).toEqual([]);
		expect(await lookingBoth('const known = new Map();')).toEqual([]);
	});

	test('is different when something in it is set', async () => {
		const made =
			'const known = Object.create(shared);\nexport const teach = word => {\n\tknown.last = word;\n};';
		expect(await lookingBoth(made)).toEqual([]);
	});

	test('is not a copy itself', async () => {
		const made =
			"export const pool = new Pool({host: 'db', port: 5432, user: 'shop', most: 20, idle: 30_000, name: 'orders'});";
		const three = (text: string): Files => ({'src/a.ts': text, 'src/b.ts': text, 'src/c.ts': text});
		expect(await find(three(made))).toEqual([]);
		expect(await find(three(made.replace('new Pool', 'settings')))).toHaveLength(1);
	});
});

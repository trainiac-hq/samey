import {describe, expect, test} from 'bun:test';
import {find, folderWith, samey, type Files} from './support.ts';

const total = (name: string, before: string): string => `${before}${name} = (basket) => {
	const prices = basket.items.map(item => item.price * item.count);
	const sum = prices.reduce((sofar, price) => sofar + price, 0);
	return Math.round(sum - (basket.code ? sum * basket.code.off : 0));
};
`;

/** What samey says to do, and the imports that takes. */
const told = async (files: Files): Promise<string[]> => {
	const {out} = await samey(folderWith(files), 'list', '--json');
	const [first] = JSON.parse(out).findings;
	return [
		first.what,
		...first.copies.flatMap((copy: {import: string | null}) => copy.import ?? []),
	];
};

describe('every sort of file is read', () => {
	['b.js', 'b.mjs', 'b.cjs', 'b.jsx', 'b.ts', 'b.mts', 'b.cts', 'b.tsx'].forEach(name =>
		test(name, async () => {
			expect(
				await find({
					'src/a.ts': total('total', 'export const '),
					[`src/${name}`]: total('sum', 'const '),
				}),
			).toEqual([`exact function src/a.ts:1 src/${name}:1`]);
		}),
	);

	test('with JSX in it', async () => {
		const row = (name: string): string =>
			`export const ${name} = ({item, edit}) => (<Row onPress={() => edit(item.id)}><Icon name="pencil" size={12} /><Text>{item.name}</Text></Row>);\n`;
		expect(await find({'src/a.js': row('A'), 'src/b.jsx': row('B')})).toHaveLength(1);
	});

	test('that stops early', async () => {
		const early = `if (process.env.CI) return;\n${total('total', 'const ')}`;
		expect(await find({'src/a.js': early, 'src/b.cjs': early})).toHaveLength(1);
	});
});

describe('require', () => {
	const files = {
		'src/money.js':
			'const price = pence => pence * 100;\nmodule.exports = {price, amount: price};\n',
	};
	const using = (name: string, call: string, from: string): string =>
		`${from}\nexports.${name} = (items) => items.filter(item => item.ok).map(item => ${call}(item.pence, item.tax));\n`;

	[
		['taken apart', 'price', "const {price} = require('./money');"],
		['taken apart by another name', 'p', "const {price: p} = require('./money');"],
		['whole', 'money.price', "const money = require('./money');"],
		['one thing', 'price', "const price = require('./money').price;"],
		['another name for it', 'amount', "const {amount} = require('./money.js');"],
		['an import', 'price', "import {price} from './money.js';"],
	].forEach(([what = '', call = '', from = '']) =>
		test(`is an import: ${what}`, async () => {
			expect(
				await find({
					...files,
					'src/a.js': using('a', 'price', "const {price} = require('./money');"),
					'src/b.js': using('b', call, from),
				}),
			).toEqual(['exact function src/a.js:2 src/b.js:2']);
		}),
	);

	test('is not a copy of itself', async () => {
		const requires = Array.from(
			{length: 12},
			(_each, index) => `const {a${index}, b${index}, c${index}} = require('./m${index}');`,
		).join('\n');
		expect(await find({'src/a.js': requires, 'src/b.js': requires})).toEqual([]);
	});
});

describe('module.exports', () => {
	test('names things', async () => {
		expect(
			await told({
				'src/total.js': `${total('total', 'const ')}module.exports = {total};\n`,
				'src/page.js': "const {total} = require('./total');\nshow(total(basket));\n",
				'src/b.js': `${total('sum', 'const ')}module.exports.sum = sum;\n`,
			}),
		).toEqual([
			'Import it in the other and delete that one.',
			"const {total} = require('./total')",
		]);
	});

	test('can be one thing', async () => {
		expect(
			await told({
				'src/total.js': `${total('total', 'const ')}module.exports = total;\n`,
				'src/page.js': "const total = require('./total');\nshow(total(basket));\n",
				'src/b.js': `const a = require('./a');\n${total('sum', 'const ')}`,
			}),
		).toEqual(['Import it in the other and delete that one.', "const total = require('./total')"]);
	});

	test('is how a file that requires things gets more', async () => {
		const page = "const code = `\nexport const one = 1;\n`;\nconst fs = require('node:fs');\n";
		expect(
			(
				await told({
					'src/total.js': total('total', 'exports.'),
					'src/b.js': page + total('sum', 'const '),
				})
			).at(-1),
		).toBe("const {total} = require('./total')");
	});

	test('is how a file that gets nothing would, if those around it do', async () => {
		const around = {
			'src/total.ts': total('total', 'export const '),
			'src/use.ts': "import {total} from './total';\nshow(total(basket));\n",
			'src/b.js': total('sum', 'const '),
		};
		const other = "const a = require('./total');\nshow(a);\n";
		expect((await told({...around, 'src/c.js': other})).at(-1)).toBe(
			"const {total} = require('./total')",
		);
		expect((await told(around)).at(-1)).toBe("import {total} from './total'");
	});

	test('can be made there', async () => {
		const made = `module.exports = {
	total(basket) {
		const prices = basket.items.map(item => item.price * item.count);
		const sum = prices.reduce((sofar, price) => sofar + price, 0);
		return Math.round(sum - (basket.code ? sum * basket.code.off : 0));
	},
	rate: 20,
};
`;
		expect(await find({'src/a.js': made, 'src/b.js': total('sum', 'exports.')})).toEqual([
			'exact function src/a.js:2 src/b.js:1',
		]);
	});

	test('is not a copy for having the same names', async () => {
		const exports = `module.exports = {one, two, three, four, five, six, seven, eight, nine, ten, eleven, twelve};\n`;
		expect(await find({'src/a.js': exports, 'src/b.js': exports})).toEqual([]);
	});
});

describe('what nobody wrote', () => {
	test('is not read', async () => {
		const line = total('total', 'const ').replaceAll('\n', '').repeat(40);
		expect(await find({'src/a.js': line, 'src/b.js': line})).toEqual([]);
		const code = total('total', 'const ');
		expect(await find({'src/a.js': code, 'src/a.min.js': code, 'src/a.bundle.js': code})).toEqual(
			[],
		);
	});
});

describe('what cannot be read', () => {
	test('says so', async () => {
		const {err, code} = await samey(folderWith({'src/a.js': 'const f = (a: number) => a;\n'}));
		expect(code).toBe(2);
		expect(err).toContain("Couldn't parse src/a.js: ");
		expect(err).toContain(
			`If samey isn't meant to read it, add it to "ignore" in samey.config.json.`,
		);
	});

	test('is not listed for ever', async () => {
		const files = Object.fromEntries(
			Array.from({length: 25}, (_each, index) => [`src/${index}.js`, 'const = ;\n']),
		);
		const {err} = await samey(folderWith(files));
		expect(err.split('\n')).toHaveLength(12);
		expect(err).toContain('\nand 15 more\n');
	});

	test('is left out when it says it is in Flow', async () => {
		const flow = `/**\n * Totals\n *\n * @flow strict\n */\n${total('total', 'export const ').replace('basket', 'basket: {items: Item[]}')}`;
		expect(await find({'src/a.js': flow, 'src/b.js': flow})).toEqual([]);
	});
});

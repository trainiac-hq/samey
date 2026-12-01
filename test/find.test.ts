import {describe, expect, test} from 'bun:test';
import {folderWith, samey, sameyWith} from './support.ts';

const files = {
	'src/money.ts': `export const total = (basket: Basket) => {
	const prices = basket.items.map(item => item.price * item.count);
	const before = prices.reduce((sum, price) => sum + price, 0);
	return Math.round(before - (basket.code ? before * basket.code.off : 0));
};

export const pounds = (pence: number) => '£' + (pence / 100).toFixed(2);
`,
	'src/page.ts': `export const render = (basket: Basket) => {
	const prices = basket.items.map(each => each.price * each.count);
	const before = prices.reduce((sum, price) => sum + price, 0);
	const whole = Math.round(before - (basket.code ? before * basket.code.off : 1));
	return show(whole);
};

export const euros = (cents: number) => '€' + (cents / 100).toFixed(2);
`,
	'src/clock.gleam': `import gleam/int
import gleam/string

pub fn two_digits(n: Int) -> String {
  string.pad_start(int.to_string(n), 2, "0")
}
`,
};

describe('at a line', () => {
	test('what is the same there', async () => {
		const root = folderWith(files);
		const {out, code} = await samey(root, 'find', 'src/page.ts:3');
		expect(code).toBe(0);
		expect(out).toContain('src/money.ts:2  in total');
		expect(out).toContain('(the same as lines 2 to 3 but for the names of locals)');
	});

	test('what is nearly the same', async () => {
		const root = folderWith(files);
		const {out} = await samey(root, 'find', 'src/page.ts:1');
		expect(out).toMatch(
			/src\/money\.ts:1 {2}total {2}\(\d+% like lines 1 to 6; import {total} from '\.\/money'\)/,
		);
	});

	test('nothing', async () => {
		const root = folderWith(files);
		expect((await samey(root, 'find', 'src/clock.gleam:4')).out).toBe('Nothing like it.');
	});

	test('no line', async () => {
		const root = folderWith(files);
		expect((await samey(root, 'find', 'src/page.ts')).code).toBe(2);
	});

	test('no such file', async () => {
		const root = folderWith(files);
		expect((await samey(root, 'find', 'src/nothing.ts:1')).err).toContain('There is no');
	});
});

describe('some code', () => {
	test('in TypeScript', async () => {
		const root = folderWith(files);
		const draft = "const inPounds = (p: number) => { return '£' + (p / 100).toFixed(2); }";
		const {out} = await sameyWith(root, draft, 'find', '-', '--as', 'src/new.ts');
		expect(out).toContain(
			"src/money.ts:7  pounds  (the same as line 1 but for the names of locals; import {pounds} from './money')",
		);
	});

	test('in a folder that is not there yet', async () => {
		const root = folderWith(files);
		const draft = "const inPounds = (p: number) => '£' + (p / 100).toFixed(2);";
		const {out} = await sameyWith(root, draft, 'find', '-', '--as', 'src/pages/new/till.ts');
		expect(out).toContain("import {pounds} from '../../money'");
	});

	test('that is like something private', async () => {
		const root = folderWith({'src/a.ts': files['src/money.ts'].replaceAll('export ', '')});
		const draft = "const inPounds = (p: number) => '£' + (p / 100).toFixed(2);";
		const {out} = await sameyWith(root, draft, 'find', '-', '--as', 'src/b.ts');
		expect(out).toContain("but for the names of locals; it isn't exported)");
	});

	test('in Gleam, without its imports', async () => {
		const root = folderWith({...files, 'gleam.toml': 'name = "shop"'});
		const draft = 'fn pad(x: Int) {\n  int.to_string(x) |> string.pad_start(2, "0")\n}';
		const {out} = await sameyWith(root, draft, 'find', '-', '--as', 'src/shop/pad.gleam');
		expect(out).toBe(
			'src/clock.gleam:4  two_digits  (the same as lines 1 to 3 but for the names of locals; import clock, then clock.two_digits)',
		);
	});

	test('in Gleam, without saying so', async () => {
		const root = folderWith(files);
		const draft =
			'import gleam/int\nimport gleam/string\nfn pad(x: Int) -> String {\n  int.to_string(x) |> string.pad_start(2, "0")\n}';
		const {out} = await sameyWith(root, draft, 'find', '-');
		expect(out).toContain('src/clock.gleam:4  two_digits  (the same');
	});

	test('that is only some lines', async () => {
		const root = folderWith(files);
		const draft = `const prices = order.items.map(x => x.price * x.count);
const before = prices.reduce((sum, price) => sum + price, 0);`;
		const {out} = await sameyWith(root, draft, 'find', '-');
		expect(out).toContain('src/money.ts:2  in total');
		expect(out).toContain('src/page.ts:2  in render');
	});

	test('that cannot be parsed', async () => {
		const root = folderWith(files);
		const {err, code} = await sameyWith(root, 'const = ;', 'find', '-');
		expect(code).toBe(2);
		expect(err).toContain("Couldn't parse it");
	});

	test('in JSON', async () => {
		const root = folderWith(files);
		const draft = "const inPounds = (p: number) => '£' + (p / 100).toFixed(2);";
		const {out} = await sameyWith(root, draft, 'find', '-', '--json');
		const [match] = JSON.parse(out).matches;
		expect(match).toMatchObject({path: 'src/money.ts', line: 7, name: 'pounds', how: 'renamed'});
	});
});

import {describe, expect, test} from 'bun:test';
import {folderWith, samey, total, type Files} from './support.ts';

const two = {'src/a.ts': total('total'), 'old/b.ts': total('sum')};

const withConfig = (config: unknown, files: Files = two): string =>
	folderWith({...files, 'samey.config.json': JSON.stringify(config)});

describe('what to leave out', () => {
	test('a folder', async () => {
		expect((await samey(withConfig({ignore: ['old']}))).code).toBe(0);
	});

	test('a glob', async () => {
		expect((await samey(withConfig({ignore: ['**/b.ts']}))).code).toBe(0);
	});
});

test('how much there has to be to save', async () => {
	expect((await samey(withConfig({saving: 500}))).code).toBe(0);
});

describe('exceptions', () => {
	const reason = 'the old folder is frozen until it goes';

	test('with a reason', async () => {
		const {code} = await samey(
			withConfig({exceptions: [{copies: ['src/a.ts', 'old/**'], reason}]}),
		);
		expect(code).toBe(0);
	});

	test('for one thing in a file', async () => {
		const copies = ['src/a.ts#total', 'old/b.ts#sum'];
		expect((await samey(withConfig({exceptions: [{copies, reason}]}))).code).toBe(0);
		const other = ['src/a.ts#total', 'old/b.ts#other'];
		expect((await samey(withConfig({exceptions: [{copies: other, reason}]}))).code).toBe(1);
	});

	test('do not cover copies anywhere else', async () => {
		const files = {...two, 'src/c.ts': total('whole')};
		const {out, code} = await samey(
			withConfig({exceptions: [{copies: ['src/a.ts', 'old/**'], reason}]}, files),
		);
		expect(code).toBe(1);
		expect(out).toContain('3 copies');
	});

	test('without a reason are wrong', async () => {
		const {err, code} = await samey(
			withConfig({exceptions: [{copies: ['src/a.ts', 'old/**'], reason: 'ok'}]}),
		);
		expect(code).toBe(2);
		expect(err).toContain('reason should say why');
	});

	test('that cover nothing are wrong', async () => {
		const exceptions = [
			{copies: ['src/a.ts', 'old/**'], reason},
			{copies: ['src/gone.ts', 'old/**'], reason},
		];
		const {out, code} = await samey(withConfig({exceptions}));
		expect(code).toBe(1);
		expect(out).toContain('covers nothing any more, so delete it: src/gone.ts, old/**');
	});
});

describe('a config that is wrong', () => {
	const cases: ReadonlyArray<readonly [what: string, config: unknown, why: string]> = [
		['a key that is not one', {ignored: []}, 'has "ignored"'],
		['a list that is not one', {ignore: 'old'}, 'ignore should be a list'],
		['something in a list', {ignore: [1]}, 'ignore[0] should be a string'],
		['a number', {saving: 'lots'}, 'saving should be a number'],
		[
			'an exception with no copies',
			{exceptions: [{copies: [], reason: 'because it is so'}]},
			'copies should say',
		],
		['not an object', [], 'should be an object'],
	];

	cases.forEach(([what, config, why]) =>
		test(what, async () => {
			const {err, code} = await samey(withConfig(config));
			expect(code).toBe(2);
			expect(err).toContain(why);
		}),
	);

	test('not JSON', async () => {
		const {err, code} = await samey(folderWith({...two, 'samey.config.json': '{nope'}));
		expect(code).toBe(2);
		expect(err).toContain('samey.config.json');
	});
});

test('a file that cannot be parsed', async () => {
	const {err, code} = await samey(folderWith({...two, 'src/c.ts': 'const = ;'}));
	expect(code).toBe(2);
	expect(err).toContain("Couldn't parse src/c.ts");
});

test('an option that is not one', async () => {
	const {err, code} = await samey(folderWith({}), '--nonsense');
	expect(code).toBe(2);
	expect(err).toContain('--nonsense');
});

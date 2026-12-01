import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, test} from 'bun:test';
import {commit, folderWith, names, repositoryWith, samey, total, writeInto} from './support.ts';

const baselineOf = (root: string): {known: {id: string; copies: string[]}[]} =>
	JSON.parse(readFileSync(join(root, 'samey.baseline.json'), 'utf8'));

describe('with no baseline', () => {
	test('everything is new', async () => {
		const root = folderWith({'src/a.ts': total('total'), 'src/b.ts': total('sum')});
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain('The same function: 2 copies of 6 lines');
	});

	test('nothing is nothing', async () => {
		const root = folderWith({'src/a.ts': total('total')});
		const {out, code} = await samey(root);
		expect(code).toBe(0);
		expect(out).toContain('Nothing new');
	});

	test('accepting writes one', async () => {
		const root = folderWith({'src/a.ts': total('total'), 'src/b.ts': total('sum')});
		expect((await samey(root, 'accept')).code).toBe(0);
		expect(baselineOf(root).known.map(known => known.copies)).toEqual([
			['src/a.ts#total', 'src/b.ts#sum'],
		]);
		const {out, code} = await samey(root);
		expect(code).toBe(0);
		expect(out).toContain('Nothing new, 1 known already');
	});

	test('pruning does not', async () => {
		const root = folderWith({'src/a.ts': total('total')});
		await samey(root, 'accept', '--prune');
		expect(existsSync(join(root, 'samey.baseline.json'))).toBe(false);
	});
});

describe('with a baseline', () => {
	const accepted = async (): Promise<string> => {
		const root = folderWith({'src/a.ts': total('total'), 'src/b.ts': total('sum')});
		await samey(root, 'accept');
		return root;
	};

	test('it cannot be added to', async () => {
		const root = await accepted();
		writeInto(root, {'src/c.ts': names('one'), 'src/d.ts': names('two')});
		const before = baselineOf(root);
		expect((await samey(root, 'accept')).code).toBe(2);
		expect(baselineOf(root)).toEqual(before);
		await samey(root, 'accept', '--prune');
		expect(baselineOf(root)).toEqual(before);
	});

	test('a new finding fails', async () => {
		const root = await accepted();
		writeInto(root, {'src/c.ts': names('one'), 'src/d.ts': names('two')});
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain('src/c.ts:1');
		expect(out).not.toContain('src/a.ts');
		expect(out).toContain('1 thing to merge, 1 known already');
	});

	test('one more copy of something known fails and says which is new', async () => {
		const root = await accepted();
		writeInto(root, {'src/c.ts': total('whole')});
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain('3 copies');
		expect(out).toContain("src/c.ts:1  whole  (new; import {total} from './a')");
		expect(out).toContain('Import it and delete the new one.');
	});

	test('moving the lines does not', async () => {
		const root = await accepted();
		writeInto(root, {'src/b.ts': `// Adds up.\n\n${total('sum')}`});
		expect((await samey(root)).code).toBe(0);
	});

	test('nor does changing both the same way, but for the id', async () => {
		const root = await accepted();
		const change = (text: string): string => text.replace('Math.round', 'Math.floor');
		writeInto(root, {'src/a.ts': change(total('total')), 'src/b.ts': change(total('sum'))});
		const {out, code} = await samey(root);
		// It's the same two places and no bigger, so it isn't new, but the baseline is behind.
		expect(out).not.toContain('to merge');
		expect(out).toContain("These were all changed in the same way, so they're still copies");
		expect(out).toContain('samey accept --prune');
		expect(code).toBe(1);
		expect((await samey(root, 'accept', '--prune')).code).toBe(0);
		expect((await samey(root)).code).toBe(0);
	});

	test('adding the same to both is the time to merge them', async () => {
		const root = await accepted();
		const before = baselineOf(root);
		const add = (text: string): string => text.replace('\treturn', "\tlog('total');\n\treturn");
		writeInto(root, {'src/a.ts': add(total('total')), 'src/b.ts': add(total('sum'))});
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain('src/a.ts:1  total');
		expect(out).toContain('It was accepted when it was smaller.');
		expect(out).toContain('1 thing to merge');
		expect(out).not.toContain("aren't copies any more");
		expect(out).not.toContain('samey accept --prune');

		// Pruning doesn't forget what they were, so that undoing it is allowed.
		await samey(root, 'accept', '--prune');
		expect(baselineOf(root)).toEqual(before);
		writeInto(root, {'src/a.ts': total('total'), 'src/b.ts': total('sum')});
		expect((await samey(root)).code).toBe(0);

		writeInto(root, {'src/b.ts': "export {total as sum} from './a';\n"});
		await samey(root, 'accept', '--prune');
		expect(baselineOf(root).known).toEqual([]);
	});

	test('adding the same to both, and to one more, says which is new', async () => {
		const root = await accepted();
		const add = (text: string): string => text.replace('\treturn', "\tlog('total');\n\treturn");
		writeInto(root, {
			'src/a.ts': add(total('total')),
			'src/b.ts': add(total('sum')),
			'src/c.ts': add(total('whole')),
		});
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain("src/c.ts:1  whole  (new; import {total} from './a')");
		expect(out).not.toContain("aren't copies any more");
	});

	test('fixing one means it has to go', async () => {
		const root = await accepted();
		writeInto(root, {'src/b.ts': "export {total as sum} from './a';\n"});
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain("These aren't copies any more");
		expect(out).toContain('samey accept --prune');
		expect((await samey(root, 'accept', '--prune')).out).toContain('had 1 and now has 0');
		expect((await samey(root)).code).toBe(0);
	});

	test('changing one of two says so, and what is left is not new', async () => {
		const root = folderWith({
			'src/a.ts': total('total').replace('};\n', '};\n'),
			'src/b.ts': total('sum'),
		});
		const more = (text: string): string =>
			text.replace(
				'\treturn',
				"\tlog('total', before, discount, basket.id, prices.length);\n\treturn",
			);
		writeInto(root, {'src/a.ts': more(total('total')), 'src/b.ts': more(total('sum'))});
		await samey(root, 'accept');
		writeInto(root, {'src/b.ts': more(total('sum')).replace('Math.round', 'Math.floor')});
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain('These were the same and now only part of them is');
		expect(out).not.toContain('to merge');
		expect((await samey(root, 'accept', '--prune')).code).toBe(0);
		expect((await samey(root)).code).toBe(0);
	});

	test('fewer copies than there were', async () => {
		const root = folderWith({
			'src/a.ts': total('total'),
			'src/b.ts': total('sum'),
			'src/c.ts': total('whole'),
		});
		await samey(root, 'accept');
		rmSync(join(root, 'src/c.ts'));
		const {out, code} = await samey(root);
		expect(code).toBe(1);
		expect(out).toContain('There are fewer copies of this than there were');
		await samey(root, 'accept', '--prune');
		expect(baselineOf(root).known.map(known => known.copies)).toEqual([
			['src/a.ts#total', 'src/b.ts#sum'],
		]);
		// And now it can't come back.
		writeInto(root, {'src/c.ts': total('whole')});
		expect((await samey(root)).code).toBe(1);
	});

	test('a copy that moves to another file is not new', async () => {
		const root = await accepted();
		rmSync(join(root, 'src/b.ts'));
		writeInto(root, {'src/moved/b.ts': total('sum')});
		expect((await samey(root)).code).toBe(0);
	});

	test('pruning keeps what has grown as it was', async () => {
		const root = await accepted();
		writeInto(root, {'src/c.ts': total('whole')});
		const before = baselineOf(root);
		await samey(root, 'accept', '--prune');
		expect(baselineOf(root)).toEqual(before);
	});

	test('one that is not like this says so', async () => {
		const root = folderWith({'samey.baseline.json': '{"format": 99, "known": []}'});
		const {err, code} = await samey(root);
		expect(code).toBe(2);
		expect(err).toBe(
			`samey.baseline.json: "format" isn't 1, so it isn't from a samey like this one`,
		);
	});
});

describe('a baseline that is committed', () => {
	const committed = async (): Promise<string> => {
		const root = repositoryWith({'src/a.ts': total('total'), 'src/b.ts': total('sum')});
		await samey(root, 'accept');
		commit(root);
		writeInto(root, {'src/c.ts': names('one'), 'src/d.ts': names('two')});
		return root;
	};

	test('cannot be deleted and made again', async () => {
		const root = await committed();
		rmSync(join(root, 'samey.baseline.json'));
		const {err, code} = await samey(root, 'accept');
		expect(code).toBe(2);
		expect(err).toContain('git checkout HEAD -- samey.baseline.json');
	});

	test('cannot be added to by hand', async () => {
		const root = await committed();
		const path = join(root, 'samey.baseline.json');
		const before = readFileSync(path, 'utf8');
		const {out} = await samey(root, '--json');
		const [{id}] = JSON.parse(out).new;
		writeFileSync(
			path,
			before.replace(
				'"known": [',
				`"known": [\n{"id": "${id}", "size": 99, "copies": ["src/c.ts#one", "src/d.ts#two"]},`,
			),
		);
		const told = await samey(root);
		expect(told.code).toBe(1);
		expect(told.out).toContain(`${id}  This has been added to samey.baseline.json`);
		expect(told.out).toContain('samey.baseline.json only ever shrinks.');
	});

	test('can have less in it', async () => {
		const root = await committed();
		rmSync(join(root, 'src/b.ts'));
		rmSync(join(root, 'src/d.ts'));
		await samey(root, 'accept', '--prune');
		expect(await samey(root)).toMatchObject({code: 0});
	});

	test('is made again by another samey', async () => {
		const root = await committed();
		const path = join(root, 'samey.baseline.json');
		writeFileSync(path, readFileSync(path, 'utf8').replace(/"samey": "[^"]*"/, '"samey": "0.0.1"'));
		commit(root);
		const {out, code} = await samey(root, 'accept');
		expect(code).toBe(0);
		expect(out).toContain('was made by samey 0.0.1');
		expect(out).toContain('It had 1 and now has 2.');
		expect(await samey(root)).toMatchObject({code: 0});
	});
});

test('the baseline has a line for each', async () => {
	const root = folderWith({
		'src/a.ts': total('total') + names('one'),
		'src/b.ts': total('sum') + names('two'),
	});
	await samey(root, 'accept');
	const lines = readFileSync(join(root, 'samey.baseline.json'), 'utf8').trim().split('\n');
	expect(lines).toHaveLength(8);
	expect(lines.filter(line => line.includes('"id"'))).toHaveLength(2);
});

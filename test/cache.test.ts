import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {beforeEach, describe, expect, test} from 'bun:test';
import {readCache, writeCache} from '../src/cache.ts';
import {DEFAULTS} from '../src/config.ts';
import {findAll, readProject} from '../src/samey.ts';
import {parseFile} from '../src/worker.ts';
import {
	briefly,
	folderWith,
	repositoryWith,
	samey,
	total,
	worktreeOf,
	writeInto,
} from './support.ts';

const files = {
	'src/a.ts': total('total'),
	'src/b.ts': total('sum', 'each'),
	'src/c.gleam': 'pub fn c(a) {\n  a\n}\n',
	'src/d.generated.ts': total('made'),
	'src/e.ts': `// @generated\n${total('made')}`,
};

const read = async (root: string) => {
	const project = await readProject(root, DEFAULTS);
	project.keep();
	return {parsed: project.parsed, found: briefly(findAll(project, DEFAULTS))};
};

describe('what was parsed before', () => {
	beforeEach(() => {
		process.env['SAMEY_CACHE'] = mkdtempSync(join(tmpdir(), 'samey-cache-'));
	});

	const found = ['renamed function src/a.ts:1 src/b.ts:1'];

	test('is not parsed again', async () => {
		const root = folderWith(files);
		expect(await read(root)).toEqual({parsed: 4, found});
		expect(await read(root)).toEqual({parsed: 0, found});
	});

	test('is when it changes', async () => {
		const root = folderWith(files);
		await read(root);
		writeInto(root, {'src/b.ts': total('sum', 'each').replace('round', 'floor')});
		expect(await read(root)).toEqual({parsed: 1, found: []});
	});

	test('is not when it was only touched', async () => {
		const root = folderWith(files);
		await read(root);
		writeFileSync(join(root, 'src/a.ts'), total('total'));
		expect(await read(root)).toEqual({parsed: 0, found});
	});

	test('is there for other worktrees', async () => {
		const root = repositoryWith(files);
		await read(root);
		const other = worktreeOf(root);
		expect(await read(other)).toEqual({parsed: 0, found});
		expect(await read(root)).toEqual({parsed: 0, found});
	});

	test('is not looked for when the file goes', async () => {
		const root = folderWith(files);
		await read(root);
		rmSync(join(root, 'src/b.ts'));
		expect(await read(root)).toEqual({parsed: 0, found: []});
	});

	test('is still there when the file comes back', async () => {
		const root = folderWith(files);
		await read(root);
		rmSync(join(root, 'src/b.ts'));
		await read(root);
		writeInto(root, {'src/b.ts': total('sum', 'each')});
		expect(await read(root)).toEqual({parsed: 0, found});
	});

	test('does no harm when it is nonsense', async () => {
		const root = folderWith(files);
		await read(root);
		const folder = process.env['SAMEY_CACHE'] ?? '';
		readdirSync(folder).forEach(name => writeFileSync(join(folder, name), 'nonsense'));
		expect(await read(root)).toEqual({parsed: 4, found});
		readdirSync(folder).forEach(name => writeFileSync(join(folder, name), ''));
		expect(await read(root)).toEqual({parsed: 4, found});
	});

	test.each([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99])(
		'does no harm when it is damaged %d of the way through',
		async where => {
			const root = repositoryWith(files);
			const first = await samey(root, 'list', '--json');
			const folder = process.env['SAMEY_CACHE'] ?? '';
			readdirSync(folder).forEach(name => {
				const bytes = readFileSync(join(folder, name));
				bytes
					.subarray(Math.floor(bytes.length * where))
					.subarray(0, 64)
					.fill('ll,"');
				writeFileSync(join(folder, name), bytes);
			});
			expect(await samey(root, 'list', '--json')).toEqual(first);
		},
	);

	test('is as it was kept, or is not there', async () => {
		const root = folderWith(files);
		const kept = Object.keys(files).map(path => parseFile(root, path).kept);
		const path = join(process.env['SAMEY_CACHE'] ?? '', 'all.pack');
		writeCache(path, kept);
		expect(readCache(path)).toEqual(kept);

		const whole = readFileSync(path);
		const isRightAs = (bytes: Uint8Array): boolean => {
			writeFileSync(path, bytes);
			return readCache(path).every(each => kept.some(one => Bun.deepEquals(one, each)));
		};
		const everywhere = [...whole.keys()];
		const changedAt = (at: number): Uint8Array =>
			whole.map((byte, each) => (each === at ? byte ^ 1 : byte));
		expect(everywhere.filter(at => !isRightAs(changedAt(at)))).toEqual([]);
		expect(everywhere.filter(at => !isRightAs(whole.subarray(0, at)))).toEqual([]);
	});

	test('is parsed again when nothing can be kept', async () => {
		const root = folderWith(files);
		const file = join(root, 'src/c.gleam');
		process.env['SAMEY_CACHE'] = file;
		expect(await read(root)).toEqual({parsed: 4, found});
		expect(await read(root)).toEqual({parsed: 4, found});
		process.env['SAMEY_CACHE'] = join(file, 'in it');
		expect(await read(root)).toEqual({parsed: 4, found});
		expect(statSync(file).isFile()).toBe(true);
	});

	test('says the same about what is wrong', async () => {
		const root = folderWith({...files, 'src/f.ts': 'const = ;'});
		const first = await samey(root);
		expect(first.code).toBe(2);
		expect(await samey(root)).toEqual(first);
	});
});

test('a lot is parsed by others', async () => {
	process.env['SAMEY_CACHE'] = mkdtempSync(join(tmpdir(), 'samey-cache-'));
	const many = Object.fromEntries(
		Array.from({length: 1500}, (_each, index) => [
			`src/m${index}.ts`,
			`${total(`t${index}`, 'x').replace('price, 0)', `price, ${index})`)}\nexport const n${index} = ${index};\n`,
		]),
	);
	const root = folderWith({
		...many,
		'src/last.ts': total('last', 'x').replace('price, 0)', 'price, 7)'),
	});
	const {parsed, found} = await read(root);
	expect(parsed).toBe(1501);
	expect(found).toContain('exact function src/last.ts:1 src/m7.ts:1');
	expect(existsSync(process.env['SAMEY_CACHE'] ?? '')).toBe(true);
});

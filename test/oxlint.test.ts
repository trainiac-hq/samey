import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import plugin, {copies} from '../oxlint.js';
import {commit, repositoryWith, samey, writeInto} from './support.ts';

const total = (name: string): string => `export const ${name} = (basket) => {
	const prices = basket.items.map(item => item.price * item.count);
	const before = prices.reduce((sum, price) => sum + price, 0);
	return Math.round(before - (basket.code ? before * basket.code.off : 0));
};
`;

/** What the rule says about a file that's open with some text in it. */
const open = (
	root: string,
	path: string,
	text = readFileSync(join(root, path), 'utf8'),
): string[] => {
	const said: string[] = [];
	copies
		.create({
			cwd: root,
			filename: join(root, path),
			sourceCode: {text},
			report: ({message, loc}) => said.push(`${loc.start.line}: ${message}`),
		})
		.Program();
	return said;
};

describe('in an editor', () => {
	test('what has just been written says where else it is', () => {
		const root = repositoryWith({'src/total.ts': total('total')});
		expect(open(root, 'src/total.ts')).toEqual([]);

		writeInto(root, {'src/sum.ts': total('sum')});
		expect(open(root, 'src/sum.ts')).toEqual([
			"1: The same code is at src/total.ts:1. Instead: import {total} from './total'",
		]);
	});

	test('a file that has changed is looked at again', () => {
		const root = repositoryWith({
			'src/total.ts': total('total'),
			'src/sum.ts': `import {a} from './a.ts';\n`,
		});
		expect(open(root, 'src/sum.ts')).toEqual([]);

		writeInto(root, {'src/sum.ts': `import {a} from './a.ts';\n\n${total('sum')}`});
		expect(open(root, 'src/sum.ts')).toEqual([
			"3: The same code is at src/total.ts:1. Instead: import {total} from './total.ts'",
		]);
		expect(open(root, 'src/total.ts')).toEqual([
			'1: The same code is at src/sum.ts:3. Import it and delete the new one.',
		]);
	});

	test('a file with changes that are not saved is left alone', () => {
		const root = repositoryWith({'src/total.ts': total('total'), 'src/sum.ts': total('sum')});
		expect(open(root, 'src/sum.ts', 'const a = 1;')).toEqual([]);
		expect(open(root, 'src/sum.ts')).toHaveLength(1);
	});

	test('what was there already is left alone', async () => {
		const root = repositoryWith({'src/total.ts': total('total'), 'src/sum.ts': total('sum')});
		await samey(root, 'accept');
		commit(root);
		expect(open(root, 'src/sum.ts')).toEqual([]);
	});
});

test('it says nothing when everything is linted', () => {
	expect(plugin.rules.copies.create()).toEqual({});
});

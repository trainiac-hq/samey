import {join} from 'node:path';
import {describe, expect, test} from 'bun:test';
import {parseDiff} from '../src/repository.ts';
import {branch, commit, names, repositoryWith, samey, total, writeInto} from './support.ts';

describe('since a ref', () => {
	const old = {'src/a.ts': total('total'), 'src/b.ts': total('sum'), 'src/c.ts': names('one')};

	test('only what changed, against everything', async () => {
		const root = repositoryWith(old);
		branch(root, 'mine');
		writeInto(root, {'src/d.ts': names('two')});
		commit(root);
		const {out, code} = await samey(root, '--since', 'main');
		expect(code).toBe(1);
		expect(out).toContain('src/c.ts:1  one  (keep this one');
		expect(out).toContain('src/d.ts:1  two');
		expect(out).not.toContain('src/a.ts');
	});

	test('what is not committed yet counts', async () => {
		const root = repositoryWith(old);
		writeInto(root, {'src/d.ts': names('two')});
		expect((await samey(root, '--since', 'main')).code).toBe(1);
	});

	test('what changed elsewhere does not', async () => {
		const root = repositoryWith(old);
		branch(root, 'mine');
		writeInto(root, {'src/d.ts': 'export const d = 1;\n'});
		commit(root);
		expect((await samey(root, '--since', 'main')).code).toBe(0);
	});

	test('a ref that is not there', async () => {
		const root = repositoryWith(old);
		const {err, code} = await samey(root, '--since', 'nowhere');
		expect(code).toBe(2);
		expect(err).toContain('nowhere');
	});
});

test('the copy that was there first is the one to keep', async () => {
	const root = repositoryWith({'src/z.ts': total('total').replace('export ', '')});
	writeInto(root, {'src/a.ts': total('sum').replace('export ', '')});
	const {out} = await samey(root);
	expect(out).toContain('src/z.ts:1  total  (keep this one: it was there first)');
	expect(out).toContain("src/a.ts:1  sum  (new; import {total} from './z')");
	expect(out).toContain('Export total. Import it and delete the new one.');
});

test('only some paths', async () => {
	const root = repositoryWith({
		'src/a.ts': total('total'),
		'src/b.ts': total('sum'),
		'lib/c.ts': names('one'),
		'lib/d.ts': names('two'),
	});
	const {out} = await samey(root, 'lib');
	expect(out).toContain('lib/c.ts');
	expect(out).not.toContain('src/a.ts');
	expect((await samey(root, 'check', 'src/a.ts')).out).not.toContain('lib/c.ts');
});

test('paths are from where it is run', async () => {
	const root = repositoryWith({
		'apps/a/src/total.ts': total('total'),
		'apps/b/sum.ts': total('sum'),
	});
	const {out} = await samey(join(root, 'apps/a'));
	expect(out).toContain('\n  src/total.ts:1  total');
	expect(out).toContain('\n  ../b/sum.ts:1  sum');
	const found = await samey(join(root, 'apps/a'), 'find', 'src/total.ts:1');
	expect(found.out).toContain('../b/sum.ts:1  sum');
});

test('what git says changed', () => {
	const diff = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@ export
-a
+b
@@ -10 +11 @@
+c
@@ -20,3 +20,0 @@
-d
diff --git a/src/gone.ts b/src/gone.ts
--- a/src/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-a
`;
	expect([...parseDiff(diff)]).toEqual([
		[
			'src/a.ts',
			[
				{first: 1, last: 3},
				{first: 11, last: 11},
				{first: 20, last: 20},
			],
		],
	]);
});

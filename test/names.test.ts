import {describe, expect, test} from 'bun:test';
import {namesOf} from '../src/names.ts';
import {folderWith, type Files} from './support.ts';

const FILE = 'apps/site/src/page.ts';

/** Where `name` could lead from a file in `apps/site`. */
const leads = (files: Files, name: string, from = FILE): readonly string[] =>
	namesOf(folderWith(files), Object.keys(files))(from, name);

describe('a tsconfig.json', () => {
	const paths = {
		'apps/site/tsconfig.json': `{
			// What it's called
			"compilerOptions": {
				"paths": {
					"@/*": ["./src/*"], /* most things */
					"@/icons/*": ["./icons/*"],
					"words": ["../../shared/words/index.ts",],
				},
			},
		}`,
	};

	test('says what names are', () => {
		expect(leads(paths, 'words')).toEqual(['shared/words/index.ts']);
		expect(leads(paths, '@/lib/time')).toEqual(['apps/site/src/lib/time']);
		expect(leads(paths, 'other')).toEqual([]);
	});

	test('goes by the longest one that fits', () => {
		expect(leads(paths, '@/icons/star')).toEqual([
			'apps/site/icons/star',
			'apps/site/src/icons/star',
		]);
	});

	test('can have a folder that names are from', () => {
		const files = {
			'apps/site/tsconfig.json': `{"compilerOptions": {"baseUrl": "src", "paths": {"~/*": ["*"]}}}`,
		};
		expect(leads(files, '~/lib/time')).toEqual([
			'apps/site/src/lib/time',
			'apps/site/src/~/lib/time',
		]);
		expect(leads(files, 'lib/time')).toEqual(['apps/site/src/lib/time']);
	});

	test('can extend others', () => {
		const files = {
			'base.json': `{"compilerOptions": {"paths": {"$/*": ["./shared/*"]}}}`,
			'middle.json': `{"extends": "./base"}`,
			'apps/site/tsconfig.json': `{"extends": ["nowhere/to/be/found", "../../middle.json"]}`,
		};
		expect(leads(files, '$/time')).toEqual(['shared/time']);
	});

	test('can be in a package', () => {
		const files = {
			'packages/settings/package.json': `{"name": "@us/settings"}`,
			'packages/settings/app.json': `{"compilerOptions": {"paths": {"$/*": ["../*/src"]}}}`,
			'apps/site/tsconfig.json': `{"extends": "@us/settings/app.json"}`,
		};
		expect(leads(files, '$/time')).toEqual(['packages/time/src']);
	});

	test('can leave it to others', () => {
		const files = {
			'apps/site/tsconfig.json': `{"files": [], "references": [{"path": "./tsconfig.node.json"}, {"path": "./tsconfig.app.json"}]}`,
			'apps/site/tsconfig.node.json': `{}`,
			'apps/site/tsconfig.app.json': `{"compilerOptions": {"paths": {"@/*": ["./src/*"]}}}`,
		};
		expect(leads(files, '@/time')).toEqual(['apps/site/src/time']);
	});

	test('that extends itself does no harm', () => {
		expect(leads({'apps/site/tsconfig.json': `{"extends": "./tsconfig.json"}`}, 'a')).toEqual([]);
	});

	test('that is wrong does no harm', () => {
		expect(leads({'apps/site/tsconfig.json': `{"compilerOptions": `}, 'a')).toEqual([]);
	});
});

describe('a package', () => {
	const first = (name: string, json: string): string | undefined =>
		leads({'packages/time/package.json': json}, name)[0];

	test('is somewhere by its name', () => {
		expect(leads({'packages/time/package.json': `{"name": "@us/time"}`}, '@us/time')).toEqual([
			'packages/time/src/index',
			'packages/time/index',
		]);
		expect(leads({'packages/time/package.json': `{"name": "time"}`}, 'time/zones')).toEqual([
			'packages/time/src/zones',
			'packages/time/zones',
		]);
		expect(leads({'packages/time/package.json': `{"name": "time"}`}, 'times')).toEqual([]);
	});

	test('says where it starts', () => {
		expect(first('time', `{"name": "time", "main": "./lib/start.js"}`)).toBe(
			'packages/time/lib/start.js',
		);
		expect(first('time', `{"name": "time", "exports": "./src/start.ts"}`)).toBe(
			'packages/time/src/start.ts',
		);
		expect(
			first('time', `{"name": "time", "exports": {"types": "./a.ts", "default": "./b.js"}}`),
		).toBe('packages/time/a.ts');
	});

	test('says what else it has', () => {
		const json = `{"name": "time", "exports": {".": "./a.ts", "./zones": {"import": "./z.ts"}, "./on/*": "./src/*.ts"}}`;
		expect(first('time', json)).toBe('packages/time/a.ts');
		expect(first('time/zones', json)).toBe('packages/time/z.ts');
		expect(first('time/on/monday', json)).toBe('packages/time/src/monday.ts');
	});

	test('is written somewhere else than it is built', () => {
		expect(
			leads(
				{'packages/time/package.json': `{"name": "time", "exports": "./dist/esm/start.mjs"}`},
				'time',
			),
		).toContain('packages/time/src/start');
	});

	test('has names of its own', () => {
		expect(
			leads(
				{
					'apps/site/package.json': `{"name": "site", "imports": {"#words/*": "./src/words/*.ts"}}`,
					'package.json': `{"name": "all", "imports": {"#words/*": "./words/*.ts"}}`,
				},
				'#words/hello',
			),
		).toEqual(['apps/site/src/words/hello.ts']);
	});
});

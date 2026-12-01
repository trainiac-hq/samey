import {describe, expect, test} from 'bun:test';
import {repositoryWith, samey, type Files} from './support.ts';

/** What samey says is dead among some files, without the last lines. */
const dead = async (files: Files, ...args: readonly string[]): Promise<string[]> => {
	const {out, err} = await samey(repositoryWith(files), 'dead', ...args);
	const lines = [...out.split('\n'), ...err.split('\n')];
	return lines.filter(line => line !== '' && !/^(Nothing uses|If something|Everything)/.test(line));
};

const APP = {'package.json': '{"private": true, "scripts": {"start": "bun src/main.ts"}}'};

describe('in TypeScript', () => {
	test('what nothing uses is dead, and so is what only that uses', async () => {
		const files = {
			...APP,
			'src/main.ts': `import {alive} from './lib';\nalive();\n`,
			'src/lib.ts': `export const alive = () => 1;
export const gone = () => helper();
const helper = () => 2;
`,
		};
		expect(await dead(files)).toEqual([
			'src/lib.ts:2  gone  nothing uses it (1 line)',
			'src/lib.ts:3  helper  nothing uses it (1 line)',
		]);
	});

	test('it looks across packages', async () => {
		const files = {
			'app/package.json': '{"private": true, "main": "src/main.ts"}',
			'app/src/main.ts': `import {used} from 'lib';\nused();\n`,
			'lib/package.json': '{"name": "lib", "private": true, "exports": {".": "./src/index.ts"}}',
			'lib/src/index.ts': `export * from './all';\n`,
			'lib/src/all.ts': `export const used = () => 1;\nexport const unused = () => 2;\n`,
		};
		expect(await dead(files)).toEqual(['lib/src/all.ts:2  unused  nothing uses it (1 line)']);
	});

	test("what a package gives others isn't dead", async () => {
		const files = {
			'package.json': '{"name": "lib", "exports": {".": "./src/index.ts"}}',
			'src/index.ts': `export {used} from './all';\n`,
			'src/all.ts': `export const used = () => 1;\nexport const unused = () => 2;\n`,
		};
		expect(await dead(files)).toEqual(['src/all.ts:2  unused  nothing uses it (1 line)']);
	});

	test('what only tests use is dead too', async () => {
		const files = {
			...APP,
			'src/main.ts': `import {alive} from './lib';\nalive();\n`,
			'src/lib.ts': `export const alive = () => 1;\nexport const tested = () => 2;\n`,
			'src/lib.test.ts': `import {tested} from './lib';\ntested();\n`,
		};
		expect(await dead(files)).toEqual(['src/lib.ts:2  tested  only tests use it (1 line)']);
	});

	test("what's internal can be there for tests", async () => {
		const files = {
			...APP,
			'src/main.ts': `import './lib';\n`,
			'src/lib.ts': `/** @internal */\nexport const tested = () => two();\nconst two = () => 2;\nconsole.log(1);\n`,
			'src/lib.test.ts': `import {tested} from './lib';\ntested();\n`,
		};
		expect(await dead(files)).toEqual([]);
	});

	test('a name that a file gives on is dead when nothing takes it', async () => {
		const files = {
			...APP,
			'src/main.ts': `import {one} from './all';\none();\n`,
			'src/all.ts': `export {one, two} from './lib';\nexport * from './more';\n`,
			'src/lib.ts': `export const one = () => two();\nexport const two = () => 2;\n`,
			'src/more.ts': `export const three = () => 3;\n`,
		};
		expect(await dead(files)).toEqual([
			'src/all.ts:1  two  is given on from here, and nothing takes it',
			"src/lib.ts:2  two  only its own file uses it, so it needn't be exported",
			'src/more.ts:1  three  nothing uses it (1 line)',
		]);
	});

	test("what's only in a declare is used", async () => {
		const files = {
			...APP,
			'src/main.ts': `import type {Other} from './other';
type Own = {a: number};
declare global {
	interface Window {
		own: Own;
		other: Other;
	}
}
console.log(1);
`,
			'src/other.ts': `export type Other = {b: number};\n`,
		};
		expect(await dead(files)).toEqual([]);
	});

	test("what only its own file uses needn't be exported", async () => {
		const files = {
			...APP,
			'src/main.ts': `import {alive} from './lib';\nalive();\n`,
			'src/lib.ts': `export type Inside = {a: number};
export const inside = (): Inside => ({a: 1});
export const alive = () => inside();
`,
		};
		expect(await dead(files)).toEqual([
			"src/lib.ts:1  Inside  only its own file uses it, so it needn't be exported",
			"src/lib.ts:2  inside  only its own file uses it, so it needn't be exported",
		]);
	});

	test("what's only in what a function says it returns is used", async () => {
		const files = {
			...APP,
			'src/main.ts': `import {make} from './lib';\nmake();\n`,
			'src/lib.ts': `import type {Other} from './other';
type Own = {a: number};
export const make = (): Own | Other => ({a: 1});
`,
			'src/other.ts': `export type Other = {b: number};\n`,
		};
		expect(await dead(files)).toEqual([]);
	});

	test('a file that nothing imports is dead', async () => {
		const files = {
			...APP,
			'src/main.ts': `console.log(1);\n`,
			'src/lonely.ts': `import {shared} from './shared';\nexport const lonely = () => shared();\n`,
			'src/shared.ts': `export const shared = () => 1;\n`,
		};
		expect(await dead(files)).toEqual([
			'src/lonely.ts  nothing uses it (2 lines)',
			'src/shared.ts  nothing uses it (1 line)',
		]);
	});

	test("a file that's started isn't", async () => {
		const files = {
			...APP,
			'src/main.ts': `const worker = new Worker(new URL('./worker.ts', import.meta.url));
const later = () => import('./later');
export default {worker, later};
`,
			'src/worker.ts': `export const work = () => 1;\n`,
			'src/later.ts': `export const later = () => 1;\n`,
			'index.html': `<script src="/src/page.ts"></script>`,
			'src/page.ts': `export const page = 1;\n`,
			'scripts/hand.ts': `// Run it with bun scripts/hand.ts\nconst hand = 1;\nconsole.log(hand);\n`,
			'scripts/tool.ts': `#!/usr/bin/env bun\nconst tool = 1;\nconsole.log(tool);\n`,
			'README.md': 'Then run `bun scripts/said.ts`, not scripts/unsaid.ts.',
			'scripts/said.ts': `export const said = 1;\n`,
			'scripts/unsaid.ts': `export const unsaid = 1;\n`,
		};
		expect(await dead(files)).toEqual(['scripts/unsaid.ts  nothing uses it (1 line)']);
	});

	test('a file for each platform is the same one', async () => {
		const files = {
			...APP,
			'src/main.ts': `import {look} from './look';\nlook();\n`,
			'src/look.ts': `export const look = () => 1;\n`,
			'src/look.ios.ts': `export const look = () => 2;\nexport const other = () => 3;\n`,
		};
		expect(await dead(files)).toEqual(['src/look.ios.ts:2  other  nothing uses it (1 line)']);
	});

	test('a namespace is only used where it is', async () => {
		const files = {
			...APP,
			'src/main.ts': `import * as lib from './lib';\nimport {all} from './all';\nlib.used();\nall();\n`,
			'src/all.ts': `import * as whole from './whole';\nexport const all = () => whole;\n`,
			'src/lib.ts': `export const used = () => 1;\nexport const unused = () => 2;\n`,
			'src/whole.ts': `export const one = () => 1;\nexport const two = () => 2;\n`,
		};
		expect(await dead(files)).toEqual(['src/lib.ts:2  unused  nothing uses it (1 line)']);
	});

	test('a constant that does something when it loads uses what it calls', async () => {
		const files = {
			...APP,
			'src/main.ts': `import './routes';\n`,
			'src/routes.ts': `import {handle} from './handle';
import {never} from './never';
const route = register(handle);
const table = {never};
`,
			'src/handle.ts': `export const handle = () => 1;\n`,
			'src/never.ts': `export const never = () => 1;\n`,
		};
		expect(await dead(files)).toEqual(
			[
				'src/routes.ts:3  route  nothing uses it (1 line)',
				'src/routes.ts:4  table  nothing uses it (1 line)',
				'src/never.ts:1  never  nothing uses it (1 line)',
			].toSorted(),
		);
	});

	test('a type can have the name of something imported', async () => {
		const files = {
			...APP,
			'src/main.ts': `import {Field} from './field';
type Field = {a: number};
const field: Field = Field();
console.log(field);
`,
			'src/field.ts': `export const Field = () => ({a: 1});\n`,
		};
		expect(await dead(files)).toEqual([]);
	});

	test('only some of it can be asked about', async () => {
		const files = {
			...APP,
			'src/main.ts': `import './a';\nimport './b';\n`,
			'src/a.ts': `export const a = () => 1;\n`,
			'src/b.ts': `export const b = () => 1;\n`,
		};
		expect(await dead(files, 'src/b.ts')).toEqual(['src/b.ts:1  b  nothing uses it (1 line)']);
	});
});

describe('in Gleam', () => {
	const TOML = {'gleam.toml': 'name = "app"'};

	test('what main never reaches is dead', async () => {
		const files = {
			...TOML,
			'src/app.gleam': `import app/lib\n\npub fn main() {\n  lib.alive()\n}\n`,
			'src/app/lib.gleam': `pub fn alive() {\n  1\n}\n\npub fn gone() {\n  helper()\n}\n\nfn helper() {\n  2\n}\n`,
			'src/app/lonely.gleam': `pub fn lonely() {\n  1\n}\n`,
		};
		expect(await dead(files)).toEqual([
			'src/app/lib.gleam:5  gone  nothing uses it (3 lines)',
			'src/app/lib.gleam:9  helper  nothing uses it (3 lines)',
			'src/app/lonely.gleam  nothing uses it (3 lines)',
		]);
	});

	test('it looks across packages, and says when nothing uses one', async () => {
		const files = {
			'app/gleam.toml': `name = "app"\n[dependencies]\nlib = { path = "../lib" }\nold = { path = "../old" }`,
			'app/src/app.gleam': `import lib/one\n\npub fn main() {\n  one.used()\n}\n`,
			'lib/gleam.toml': 'name = "lib"',
			'lib/src/lib/one.gleam': `pub fn used() {\n  1\n}\n\npub fn unused() {\n  2\n}\n`,
			'old/gleam.toml': 'name = "old"',
			'old/src/old.gleam': `pub fn old() {\n  1\n}\n`,
		};
		expect(await dead(files)).toEqual([
			'old  nothing uses it (3 lines)',
			'lib/src/lib/one.gleam:5  unused  nothing uses it (3 lines)',
			'app/gleam.toml  old  nothing uses it',
		]);
	});

	test("a package that's there for others gives all that's public", async () => {
		const files = {
			...TOML,
			'src/lib.gleam': `pub fn given() {\n  1\n}\n\nfn helper() {\n  2\n}\n`,
		};
		expect(await dead(files)).toEqual(['src/lib.gleam:5  helper  nothing uses it (3 lines)']);
	});

	test('tests use what they call', async () => {
		const files = {
			...TOML,
			'src/app.gleam': `pub fn main() {\n  1\n}\n\npub fn tested() {\n  2\n}\n`,
			'test/app_test.gleam': `import app\nimport helpers\n\npub fn it_works_test() {\n  app.tested() == helpers.two()\n}\n`,
			'test/helpers.gleam': `pub fn two() {\n  2\n}\n\npub fn three() {\n  3\n}\n`,
		};
		expect(await dead(files)).toEqual([
			'src/app.gleam:5  tested  only tests use it (3 lines)',
			'test/helpers.gleam:5  three  nothing uses it (3 lines)',
		]);
	});

	test("what's internal can be there for tests", async () => {
		const files = {
			...TOML,
			'src/app.gleam': `pub fn main() {\n  1\n}\n\n/// For tests.\n@internal\npub fn tested() {\n  2\n}\n\n@internal\npub fn untested() {\n  3\n}\n`,
			'test/app_test.gleam': `import app\n\npub fn it_works_test() {\n  app.tested()\n}\n`,
		};
		expect(await dead(files)).toEqual(['src/app.gleam:12  untested  nothing uses it (3 lines)']);
	});

	test("what Erlang or a script calls isn't dead", async () => {
		const files = {
			...TOML,
			'src/app.gleam': `pub fn main() {\n  1\n}\n`,
			'src/app/called.gleam': `pub fn from_erlang() {\n  1\n}\n\npub fn from_shell() {\n  2\n}\n\npub fn neither() {\n  3\n}\n`,
			'src/app_ffi.erl': `-module(app_ffi).\n-export([go/0]).\ngo() -> 'app@called':from_erlang().\n`,
			'run.sh': `erl -eval 'app@called:from_shell().'\n`,
		};
		expect(await dead(files)).toEqual([
			'src/app/called.gleam:9  neither  nothing uses it (3 lines)',
		]);
	});

	test('a type stays public when something public mentions it', async () => {
		const files = {
			...TOML,
			'src/app.gleam': `import app/lib\n\npub fn main() {\n  lib.make(1)\n}\n`,
			'src/app/lib.gleam': `pub type Shown {
  Shown(part: Part)
}

pub type Part {
  Part
}

pub type Inside {
  Inside
}

pub opaque type Closed {
  Closed(hidden: Hidden)
}

pub type Hidden {
  Hidden
}

pub fn make(n: Int) -> #(Shown, Closed) {
  let Inside = Inside
  #(Shown(Part), Closed(Hidden))
}
`,
		};
		expect(await dead(files)).toEqual([
			"src/app/lib.gleam:9  Inside  only its own file uses it, so it needn't be public",
			"src/app/lib.gleam:17  Hidden  only its own file uses it, so it needn't be public",
		]);
	});

	test('a type stays public when what returns it does not say so', async () => {
		const files = {
			...TOML,
			'src/app.gleam': `import app/lib\n\npub fn main() {\n  lib.make()\n}\n`,
			'src/app/lib.gleam': `pub type Shown {\n  Shown\n}\n\npub fn make() {\n  Shown\n}\n`,
		};
		expect(await dead(files)).toEqual([]);
	});

	test('a type that only a constant says it is is used', async () => {
		const files = {
			...TOML,
			'src/app.gleam': `import app/lib.{type Kind}\n\nconst kind: Kind = 1\n\npub fn main() {\n  kind\n}\n`,
			'src/app/lib.gleam': `pub type Kind =\n  Int\n`,
		};
		expect(await dead(files)).toEqual([]);
	});

	test('what a module has is used even where its name is something else', async () => {
		const files = {
			...TOML,
			'src/app.gleam': `import app/seat.{type Seat}\n\npub fn main(seat: Seat) {\n  map(seat, seat.rail)\n}\n\nfn map(a, b) {\n  b(a)\n}\n`,
			'src/app/seat.gleam': `pub type Seat {\n  Seat\n}\n\npub fn rail(seat: Seat) {\n  seat\n}\n`,
		};
		expect(await dead(files)).toEqual([]);
	});

	test('dependencies that nothing uses, or only tests do', async () => {
		const files = {
			'app/gleam.toml': `name = "app"
[dependencies]
used = { path = "../used" }
unused = { path = "../unused" }
tested = { path = "../tested" }
`,
			'app/src/app.gleam': `import used\n\npub fn main() {\n  used.used()\n}\n`,
			'app/test/app_test.gleam': `import tested\n\npub fn it_test() {\n  tested.tested()\n}\n`,
			'used/gleam.toml': 'name = "used"',
			'used/src/used.gleam': `pub fn used() {\n  1\n}\n`,
			'unused/gleam.toml': 'name = "unused"',
			'unused/src/unused.gleam': `pub fn main() {\n  1\n}\n`,
			'tested/gleam.toml': 'name = "tested"',
			'tested/src/tested.gleam': `pub fn tested() {\n  1\n}\n`,
		};
		expect(await dead(files)).toEqual([
			'tested  only tests use it (3 lines)',
			'app/gleam.toml  unused  nothing uses it',
			"app/gleam.toml  tested  only tests use it, so it's a dev dependency",
		]);
	});
});

describe('what a package.json lists', () => {
	const installed = {
		'.gitignore': 'node_modules',
		'node_modules/used/package.json': '{"name": "used"}',
		'node_modules/unused/package.json': '{"name": "unused"}',
		'node_modules/tool/package.json': '{"name": "tool", "bin": {"tl": "cli.js"}}',
		'node_modules/host/package.json': '{"name": "host", "peerDependencies": {"guest": "*"}}',
		'node_modules/guest/package.json': '{"name": "guest"}',
		'src/main.ts': `import {used} from 'used/part';\nimport {host} from 'host';\nused(host);\n`,
	};
	const list = (...names: readonly string[]): string =>
		JSON.stringify({
			private: true,
			scripts: {start: 'bun src/main.ts', lint: 'tl'},
			dependencies: Object.fromEntries(names.map(name => [name, '1'])),
		});

	test('is used when code, a command or another package needs it', async () => {
		const files = {...installed, 'package.json': list('used', 'unused', 'tool', 'host', 'guest')};
		expect(await dead(files)).toEqual(['package.json  unused  nothing uses it']);
	});

	test("can't be told when it isn't installed", async () => {
		const files = {...installed, 'package.json': list('used', 'unused', 'missing')};
		expect(await dead(files)).toEqual([
			"What these need isn't installed, so samey can't tell what's used of it: package.json",
		]);
	});
});

describe('the config', () => {
	const files = {
		...APP,
		'src/main.ts': `console.log(1);\n`,
		'src/screens/home.ts': `export const home = () => helper();\nconst helper = () => 1;\n`,
		'src/lib.ts': `export const set = () => 1;\nexport const unset = () => 2;\n`,
	};
	const used = (...some: readonly object[]): Files => ({
		...files,
		'samey.config.json': JSON.stringify({used: some}),
	});

	test('says what something else uses', async () => {
		const config = used(
			{files: ['src/screens/**'], by: 'The router makes a page of each'},
			{files: ['src/lib.ts'], names: ['set'], by: 'The host calls this by its name'},
		);
		expect(await dead(config)).toEqual(['src/lib.ts:2  unset  nothing uses it (1 line)']);
	});

	test('has to say what that is', async () => {
		expect(await dead(used({files: ['src/lib.ts'], by: 'it'}))).toEqual([
			'samey.config.json: used[0].by should say what uses it',
		]);
	});

	test("can't say it of what isn't there", async () => {
		const config = used(
			{files: ['src/screens/**', 'src/lib.ts'], by: 'The router makes a page of each'},
			{files: ['src/pages/**'], by: 'The router made a page of each'},
			{files: ['src/lib.ts'], names: ['gone'], by: 'The host called this by its name'},
		);
		expect(await dead(config)).toEqual([
			"samey.config.json says that something uses src/pages/**, which isn't there.",
			"samey.config.json says that something uses gone in src/lib.ts, which isn't there.",
		]);
	});
});

describe('how it ends', () => {
	test('with 0 when everything is used', async () => {
		const root = repositoryWith({...APP, 'src/main.ts': `console.log(1);\n`});
		expect(await samey(root, 'dead')).toEqual({
			out: 'Everything is used. Read 1 file.',
			err: '',
			code: 0,
		});
	});

	test('with 1 and JSON when it asked for that', async () => {
		const root = repositoryWith({
			...APP,
			'src/main.ts': `import './lib';\n`,
			'src/lib.ts': `export const gone = () => 1;\n`,
		});
		const {out, code} = await samey(root, 'dead', '--json');
		expect(code).toBe(1);
		expect(JSON.parse(out)).toEqual({
			dead: [
				{
					kind: 'definition',
					path: 'src/lib.ts',
					line: 1,
					name: 'gone',
					usedBy: 'nothing',
					lines: 1,
				},
			],
			stale: [],
			unknown: [],
		});
	});
});

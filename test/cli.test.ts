import {join} from 'node:path';
import {expect, test} from 'bun:test';
import {version} from '../package.json';

const CLI = join(import.meta.dir, '../src/cli.ts');

const bun = (...args: readonly string[]) => {
	const {exitCode, stdout, stderr} = Bun.spawnSync([process.execPath, ...args]);
	return {code: exitCode, out: stdout.toString(), err: stderr.toString()};
};

test('this Bun will do', () => {
	expect(bun(CLI, '--version')).toEqual({code: 0, out: `${version}\n`, err: ''});
});

test('an older one is told so', () => {
	expect(bun('--define', 'Bun.version="1.3.14"', CLI, '--version')).toEqual({
		code: 2,
		out: '',
		err: 'samey needs Bun 1.4.5 or newer, and this is 1.3.14.\n',
	});
});

#!/usr/bin/env bun
import {engines} from '../package.json';
import {failed} from './done.ts';

// Bun 1.3 damages what workers send back.
const done = Bun.semver.satisfies(Bun.version, engines.bun)
	? await import('./run.ts').then(({run}) =>
			run(process.argv.slice(2), process.cwd(), () => Bun.stdin.text()),
		)
	: failed(`samey needs Bun ${engines.bun.slice(2)} or newer, and this is ${Bun.version}.`);

if (done.out !== '') {
	process.stdout.write(`${done.out}\n`);
}

if (done.err !== '') {
	process.stderr.write(`${done.err}\n`);
}

process.exitCode = done.code;

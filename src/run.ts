import {parseArgs} from 'node:util';
import {version} from '../package.json';
import {lap, showLaps} from './clock.ts';
import {failed, type Done} from './done.ts';
import {lacksGit, rootOf} from './repository.ts';

const HELP = `samey finds code that's already been written.

  samey [paths]                 Say what's been copied since the baseline
    --since <ref>               Only what changed since this branch left <ref>
  samey list [paths]            Say everything that's been copied, known or not
  samey find <file>:<line>      Is there anything like what's on this line?
  samey find - --as <file>      Is there anything like this (on stdin) already?
  samey accept                  Write down the copies there are, the first time
  samey accept --prune          Take what's been fixed out of the baseline
  samey dead [paths]            Say what nothing uses

  --json                        Answer in JSON
  --time                        Say where the time went
  --help, --version

It exits with 1 when there's something to do and 2 when it couldn't look.`;

type Options = {
	readonly since: string | undefined;
	readonly as: string | undefined;
	readonly json: boolean;
	readonly prune: boolean;
};

const command = async (
	name: string,
	rest: readonly string[],
	options: Options,
	folder: string,
	readInput: () => Promise<string>,
): Promise<Done> => {
	const root = rootOf(folder);

	if (lacksGit(root)) {
		return failed("samey asks git which files there are, and there's no git here.");
	}

	// Each command is only loaded when it's the one that's wanted.
	switch (name) {
		case 'list': {
			const {list} = await import('./check.ts');
			return list({root, folder, paths: rest, since: options.since, json: options.json});
		}
		case 'accept': {
			const {accept} = await import('./accept.ts');
			return accept({root, prune: options.prune});
		}
		case 'dead': {
			const {dead} = await import('./dead.ts');
			return dead({root, folder, paths: rest, json: options.json});
		}
		case 'find': {
			const {find} = await import('./ask.ts');
			return find({root, folder, what: rest, as: options.as, json: options.json, readInput});
		}
		default: {
			const {check} = await import('./check.ts');
			const paths = name === 'check' ? rest : [name, ...rest];
			return check({root, folder, paths, since: options.since, json: options.json});
		}
	}
};

export const run = async (
	args: readonly string[],
	folder: string,
	readInput: () => Promise<string>,
): Promise<Done> => {
	try {
		const {values, positionals} = parseArgs({
			args: [...args],
			allowPositionals: true,
			options: {
				since: {type: 'string'},
				as: {type: 'string'},
				json: {type: 'boolean', default: false},
				prune: {type: 'boolean', default: false},
				time: {type: 'boolean', default: false},
				help: {type: 'boolean', short: 'h', default: false},
				version: {type: 'boolean', short: 'v', default: false},
			},
		});

		if (values.help) {
			return {out: HELP, err: '', code: 0};
		}

		if (values.version) {
			return {out: version, err: '', code: 0};
		}

		const [name = 'check', ...rest] = positionals;
		const {since, as, json, prune} = values;
		const done = await command(name, rest, {since, as, json, prune}, folder, readInput);
		lap('saying it');
		return values.time ? {...done, err: [done.err, showLaps()].join('\n').trim()} : done;
	} catch (error) {
		if (error instanceof TypeError && 'code' in error) {
			return failed(`${error.message}\n\n${HELP}`);
		}

		throw error;
	}
};

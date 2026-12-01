// An oxlint plugin that shows what samey finds as you write, in an editor.
// It's silent when everything is linted: `samey` is a step of its own then,
// since it reads more than a linter does.
import {spawnSync} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import {relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const CLI = fileURLToPath(new URL('./src/cli.ts', import.meta.url));

/** Other files may have changed after this many milliseconds. */
const STALE = 10_000;

const SAID = {
	exact: 'The same code is at',
	renamed: 'The same code, but for the names of locals, is at',
	nearly: 'Nearly the same code is at',
};

const states = new Map();

/** What there is in a folder, asked again when a file has changed or it's been a while. */
const findingsIn = (root, changed) => {
	const known = states.get(root);
	const now = Date.now();

	if (known && changed <= known.at && now - known.at < STALE) {
		return known.findings;
	}

	const findings = ask(root);
	states.set(root, {findings, at: now});
	return findings;
};

/** What samey finds that's new, by the file it's in. */
const ask = root => {
	const {status, stdout} = spawnSync('bun', [CLI, '--json'], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 2 ** 28,
	});
	const found = status === 0 || status === 1 ? JSON.parse(stdout).new : [];

	return Map.groupBy(
		found.flatMap(finding => finding.copies.map(copy => ({finding, copy}))),
		({copy}) => copy.path,
	);
};

const messageFor = ({finding, copy}) => {
	const others = finding.copies
		.filter(each => each !== copy)
		.map(({path, line}) => `${path}:${line}`);
	const where = [...others.slice(0, 3), ...(others.length > 3 ? ['elsewhere'] : [])].join(', ');

	return `${SAID[finding.kind]} ${where}. ${copy.import === null ? finding.what : `Instead: ${copy.import}`}`;
};

/** How long a line is. */
const endOf = (text, line) => text.split('\n')[line - 1]?.length ?? 0;

export const copies = {
	meta: {type: 'suggestion', docs: {description: "Says where else what's just been written is"}},
	create: context => ({
		Program() {
			const {cwd, filename, sourceCode} = context;
			const stat = statSync(filename, {throwIfNoEntry: false});

			// samey reads files as they're saved.
			if (!stat?.isFile() || readFileSync(filename, 'utf8') !== sourceCode.text) {
				return;
			}

			const path = relative(cwd, filename).split(sep).join('/');
			(findingsIn(cwd, stat.mtimeMs).get(path) ?? []).forEach(found =>
				context.report({
					message: messageFor(found),
					loc: {
						start: {line: found.copy.line, column: 0},
						end: {line: found.copy.endLine, column: endOf(sourceCode.text, found.copy.endLine)},
					},
				}),
			);
		},
	}),
};

const silent = {...copies, create: () => ({})};

export default {
	meta: {name: 'samey'},
	rules: {copies: process.argv.includes('--lsp') ? copies : silent},
};

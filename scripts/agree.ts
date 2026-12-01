// Checks that our Gleam parser reads all of the Gleam in some folders as
// glance does.
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {compareParsers} from '../test/glance/convert.ts';

const files = Bun.argv
	.slice(2)
	.map(path => resolve(path))
	.flatMap(path => [...new Bun.Glob('**/*.gleam').scanSync(path)].map(file => join(path, file)));
const verdicts = files.map(file => ({file, verdict: compareParsers(readFileSync(file, 'utf8'))}));
const counts = Map.groupBy(verdicts, each => each.verdict);

console.log([...counts].map(([verdict, all]) => `${verdict}: ${all.length}`).join('\n'));
verdicts
	.filter(({verdict}) => verdict === 'differ' || verdict === 'theirs alone')
	.forEach(({file, verdict}) => console.error(`${verdict}: ${file}`));
process.exitCode = verdicts.every(({verdict}) => verdict === 'agree' || verdict === 'neither')
	? 0
	: 1;

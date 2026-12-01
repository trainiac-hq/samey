import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {keepModule, keyOf, type Kept} from './cache.ts';
import {contentsOf} from './read.ts';

declare const self: Worker;

/** Some files to parse. */
export type Job = {readonly root: string; readonly paths: readonly string[]};

/** One of them, parsed. */
export type Answer = {readonly path: string; readonly kept: Kept};

export const parseFile = (root: string, path: string): Answer => {
	const source = readFileSync(join(root, path), 'utf8');
	const contents = contentsOf(path, source);
	const state =
		contents.tag === 'module'
			? keepModule(contents.packed.outline, contents.packed.buffer)
			: contents;

	return {path, kept: {key: keyOf(path, source), state}};
};

if (!Bun.isMainThread) {
	self.onmessage = ({data}: MessageEvent<Job>) => {
		const answers = data.paths.map(path => parseFile(data.root, path));
		const buffers = answers.flatMap(({kept: {state}}) =>
			state.tag === 'module' ? [state.forest.buffer, state.rest.buffer] : [],
		);
		postMessage(answers, buffers);
	};
}

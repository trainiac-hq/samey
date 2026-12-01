import {
	BASELINE,
	compareWith,
	EMPTY,
	knownOf,
	pruned,
	readBaseline,
	readText,
	writeBaseline,
	type Baseline,
} from './baseline.ts';
import {readEverything} from './check.ts';
import {CONFIG} from './config.ts';
import {failed, type Done} from './done.ts';
import {fileSince, HEAD} from './repository.ts';

/** Whether the text of a baseline is by this samey. */
const isBySame = (text: string): boolean => {
	const read = readText(text);
	return read.tag === 'ok' && read.value.by === EMPTY.by;
};

/** Writes the baseline the first time, and after that only takes things out of it. */
export const accept = async ({
	root,
	prune,
}: {
	readonly root: string;
	readonly prune: boolean;
}): Promise<Done> => {
	const all = await readEverything(root);

	if ('why' in all) {
		return failed(all.why);
	}

	const baseline = readBaseline(root);

	if (baseline.tag === 'wrong') {
		return failed(baseline.why);
	}

	const before = baseline.value;
	const found: Baseline = {by: EMPTY.by, known: all.findings.map(knownOf)};

	if (before === null) {
		if (prune) {
			return failed(`There is no ${BASELINE} to take anything out of`);
		}

		const was = await fileSince(root, HEAD, BASELINE);

		if (was !== null && isBySame(was)) {
			return failed(
				`${BASELINE} has been deleted, but it's committed and nothing is added to it. Put it back with \`git checkout HEAD -- ${BASELINE}\`.`,
			);
		}

		writeBaseline(root, found);
		return {
			out: `Wrote ${found.known.length} to ${BASELINE}. From now on samey fails on anything that isn't in it.`,
			err: '',
			code: 0,
		};
	}

	if (!prune && before.by !== found.by) {
		writeBaseline(root, found);
		return {
			out: `${BASELINE} was made by samey ${before.by} and this is ${found.by}, so it was made again. It had ${before.known.length} and now has ${found.known.length}.`,
			err: '',
			code: 0,
		};
	}

	if (!prune) {
		return failed(
			`${BASELINE} is there already and nothing is added to it. Run \`samey accept --prune\` to take out what's been fixed. If copies are meant to be there, say where and why in ${CONFIG}'s exceptions.`,
		);
	}

	const after = pruned(before, all.findings);
	const left = compareWith(after, all.findings).fresh.length;
	writeBaseline(root, after);

	return {
		out: `${BASELINE} had ${before.known.length} and now has ${after.known.length}.${
			left === 0 ? '' : ` There are ${left} it doesn't have: run \`samey\` to see them.`
		}`,
		err: '',
		code: left === 0 ? 0 : 1,
	};
};

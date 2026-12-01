import type {Language} from './module.ts';

export const languageOf = (path: string): Language | null => {
	if (path.endsWith('.gleam')) {
		return 'gleam';
	}

	return /\.[cm]?[jt]sx?$/.test(path) ? 'typescript' : null;
};

const GENERATED_PATH =
	/\.d\.[cm]?ts$|[._-](generated|gen|min|bundle)\.[a-z]+$|(^|\/)(node_modules|build|dist|vendor|__generated__|generated|flow-typed)\//;

/** These stand alone, so what's in them is there twice on purpose. */
const ALONE =
	/^templates?\/|(^|\/)(examples?|fixtures?|__fixtures__|testdata|snapshots?|__snapshots__|bench(es|marks?)?|migrations?|third_party)\/|\.config\.[cm]?[jt]sx?$/;

/** Whether a file is one that people write, going by its path. */
export const isWritten = (path: string): boolean =>
	languageOf(path) !== null && !GENERATED_PATH.test(path) && !ALONE.test(path);

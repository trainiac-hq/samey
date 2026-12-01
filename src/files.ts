import {basename, dirname, join, posix} from 'node:path';

/** The folder a file is in, with the root as an empty string. */
export const folderOf = (path: string): string => {
	const folder = posix.dirname(path);
	return folder === '.' ? '' : folder;
};

/** `path` and every folder above it, nearest first, ending with the root. */
export const foldersAbove = (path: string): string[] => {
	const folder = folderOf(path);
	return folder === '' || folder === '/' ? [''] : [folder, ...foldersAbove(folder)];
};

export {basename, dirname, join};

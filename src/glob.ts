/** Whether a path from the root matches any of some globs. A folder matches what's in it. */
export const matcher = (globs: readonly string[]): ((path: string) => boolean) => {
	const compiled = globs.map(glob => new Bun.Glob(glob));
	const folders = globs.filter(glob => !/[*?[{]/.test(glob)).map(glob => glob.replace(/\/$/, ''));

	return path =>
		compiled.some(glob => glob.match(path)) ||
		folders.some(folder => path === folder || path.startsWith(`${folder}/`));
};

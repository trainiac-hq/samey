/** Whether a file is tests, by where it is and what it's called. */
export const isTestFile = (path: string): boolean =>
	/(^|\/)(tests?|__tests__|spec|specs|e2e)\//.test(path) || /[._-](test|spec)\.[a-z]+$/.test(path);

/** Where each line starts, counted in whatever `text` is counted in. */
export const lineStartsOf = (text: string): number[] => [
	0,
	...Array.from(text.matchAll(/\n/g), match => match.index + 1),
];

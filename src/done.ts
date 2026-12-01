/** What a command printed and how it ended. */
export type Done = {readonly out: string; readonly err: string; readonly code: number};

/** It couldn't look. */
export const failed = (why: string): Done => ({out: '', err: why, code: 2});

export const plural = (count: number, one: string, many = `${one}s`): string =>
	`${count} ${count === 1 ? one : many}`;

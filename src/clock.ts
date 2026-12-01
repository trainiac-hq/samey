type Lap = {readonly what: string; readonly took: number};

const laps: Lap[] = [];
const last = {at: performance.now()};

/** Notes how long has gone by since the last time. */
export const lap = (what: string): void => {
	const now = performance.now();
	laps.push({what, took: now - last.at});
	last.at = now;
};

/** Where the time went. */
export const showLaps = (): string =>
	[
		`${performance.now().toFixed(0).padStart(5)} ms in all`,
		...laps.map(({what, took}) => `${took.toFixed(0).padStart(5)} ms ${what}`),
	].join('\n');

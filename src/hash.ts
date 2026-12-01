const hashes = new Map<string, number>();
const encoder = new TextEncoder();

/** A number for some text, the same on every machine and in every version. */
export const hashOf = (text: string): number => {
	const known = hashes.get(text);

	if (known !== undefined) {
		return known;
	}

	// FNV-1a
	const hash =
		encoder
			.encode(text)
			.reduce((sofar, byte) => Math.imul(sofar ^ byte, 0x01000193), 0x811c9dc5) >>> 0;
	hashes.set(text, hash);
	return hash;
};

export const mix = (hash: number, next: number): number => {
	const mixed = Math.imul(hash ^ next, 0x9e3779b1);
	return ((mixed ^ (mixed >>> 15)) + 0x7f4a7c15) >>> 0;
};

/** What a file's text is kept under. */
export const hashSource = (source: string): string => Bun.hash(source).toString(36);

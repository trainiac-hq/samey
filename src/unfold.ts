/* oxlint-disable functional/no-let, functional/no-loop-statements -- as a recursion this runs out of stack on a long list */

/** A value and those after it, until there are no more. */
export const unfold = <T>(first: T | null, next: (value: T) => T | null): T[] => {
	const values: T[] = [];
	let value = first;

	while (value !== null) {
		values.push(value);
		value = next(value);
	}

	return values;
};

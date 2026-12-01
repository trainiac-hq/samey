import type {Exception} from './config.ts';
import type {Copy, Finding} from './findings.ts';
import {matcher} from './glob.ts';
import {labelOf} from './places.ts';

type Excepted = {
	readonly findings: readonly Finding[];
	/** Exceptions there's no longer anything for. */
	readonly unused: readonly Exception[];
};

/** Whether a copy is where an exception says: in a file, or in one thing in it with `#`. */
const isAt = (place: string): ((copy: Copy) => boolean) => {
	const [path = '', name] = place.split('#');
	const isIn = matcher([path]);

	return copy =>
		isIn(copy.piece.module.path) && (name === undefined || labelOf(copy).endsWith(`#${name}`));
};

const covers = (exception: Exception, finding: Finding): boolean => {
	const places = exception.copies.map(isAt);

	return (
		finding.copies.every(copy => places.some(place => place(copy))) &&
		places.every(place => finding.copies.some(place))
	);
};

/** The findings no exception covers. */
export const withoutExceptions = (
	findings: readonly Finding[],
	exceptions: readonly Exception[],
): Excepted => {
	const covered = findings.map(finding => exceptions.filter(each => covers(each, finding)));
	const used = new Set(covered.flat());

	return {
		findings: findings.filter((_finding, index) => covered[index]?.length === 0),
		unused: exceptions.filter(each => !used.has(each)),
	};
};

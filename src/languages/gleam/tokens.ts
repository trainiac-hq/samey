/* oxlint-disable functional/no-let, functional/no-loop-statements -- every character of every file goes through here */

/** What a token is. */
export const T = {
	end: 0,
	name: 1,
	upperName: 2,
	discard: 3,
	int: 4,
	float: 5,
	string: 6,
	/** Something Gleam hasn't a use for. */
	unexpected: 7,

	as: 10,
	assert: 11,
	case: 12,
	const: 13,
	echo: 14,
	fn: 15,
	if: 16,
	import: 17,
	let: 18,
	opaque: 19,
	panic: 20,
	pub: 21,
	todo: 22,
	type: 23,
	use: 24,

	leftParen: 30,
	rightParen: 31,
	leftBrace: 32,
	rightBrace: 33,
	leftSquare: 34,
	rightSquare: 35,
	at: 36,
	colon: 37,
	comma: 38,
	hash: 39,
	dot: 40,
	dotDot: 41,
	bang: 42,
	equal: 43,
	leftArrow: 44,
	rightArrow: 45,
	lessLess: 46,
	greaterGreater: 47,
	vbar: 48,

	// Operators
	pipe: 50,
	or: 51,
	and: 52,
	equalEqual: 53,
	notEqual: 54,
	less: 55,
	lessEqual: 56,
	lessDot: 57,
	lessEqualDot: 58,
	greater: 59,
	greaterEqual: 60,
	greaterDot: 61,
	greaterEqualDot: 62,
	lessGreater: 63,
	plus: 64,
	plusDot: 65,
	minus: 66,
	minusDot: 67,
	star: 68,
	starDot: 69,
	slash: 70,
	slashDot: 71,
	percent: 72,
} as const;

const KEYWORDS = new Map<string, number>([
	['as', T.as],
	['assert', T.assert],
	['case', T.case],
	['const', T.const],
	['echo', T.echo],
	['fn', T.fn],
	['if', T.if],
	['import', T.import],
	['let', T.let],
	['opaque', T.opaque],
	['panic', T.panic],
	['pub', T.pub],
	['todo', T.todo],
	['type', T.type],
	['use', T.use],
	// Kept for later
	['auto', T.unexpected],
	['delegate', T.unexpected],
	['derive', T.unexpected],
	['else', T.unexpected],
	['implement', T.unexpected],
	['macro', T.unexpected],
	['test', T.unexpected],
]);

/** Some source's tokens, side by side. After the last there's an `end`. */
export type Tokens = {
	readonly kinds: Uint8Array;
	readonly starts: Uint32Array;
	readonly ends: Uint32Array;
	/** What names, numbers and strings say. A string's is what's between its quotes. */
	readonly texts: readonly string[];
};

const OTHER = 0;
const SPACE = 1;
const LOWER = 2;
const UPPER = 3;
const DIGIT = 4;
const UNDERSCORE = 5;

const CLASSES = Uint8Array.from({length: 128}, (_zero, code) => {
	if (code === 32 || code === 10 || code === 13 || code === 9) {
		return SPACE;
	}

	if (code >= 97 && code <= 122) {
		return LOWER;
	}

	if (code >= 65 && code <= 90) {
		return UPPER;
	}

	return code >= 48 && code <= 57 ? DIGIT : code === 95 ? UNDERSCORE : OTHER;
});

const classOf = (code: number): number => (code < 128 ? (CLASSES[code] ?? OTHER) : OTHER);

const isNamePart = (code: number): boolean => {
	const found = classOf(code);
	return found === LOWER || found === DIGIT || found === UNDERSCORE;
};

const isUpperNamePart = (code: number): boolean => classOf(code) >= LOWER;

const isDigit = (code: number): boolean => {
	const found = classOf(code);
	return found === DIGIT || found === UNDERSCORE;
};

const isHex = (code: number): boolean =>
	isDigit(code) || (code >= 97 && code <= 102) || (code >= 65 && code <= 70);

const DOT = 46;
const MINUS = 45;
const QUOTE = 34;
const BACKSLASH = 92;
const SLASH = 47;
const EQUAL = 61;
const GREATER = 62;
const LESS = 60;
const BAR = 124;

const afterWhile = (source: string, from: number, is: (code: number) => boolean): number => {
	let at = from;

	while (at < source.length && is(source.charCodeAt(at))) {
		at += 1;
	}

	return at;
};

/** Where a number that starts at `from` ends, and whether it's a float. */
const numberFrom = (
	source: string,
	from: number,
): {end: number; isFloat: boolean; isPlain: boolean} => {
	const digits = source.charCodeAt(from) === MINUS ? from + 1 : from;

	if (source.charCodeAt(digits) === 48) {
		const base = source.charCodeAt(digits + 1);

		if (base === 98 || base === 111 || base === 120) {
			const end = afterWhile(source, digits + 2, base === 120 ? isHex : isDigit);
			return {end, isFloat: false, isPlain: false};
		}
	}

	const whole = afterWhile(source, digits, isDigit);

	if (source.charCodeAt(whole) !== DOT) {
		return {end: whole, isFloat: false, isPlain: true};
	}

	const fraction = afterWhile(source, whole + 1, isDigit);

	if (source.charCodeAt(fraction) !== 101) {
		return {end: fraction, isFloat: true, isPlain: true};
	}

	const exponent = source.charCodeAt(fraction + 1) === MINUS ? fraction + 2 : fraction + 1;
	return {end: afterWhile(source, exponent, isDigit), isFloat: true, isPlain: true};
};

const stringEnd = (source: string, from: number): number => {
	let at = from;

	while (at < source.length) {
		const code = source.charCodeAt(at);

		if (code === QUOTE) {
			return at;
		}

		at += code === BACKSLASH ? 2 : 1;
	}

	return -1;
};

/** Reads a sign, as its kind and how long it is, packed into a number. */
const signAt = (source: string, at: number): number => {
	const two = (kind: number): number => kind * 4 + 2;
	const next = source.charCodeAt(at + 1);

	switch (source.charCodeAt(at)) {
		case 40:
			return T.leftParen * 4 + 1;
		case 41:
			return T.rightParen * 4 + 1;
		case 123:
			return T.leftBrace * 4 + 1;
		case 125:
			return T.rightBrace * 4 + 1;
		case 91:
			return T.leftSquare * 4 + 1;
		case 93:
			return T.rightSquare * 4 + 1;
		case 64:
			return T.at * 4 + 1;
		case 58:
			return T.colon * 4 + 1;
		case 44:
			return T.comma * 4 + 1;
		case 35:
			return T.hash * 4 + 1;
		case 37:
			return T.percent * 4 + 1;
		case DOT:
			return next === DOT ? two(T.dotDot) : T.dot * 4 + 1;
		case 33:
			return next === EQUAL ? two(T.notEqual) : T.bang * 4 + 1;
		case EQUAL:
			return next === EQUAL ? two(T.equalEqual) : T.equal * 4 + 1;
		case BAR:
			return next === GREATER ? two(T.pipe) : next === BAR ? two(T.or) : T.vbar * 4 + 1;
		case 38:
			return next === 38 ? two(T.and) : T.unexpected * 4 + 1;
		case LESS:
			if (next === EQUAL) {
				return source.charCodeAt(at + 2) === DOT ? T.lessEqualDot * 4 + 3 : two(T.lessEqual);
			}

			return next === LESS
				? two(T.lessLess)
				: next === MINUS
					? two(T.leftArrow)
					: next === GREATER
						? two(T.lessGreater)
						: next === DOT
							? two(T.lessDot)
							: T.less * 4 + 1;
		case GREATER:
			if (next === EQUAL) {
				return source.charCodeAt(at + 2) === DOT ? T.greaterEqualDot * 4 + 3 : two(T.greaterEqual);
			}

			return next === GREATER
				? two(T.greaterGreater)
				: next === DOT
					? two(T.greaterDot)
					: T.greater * 4 + 1;
		case 43:
			return next === DOT ? two(T.plusDot) : T.plus * 4 + 1;
		case MINUS:
			return next === GREATER
				? two(T.rightArrow)
				: next === DOT
					? two(T.minusDot)
					: T.minus * 4 + 1;
		case 42:
			return next === DOT ? two(T.starDot) : T.star * 4 + 1;
		case SLASH:
			return next === DOT ? two(T.slashDot) : T.slash * 4 + 1;
		default:
			return T.unexpected * 4 + 1;
	}
};

export const tokensIn = (source: string): Tokens => {
	const length = source.length;
	const kinds = new Uint8Array(length + 1);
	const starts = new Uint32Array(length + 1);
	const ends = new Uint32Array(length + 1);
	const texts: string[] = [];
	let count = 0;
	let at = 0;
	// After a name or a number a minus is always an operator, and after a dot
	// what's next is a tuple's index rather than a fraction.
	let isAfterValue = false;
	let isAfterDot = false;

	while (at < length) {
		const start = at;
		const code = source.charCodeAt(start);
		const found = classOf(code);
		let kind: number = T.unexpected;
		let text = '';
		let isValue = false;
		let isDot = false;

		if (found === SPACE) {
			at = start + 1;
			isAfterValue = false;
			isAfterDot = false;
			continue;
		}

		if (found === LOWER) {
			at = afterWhile(source, start + 1, isNamePart);
			text = source.slice(start, at);
			kind = KEYWORDS.get(text) ?? T.name;
			isValue = true;
		} else if (found === UPPER) {
			at = afterWhile(source, start + 1, isUpperNamePart);
			text = source.slice(start, at);
			kind = T.upperName;
		} else if (found === DIGIT && isAfterDot) {
			at = afterWhile(source, start, isDigit);
			text = source.slice(start, at);
			kind = T.int;
		} else if (
			found === DIGIT ||
			(code === MINUS && !isAfterValue && classOf(source.charCodeAt(start + 1)) === DIGIT)
		) {
			const {end, isFloat, isPlain} = numberFrom(source, start);
			at = end;
			text = source.slice(start, at);
			kind = isFloat ? T.float : T.int;
			isValue = isPlain;
		} else if (found === UNDERSCORE) {
			at = afterWhile(source, start + 1, isNamePart);
			text = source.slice(start + 1, at);
			kind = T.discard;
		} else if (code === QUOTE) {
			const end = stringEnd(source, start + 1);
			at = end === -1 ? length : end + 1;
			text = source.slice(start + 1, at - 1);
			kind = end === -1 ? T.unexpected : T.string;
		} else if (code === SLASH && source.charCodeAt(start + 1) === SLASH) {
			const end = source.indexOf('\n', start);
			at = end === -1 ? length : end;
			isAfterValue = false;
			isAfterDot = false;
			continue;
		} else if (code === MINUS && isAfterValue) {
			at = start + 1;
			kind = T.minus;
		} else {
			const sign = signAt(source, start);
			at = start + (sign % 4);
			kind = Math.floor(sign / 4);
			isDot = kind === T.dot;
		}

		kinds[count] = kind;
		starts[count] = start;
		ends[count] = at;
		texts.push(text);
		count += 1;
		isAfterValue = isValue;
		isAfterDot = isDot;
	}

	kinds[count] = T.end;
	starts[count] = length;
	ends[count] = length;
	texts.push('');

	return {kinds, starts, ends, texts};
};

/** Which line some source is on at a place, counting from one. */
export const lineAt = (source: string, at: number): number => {
	let line = 1;

	for (
		let index = source.indexOf('\n');
		index !== -1 && index < at;
		index = source.indexOf('\n', index + 1)
	) {
		line += 1;
	}

	return line;
};

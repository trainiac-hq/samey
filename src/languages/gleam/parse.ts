import {unfold} from '../../unfold.ts';
import type {
	AssignmentName,
	Attribute,
	BinaryOperator,
	BitArraySize,
	Clause,
	Expression,
	Field,
	FnParameter,
	FunctionParameter,
	Import,
	Module,
	Pattern,
	RecordUpdateField,
	Segment,
	SegmentOption,
	Span,
	Statement,
	Type,
	Unqualified,
	UsePattern,
	Variant,
	VariantField,
} from './ast.ts';
import {T, tokensIn, type Tokens} from './tokens.ts';

/** Where reading has got to. */
type Parser = Tokens & {at: number};

/** What's thrown where the source isn't Gleam. */
type Unexpected = {readonly tag: 'unexpected'; readonly at: number};

const kind = (p: Parser, ahead = 0): number => p.kinds[p.at + ahead] ?? T.end;
const text = (p: Parser, ahead = 0): string => p.texts[p.at + ahead] ?? '';
const start = (p: Parser): number => p.starts[p.at] ?? 0;

const unexpected = (p: Parser): never => {
	const thrown: Unexpected = {tag: 'unexpected', at: start(p)};
	// oxlint-disable-next-line typescript/only-throw-error -- it's caught where reading began
	throw thrown;
};

const expect = (p: Parser, wanted: number): void => {
	if (kind(p) !== wanted) {
		unexpected(p);
	}

	p.at += 1;
};

/** Takes the text of a token of some kind. */
const take = (p: Parser, wanted: number): string => {
	const found = text(p);
	expect(p, wanted);
	return found;
};

/** Takes a token if it's what's next. */
const skip = (p: Parser, wanted: number): boolean => {
	const is = kind(p) === wanted;
	p.at += is ? 1 : 0;
	return is;
};

/** From a place to the end of the last token taken. */
const from = (first: number, p: Parser): Span => ({start: first, end: p.ends[p.at - 1] ?? first});

const token = (p: Parser): Span => ({start: start(p), end: p.ends[p.at] ?? 0});

/** What's between commas, up to what ends it. */
const separated = <I>(p: Parser, parse: (p: Parser) => I, final: number): I[] => {
	const next = (): I | null => {
		if (skip(p, final)) {
			return null;
		}

		const item = parse(p);

		if (!skip(p, T.comma) && kind(p) !== final) {
			unexpected(p);
		}

		return item;
	};

	return unfold(next(), next);
};

/** One or more, with something between them. */
const delimited = <I>(p: Parser, parse: (p: Parser) => I, between: number): I[] =>
	unfold<I>(parse(p), () => (skip(p, between) ? parse(p) : null));

const until = <I>(p: Parser, parse: (p: Parser) => I, final: number): I[] => {
	const next = (): I | null => (skip(p, final) ? null : parse(p));
	return unfold(next(), next);
};

type Listed<I> = {readonly elements: readonly I[]; readonly rest: I | null};

/** A list's elements and what it ends with. `nothing` is what `..` alone means. */
const listed = <I>(
	p: Parser,
	parse: (p: Parser) => I,
	nothing: ((span: Span) => I) | null,
): Listed<I> => {
	const tail: {rest: I | null} = {rest: null};
	const spread = (): void => {
		const at = start(p);
		p.at += 1;

		if (kind(p) !== T.rightSquare) {
			tail.rest = parse(p);
		} else if (nothing) {
			tail.rest = nothing({start: at, end: at + 1});
		} else {
			unexpected(p);
		}

		expect(p, T.rightSquare);
	};
	const next = (): I | null => {
		if (skip(p, T.rightSquare)) {
			return null;
		}

		if (kind(p) === T.dotDot) {
			spread();
			return null;
		}

		const item = parse(p);

		if (!skip(p, T.comma) && kind(p) !== T.rightSquare) {
			unexpected(p);
		}

		return item;
	};

	const elements = unfold(next(), next);
	return {elements, rest: tail.rest};
};

// Types.

const type = (p: Parser): Type => {
	const first = start(p);

	switch (kind(p)) {
		case T.fn: {
			p.at += 1;
			expect(p, T.leftParen);
			const parameters = separated(p, type, T.rightParen);
			expect(p, T.rightArrow);
			const returns = type(p);
			return {tag: 'FunctionType', location: from(first, p), parameters, returns};
		}
		case T.hash: {
			p.at += 1;
			expect(p, T.leftParen);
			const elements = separated(p, type, T.rightParen);
			return {tag: 'TupleType', location: from(first, p), elements};
		}
		case T.discard:
			return {tag: 'HoleType', location: token(p), name: take(p, T.discard)};
		case T.name:
			return kind(p, 1) === T.dot
				? namedType(p, first, qualifier(p))
				: {tag: 'VariableType', location: token(p), name: take(p, T.name)};
		default:
			return namedType(p, first, null);
	}
};

/** The `module.` before a name. */
const qualifier = (p: Parser): string => {
	const module = take(p, T.name);
	expect(p, T.dot);
	return module;
};

const namedType = (p: Parser, first: number, module: string | null): Type => {
	const name = take(p, T.upperName);
	const parameters = skip(p, T.leftParen) ? separated(p, type, T.rightParen) : [];
	return {tag: 'NamedType', location: from(first, p), name, module, parameters};
};

const annotation = (p: Parser): Type | null => (skip(p, T.colon) ? type(p) : null);

const returnType = (p: Parser): Type | null => (skip(p, T.rightArrow) ? type(p) : null);

// Names and fields.

const assignmentName = (p: Parser): AssignmentName =>
	kind(p) === T.discard
		? {name: take(p, T.discard), isDiscarded: true}
		: {name: take(p, T.name), isDiscarded: false};

const field = <I>(p: Parser, parse: (p: Parser) => I): Field<I> => {
	if (kind(p) !== T.name || kind(p, 1) !== T.colon) {
		return {tag: 'UnlabelledField', item: parse(p)};
	}

	const first = start(p);
	const label = take(p, T.name);
	p.at += 1;
	const location = from(first, p);

	return kind(p) === T.comma || kind(p) === T.rightParen
		? {tag: 'ShorthandField', label, location}
		: {tag: 'LabelledField', label, labelLocation: location, item: parse(p)};
};

// Bits.

const SYNONYMS = new Map([
	['binary', 'bytes'],
	['bit_string', 'bits'],
]);

const segmentOption = <S>(p: Parser, size: (p: Parser) => S): SegmentOption<S> => {
	if (kind(p) === T.int) {
		return {tag: 'SizeNumber', value: take(p, T.int)};
	}

	const name = take(p, T.name);

	if (!skip(p, T.leftParen)) {
		return {tag: 'Named', name: SYNONYMS.get(name) ?? name};
	}

	const option: SegmentOption<S> =
		name === 'unit' ? {tag: 'Unit', value: take(p, T.int)} : {tag: 'Size', value: size(p)};
	expect(p, T.rightParen);
	return option;
};

const segment =
	<V, S>(value: (p: Parser) => V, size: (p: Parser) => S) =>
	(p: Parser): Segment<V, S> => ({
		value: value(p),
		options: skip(p, T.colon) ? delimited(p, each => segmentOption(each, size), T.minus) : [],
	});

const sizeUnit = (p: Parser): BitArraySize => {
	const first = start(p);

	switch (kind(p)) {
		case T.name:
			return {tag: 'BitArraySizeVariable', location: token(p), name: take(p, T.name)};
		case T.int:
			return {tag: 'BitArraySizeInt', location: token(p), value: take(p, T.int)};
		default: {
			expect(p, T.leftBrace);
			const inner = sizeFrom(p, 0);
			expect(p, T.rightBrace);
			return {tag: 'BitArraySizeBlock', location: from(first, p), inner};
		}
	}
};

const sizeFrom = (p: Parser, least: number): BitArraySize => {
	const first = sizeUnit(p);
	const all = unfold<BitArraySize>(first, left => {
		const found = OPERATORS.get(kind(p));

		if (!found || found.precedence <= least) {
			return null;
		}

		p.at += 1;
		const right = sizeFrom(p, found.precedence);
		return {
			tag: 'BitArraySizeBinaryOperator',
			location: {start: left.location.start, end: right.location.end},
			operator: found.operator,
			left,
			right,
		};
	});
	return all.at(-1) ?? first;
};

const size = (p: Parser): BitArraySize => sizeFrom(p, 0);

// Patterns.

type PatternArguments = {
	readonly fields: ReadonlyArray<Field<Pattern>>;
	readonly withSpread: boolean;
};

const patternArguments = (p: Parser): PatternArguments => {
	const spread = {is: false};
	const next = (): Field<Pattern> | null => {
		if (skip(p, T.rightParen)) {
			return null;
		}

		if (skip(p, T.dotDot)) {
			spread.is = true;
			p.at += kind(p) === T.comma ? 1 : 0;
			expect(p, T.rightParen);
			return null;
		}

		const item = field(p, pattern);

		if (!skip(p, T.comma) && kind(p) !== T.rightParen) {
			unexpected(p);
		}

		return item;
	};

	const fields = unfold(next(), next);
	return {fields, withSpread: spread.is};
};

const variantPattern = (p: Parser, first: number, module: string | null): Pattern => {
	const constructor_ = take(p, T.upperName);
	const {fields, withSpread} = skip(p, T.leftParen)
		? patternArguments(p)
		: {fields: [], withSpread: false};

	return {
		tag: 'PatternVariant',
		location: from(first, p),
		module,
		constructor_,
		arguments: fields,
		withSpread,
	};
};

const stringPattern = (p: Parser): Pattern => {
	const first = start(p);
	const isNamed =
		kind(p, 1) === T.as &&
		(kind(p, 2) === T.name || kind(p, 2) === T.discard) &&
		kind(p, 3) === T.lessGreater;
	const isPrefix = isNamed || kind(p, 1) === T.lessGreater;
	const location = token(p);
	const value = take(p, T.string);

	if (!isPrefix) {
		return {tag: 'PatternString', location, value};
	}

	p.at += isNamed ? 1 : 0;
	const prefixName = isNamed ? assignmentName(p) : null;
	expect(p, T.lessGreater);
	const restName = assignmentName(p);
	return {
		tag: 'PatternConcatenate',
		location: from(first, p),
		prefix: value,
		prefixName,
		restName,
	};
};

const patternUnit = (p: Parser): Pattern => {
	const first = start(p);

	switch (kind(p)) {
		case T.upperName:
			return variantPattern(p, first, null);
		case T.name:
			return kind(p, 1) === T.dot
				? variantPattern(p, first, qualifier(p))
				: {tag: 'PatternVariable', location: token(p), name: take(p, T.name)};
		case T.string:
			return stringPattern(p);
		case T.int:
			return {tag: 'PatternInt', location: token(p), value: take(p, T.int)};
		case T.float:
			return {tag: 'PatternFloat', location: token(p), value: take(p, T.float)};
		case T.discard:
			return {tag: 'PatternDiscard', location: token(p), name: take(p, T.discard)};
		case T.leftSquare: {
			p.at += 1;
			const {elements, rest} = listed<Pattern>(p, pattern, location => ({
				tag: 'PatternDiscard',
				location,
				name: '',
			}));
			return {tag: 'PatternList', location: from(first, p), elements, tail: rest};
		}
		case T.hash: {
			p.at += 1;
			expect(p, T.leftParen);
			const elements = separated(p, pattern, T.rightParen);
			return {tag: 'PatternTuple', location: from(first, p), elements};
		}
		case T.lessLess: {
			p.at += 1;
			const segments = separated(p, segment(pattern, size), T.greaterGreater);
			return {tag: 'PatternBitString', location: from(first, p), segments};
		}
		default:
			return unexpected(p);
	}
};

const pattern = (p: Parser): Pattern => {
	const found = patternUnit(p);

	if (kind(p) !== T.as || kind(p, 1) !== T.name) {
		return found;
	}

	p.at += 1;
	const name = take(p, T.name);
	return {
		tag: 'PatternAssignment',
		location: from(found.location.start, p),
		pattern: found,
		name,
	};
};

// Expressions.

type Operation = {readonly operator: BinaryOperator; readonly precedence: number};

const OPERATORS = new Map<number, Operation>([
	[T.or, {operator: 'Or', precedence: 1}],
	[T.and, {operator: 'And', precedence: 2}],
	[T.equalEqual, {operator: 'Eq', precedence: 3}],
	[T.notEqual, {operator: 'NotEq', precedence: 3}],
	[T.less, {operator: 'LtInt', precedence: 4}],
	[T.lessEqual, {operator: 'LtEqInt', precedence: 4}],
	[T.lessDot, {operator: 'LtFloat', precedence: 4}],
	[T.lessEqualDot, {operator: 'LtEqFloat', precedence: 4}],
	[T.greater, {operator: 'GtInt', precedence: 4}],
	[T.greaterEqual, {operator: 'GtEqInt', precedence: 4}],
	[T.greaterDot, {operator: 'GtFloat', precedence: 4}],
	[T.greaterEqualDot, {operator: 'GtEqFloat', precedence: 4}],
	[T.lessGreater, {operator: 'Concatenate', precedence: 5}],
	[T.pipe, {operator: 'Pipe', precedence: 6}],
	[T.plus, {operator: 'AddInt', precedence: 7}],
	[T.plusDot, {operator: 'AddFloat', precedence: 7}],
	[T.minus, {operator: 'SubInt', precedence: 7}],
	[T.minusDot, {operator: 'SubFloat', precedence: 7}],
	[T.star, {operator: 'MultInt', precedence: 8}],
	[T.starDot, {operator: 'MultFloat', precedence: 8}],
	[T.slash, {operator: 'DivInt', precedence: 8}],
	[T.slashDot, {operator: 'DivFloat', precedence: 8}],
	[T.percent, {operator: 'RemainderInt', precedence: 8}],
]);

const expressionFrom = (p: Parser, least: number, isAfterPipe: boolean): Expression => {
	const first = unit(p, isAfterPipe);
	const all = unfold<Expression>(first, left => {
		const found = OPERATORS.get(kind(p));

		if (!found || found.precedence <= least) {
			return null;
		}

		p.at += 1;
		const right = expressionFrom(p, found.precedence, found.operator === 'Pipe');
		return {
			tag: 'BinaryOperator',
			location: {start: left.location.start, end: right.location.end},
			operator: found.operator,
			left,
			right,
		};
	});
	return all.at(-1) ?? first;
};

const expression = (p: Parser): Expression => expressionFrom(p, 0, false);

/** An expression after `as`, if there is one. */
const message = (p: Parser): Expression | null => (skip(p, T.as) ? expression(p) : null);

const isRecordUpdate = (p: Parser): boolean =>
	kind(p) === T.upperName && kind(p, 1) === T.leftParen && kind(p, 2) === T.dotDot;

const isQualifiedRecordUpdate = (p: Parser): boolean =>
	kind(p) === T.name &&
	kind(p, 1) === T.dot &&
	kind(p, 2) === T.upperName &&
	kind(p, 3) === T.leftParen &&
	kind(p, 4) === T.dotDot;

const recordUpdateField = (p: Parser): RecordUpdateField => {
	const label = take(p, T.name);
	expect(p, T.colon);
	const isShort = kind(p) === T.comma || kind(p) === T.rightParen;
	return {label, item: isShort ? null : expression(p)};
};

const recordUpdate = (p: Parser, first: number, module: string | null): Expression => {
	const constructor_ = take(p, T.upperName);
	p.at += 2;
	const record = expression(p);
	const hasFields = skip(p, T.comma);

	if (!hasFields) {
		expect(p, T.rightParen);
	}

	const fields = hasFields ? separated(p, recordUpdateField, T.rightParen) : [];
	return {tag: 'RecordUpdate', location: from(first, p), module, constructor_, record, fields};
};

const clause = (p: Parser): Clause => {
	const patterns = delimited(p, each => delimited(each, pattern, T.comma), T.vbar);
	const guard = skip(p, T.if) ? expression(p) : null;
	expect(p, T.rightArrow);
	return {patterns, guard, body: expression(p)};
};

const fnParameter = (p: Parser): FnParameter => ({name: assignmentName(p), type: annotation(p)});

/** The start of an expression, before anything that's done to it. */
const unitAlone = (p: Parser, isAfterPipe: boolean): Expression => {
	const first = start(p);

	switch (kind(p)) {
		case T.upperName:
			return isRecordUpdate(p)
				? recordUpdate(p, first, null)
				: {tag: 'Variable', location: token(p), name: take(p, T.upperName)};
		case T.name:
			return isQualifiedRecordUpdate(p)
				? recordUpdate(p, first, qualifier(p))
				: {tag: 'Variable', location: token(p), name: take(p, T.name)};
		case T.int:
			return {tag: 'Int', location: token(p), value: take(p, T.int)};
		case T.float:
			return {tag: 'Float', location: token(p), value: take(p, T.float)};
		case T.string:
			return {tag: 'String', location: token(p), value: take(p, T.string)};
		case T.fn: {
			p.at += 1;
			expect(p, T.leftParen);
			const parameters = separated(p, fnParameter, T.rightParen);
			const returns = returnType(p);
			expect(p, T.leftBrace);
			const body = until(p, statement, T.rightBrace);
			return {tag: 'Fn', location: from(first, p), parameters, returns, body};
		}
		case T.case: {
			p.at += 1;
			const subjects = delimited(p, expression, T.comma);
			expect(p, T.leftBrace);
			const clauses = until(p, clause, T.rightBrace);
			return {tag: 'Case', location: from(first, p), subjects, clauses};
		}
		case T.panic:
		case T.todo: {
			const tag = kind(p) === T.panic ? 'Panic' : 'Todo';
			p.at += 1;
			const said = message(p);
			return {tag, location: from(first, p), message: said};
		}
		case T.leftSquare: {
			p.at += 1;
			const {elements, rest} = listed(p, expression, null);
			return {tag: 'List', location: from(first, p), elements, rest};
		}
		case T.hash: {
			p.at += 1;
			expect(p, T.leftParen);
			const elements = separated(p, expression, T.rightParen);
			return {tag: 'Tuple', location: from(first, p), elements};
		}
		case T.bang:
		case T.minus: {
			const tag = kind(p) === T.bang ? 'NegateBool' : 'NegateInt';
			p.at += 1;
			const value = unit(p, false);
			return {tag, location: {start: first, end: value.location.end}, value};
		}
		case T.leftBrace: {
			p.at += 1;
			const statements = until(p, statement, T.rightBrace);
			return {tag: 'Block', location: from(first, p), statements};
		}
		case T.lessLess: {
			p.at += 1;
			const segments = separated(p, segment(expression, expression), T.greaterGreater);
			return {tag: 'BitString', location: from(first, p), segments};
		}
		case T.echo: {
			p.at += 1;
			// In a pipeline it's what comes down the pipe that's shown.
			const shown = isAfterPipe ? null : expression(p);
			const said = message(p);
			return {tag: 'Echo', location: from(first, p), expression: shown, message: said};
		}
		default:
			return unexpected(p);
	}
};

type Argument =
	| {readonly tag: 'field'; readonly field: Field<Expression>}
	| {readonly tag: 'hole'; readonly label: string | null};

const isHole = (p: Parser, ahead: number): boolean =>
	kind(p, ahead) === T.discard && text(p, ahead) === '';

const argument = (p: Parser): Argument => {
	if (isHole(p, 0)) {
		p.at += 1;
		return {tag: 'hole', label: null};
	}

	if (kind(p) === T.name && kind(p, 1) === T.colon && isHole(p, 2)) {
		const label = take(p, T.name);
		p.at += 2;
		return {tag: 'hole', label};
	}

	return {tag: 'field', field: field(p, expression)};
};

const fieldsOf = (all: readonly Argument[]): Array<Field<Expression>> =>
	all.flatMap(each => (each.tag === 'field' ? [each.field] : []));

const call = (p: Parser, callee: Expression): Expression => {
	const all = separated(p, argument, T.rightParen);
	const at = all.findIndex(each => each.tag === 'hole');
	const hole = all[at];
	const location = from(callee.location.start, p);

	return hole?.tag === 'hole'
		? {
				tag: 'FnCapture',
				location,
				label: hole.label,
				function: callee,
				before: fieldsOf(all.slice(0, at)),
				after: fieldsOf(all.slice(at + 1)),
			}
		: {tag: 'Call', location, function: callee, arguments: fieldsOf(all)};
};

/** What's done to an expression straight after it, if anything is. */
const donTo = (p: Parser, before: Expression): Expression | null => {
	if (skip(p, T.leftParen)) {
		return call(p, before);
	}

	const next = kind(p, 1);

	if (kind(p) !== T.dot || (next !== T.name && next !== T.upperName && next !== T.int)) {
		return null;
	}

	p.at += 1;
	const name = take(p, next);
	const location = from(before.location.start, p);

	return next === T.int
		? {tag: 'TupleIndex', location, tuple: before, index: Number(name.replaceAll('_', ''))}
		: {tag: 'FieldAccess', location, container: before, label: name};
};

const unit = (p: Parser, isAfterPipe: boolean): Expression => {
	const first = unitAlone(p, isAfterPipe);
	return unfold<Expression>(first, before => donTo(p, before)).at(-1) ?? first;
};

// Statements.

const usePattern = (p: Parser): UsePattern => ({pattern: pattern(p), annotation: annotation(p)});

const statement = (p: Parser): Statement => {
	const first = start(p);

	switch (kind(p)) {
		case T.let: {
			p.at += 1;
			const isAssert = skip(p, T.assert);
			const bound = pattern(p);
			const typed = annotation(p);
			expect(p, T.equal);
			const value = expression(p);
			const said = isAssert ? message(p) : null;
			return {
				tag: 'Assignment',
				location: from(first, p),
				isAssert,
				message: said,
				pattern: bound,
				annotation: typed,
				value,
			};
		}
		case T.use: {
			p.at += 1;
			const patterns = kind(p) === T.leftArrow ? [] : delimited(p, usePattern, T.comma);
			expect(p, T.leftArrow);
			const called = expression(p);
			return {tag: 'Use', location: from(first, p), patterns, function: called};
		}
		case T.assert: {
			p.at += 1;
			const asserted = expression(p);
			const said = message(p);
			return {tag: 'Assert', location: from(first, p), expression: asserted, message: said};
		}
		default:
			return {tag: 'Expression', expression: expression(p)};
	}
};

// Definitions.

const attribute = (p: Parser): Attribute => {
	const name = take(p, T.name);
	return {
		name,
		arguments: skip(p, T.leftParen) ? separated(p, expression, T.rightParen) : [],
	};
};

const attributes = (p: Parser): Attribute[] => {
	const next = (): Attribute | null => (skip(p, T.at) ? attribute(p) : null);
	return unfold(next(), next);
};

const unqualified = (p: Parser): Unqualified & {readonly isType: boolean} => {
	const isType = skip(p, T.type);
	const wanted = kind(p) === T.name ? T.name : T.upperName;
	const name = take(p, wanted);
	return {name, isType, alias: skip(p, T.as) ? take(p, wanted) : null};
};

const importFrom = (p: Parser, first: number): Import => {
	const module = delimited(p, each => take(each, T.name), T.slash).join('/');
	const isOpen = skip(p, T.dot);

	if (isOpen) {
		expect(p, T.leftBrace);
	}

	const all = isOpen ? separated(p, unqualified, T.rightBrace) : [];
	const alias = skip(p, T.as) ? assignmentName(p) : null;
	const only = (isType: boolean): Unqualified[] =>
		all.filter(each => each.isType === isType).map(each => ({name: each.name, alias: each.alias}));

	return {location: from(first, p), module, alias, types: only(true), values: only(false)};
};

const functionParameter = (p: Parser): FunctionParameter => {
	const isLabelled = kind(p) === T.name && (kind(p, 1) === T.name || kind(p, 1) === T.discard);
	const label = isLabelled ? take(p, T.name) : null;
	return {label, name: assignmentName(p), type: annotation(p)};
};

const variantField = (p: Parser): VariantField => {
	const isLabelled = kind(p) === T.name && kind(p, 1) === T.colon;
	const label = isLabelled ? take(p, T.name) : null;
	p.at += isLabelled ? 1 : 0;
	return {label, item: type(p)};
};

const variant = (p: Parser): Variant => ({
	attributes: attributes(p),
	name: take(p, T.upperName),
	fields: skip(p, T.leftParen) ? separated(p, variantField, T.rightParen) : [],
});

/** A module as it's being read. */
type Building = {readonly [key in keyof Module]: Array<Module[key][number]>};

type Starting = {
	readonly first: number;
	readonly isPublic: boolean;
	readonly marks: readonly Attribute[];
	readonly module: Building;
};

const readFunction = (p: Parser, {first, isPublic, marks, module}: Starting): void => {
	const name = take(p, T.name);
	expect(p, T.leftParen);
	const parameters = separated(p, functionParameter, T.rightParen);
	const returns = returnType(p);
	const body = skip(p, T.leftBrace) ? until(p, statement, T.rightBrace) : [];

	module.functions.push({
		attributes: marks,
		definition: {location: from(first, p), name, isPublic, parameters, returns, body},
	});
};

const readConstant = (p: Parser, {first, isPublic, marks, module}: Starting): void => {
	const name = take(p, T.name);
	const typed = annotation(p);
	expect(p, T.equal);
	const value = expression(p);

	module.constants.push({
		attributes: marks,
		definition: {location: from(first, p), name, isPublic, annotation: typed, value},
	});
};

const readType = (
	p: Parser,
	{first, isPublic, marks, module}: Starting,
	isOpaque: boolean,
): void => {
	const name = take(p, T.upperName);
	const parameters = skip(p, T.leftParen)
		? separated(p, each => take(each, T.name), T.rightParen)
		: [];

	if (skip(p, T.equal)) {
		const aliased = type(p);
		module.typeAliases.push({
			attributes: marks,
			definition: {location: from(first, p), name, isPublic, parameters, aliased},
		});
		return;
	}

	const variants = skip(p, T.leftBrace) ? until(p, variant, T.rightBrace) : [];
	module.customTypes.push({
		attributes: marks,
		definition: {location: from(first, p), name, isPublic, isOpaque, parameters, variants},
	});
};

const readDefinition = (p: Parser, module: Building): void => {
	const marks = attributes(p);
	const first = start(p);

	if (skip(p, T.import)) {
		module.imports.push(importFrom(p, first));
		return;
	}

	const isPublic = skip(p, T.pub);
	const isOpaque = isPublic && skip(p, T.opaque);
	const starting = {first, isPublic, marks, module};

	if (isOpaque && kind(p) !== T.type) {
		unexpected(p);
	}

	switch (kind(p)) {
		case T.type:
			p.at += 1;
			readType(p, starting, isOpaque);
			break;
		case T.const:
			p.at += 1;
			readConstant(p, starting);
			break;
		default:
			expect(p, T.fn);
			readFunction(p, starting);
	}
};

type ParsedModule = {readonly tag: 'ok'; readonly module: Module} | Unexpected;

const isUnexpected = (thrown: unknown): thrown is Unexpected =>
	typeof thrown === 'object' && thrown !== null && 'tag' in thrown && thrown.tag === 'unexpected';

export const parseModule = (source: string): ParsedModule => {
	const p: Parser = {...tokensIn(source), at: 0};
	const module: Building = {
		imports: [],
		functions: [],
		constants: [],
		customTypes: [],
		typeAliases: [],
	};
	const next = (): true | null => {
		if (kind(p) === T.end) {
			return null;
		}

		readDefinition(p, module);
		return true;
	};

	try {
		unfold(next(), next);
		return {tag: 'ok', module};
	} catch (thrown) {
		if (isUnexpected(thrown)) {
			return thrown;
		}

		throw thrown;
	}
};

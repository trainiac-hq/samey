import type * as ast from '../../src/languages/gleam/ast.ts';
import {parseModule} from '../../src/languages/gleam/parse.ts';
import * as glance from './glance.js';

const some = <T>(option: glance.Option<T>): T | null => (option.tag === 'Some' ? option[0] : null);

const map = <T, U>(list: glance.List<T>, change: (value: T) => U): U[] =>
	list.toArray().map(value => change(value));

const maybe = <T, U>(option: glance.Option<T>, change: (value: T) => U): U | null => {
	const value = some(option);
	return value === null ? null : change(value);
};

const span = ({start, end}: glance.Span): ast.Span => ({start, end});

const assignmentName = (name: glance.AssignmentName): ast.AssignmentName => ({
	name: name[0],
	isDiscarded: name.tag === 'Discarded',
});

const type = (node: glance.Type): ast.Type => {
	const location = span(node.location);

	switch (node.tag) {
		case 'NamedType':
			return {
				tag: node.tag,
				location,
				name: node.name,
				module: some(node.module),
				parameters: map(node.parameters, type),
			};
		case 'TupleType':
			return {tag: node.tag, location, elements: map(node.elements, type)};
		case 'FunctionType':
			return {
				tag: node.tag,
				location,
				parameters: map(node.parameters, type),
				returns: type(node.return),
			};
		case 'VariableType':
		case 'HoleType':
			return {tag: node.tag, location, name: node.name};
	}
};

const field = <T, U>(node: glance.Field<T>, change: (value: T) => U): ast.Field<U> => {
	switch (node.tag) {
		case 'LabelledField':
			return {
				tag: node.tag,
				label: node.label,
				labelLocation: span(node.label_location),
				item: change(node.item),
			};
		case 'ShorthandField':
			return {tag: node.tag, label: node.label, location: span(node.location)};
		case 'UnlabelledField':
			return {tag: node.tag, item: change(node.item)};
	}
};

const option = <T, U>(
	node: glance.SegmentOption<T>,
	change: (value: T) => U,
): ast.SegmentOption<U> => {
	switch (node.tag) {
		case 'SizeValueOption':
			return {tag: 'Size', value: change(node[0])};
		case 'SizeOption':
			return {tag: 'SizeNumber', value: String(node[0])};
		case 'UnitOption':
			return {tag: 'Unit', value: String(node[0])};
		default:
			return {
				tag: 'Named',
				name: node.tag
					.replace(/Option$/, '')
					.replace(/(?<=.)Codepoint/, '_codepoint')
					.toLowerCase(),
			};
	}
};

const SIZE_OPERATORS = new Map<string, ast.BinaryOperator>([
	['BitArraySizeAdd', 'AddInt'],
	['BitArraySizeSubtract', 'SubInt'],
	['BitArraySizeMultiply', 'MultInt'],
	['BitArraySizeDivide', 'DivInt'],
	['BitArraySizeRemainder', 'RemainderInt'],
]);

const size = (node: glance.BitArraySize): ast.BitArraySize => {
	const location = span(node.location);

	switch (node.tag) {
		case 'BitArraySizeInt':
			return {tag: node.tag, location, value: node.value};
		case 'BitArraySizeVariable':
			return {tag: node.tag, location, name: node.name};
		case 'BitArraySizeBlock':
			return {tag: node.tag, location, inner: size(node.inner)};
		case 'BitArraySizeBinaryOperator':
			return {
				tag: node.tag,
				location,
				operator: SIZE_OPERATORS.get(node.operator.tag) ?? 'AddInt',
				left: size(node.left),
				right: size(node.right),
			};
	}
};

const pattern = (node: glance.Pattern): ast.Pattern => {
	const location = span(node.location);

	switch (node.tag) {
		case 'PatternInt':
		case 'PatternFloat':
		case 'PatternString':
			return {tag: node.tag, location, value: node.value};
		case 'PatternDiscard':
		case 'PatternVariable':
			return {tag: node.tag, location, name: node.name};
		case 'PatternTuple':
			return {tag: node.tag, location, elements: map(node.elements, pattern)};
		case 'PatternList':
			return {
				tag: node.tag,
				location,
				elements: map(node.elements, pattern),
				tail: maybe(node.tail, pattern),
			};
		case 'PatternAssignment':
			return {tag: node.tag, location, pattern: pattern(node.pattern), name: node.name};
		case 'PatternConcatenate':
			return {
				tag: node.tag,
				location,
				prefix: node.prefix,
				prefixName: maybe(node.prefix_name, assignmentName),
				restName: assignmentName(node.rest_name),
			};
		case 'PatternBitString':
			return {
				tag: node.tag,
				location,
				segments: map(node.segments, ([value, options]) => ({
					value: pattern(value),
					options: map(options, each => option(each, size)),
				})),
			};
		case 'PatternVariant':
			return {
				tag: node.tag,
				location,
				module: some(node.module),
				constructor_: node.constructor$,
				arguments: map(node.arguments, each => field(each, pattern)),
				withSpread: node.with_spread,
			};
	}
};

const expression = (node: glance.Expression): ast.Expression => {
	const location = span(node.location);

	switch (node.tag) {
		case 'Int':
		case 'Float':
		case 'String':
			return {tag: node.tag, location, value: node.value};
		case 'Variable':
			return {tag: node.tag, location, name: node.name};
		case 'NegateInt':
		case 'NegateBool':
			return {tag: node.tag, location, value: expression(node.value)};
		case 'Block':
			return {tag: node.tag, location, statements: map(node.statements, statement)};
		case 'Panic':
		case 'Todo':
			return {tag: node.tag, location, message: maybe(node.message, expression)};
		case 'Tuple':
			return {tag: node.tag, location, elements: map(node.elements, expression)};
		case 'List':
			return {
				tag: node.tag,
				location,
				elements: map(node.elements, expression),
				rest: maybe(node.rest, expression),
			};
		case 'Fn':
			return {
				tag: node.tag,
				location,
				parameters: map(node.arguments, each => ({
					name: assignmentName(each.name),
					type: maybe(each.type_, type),
				})),
				returns: maybe(node.return_annotation, type),
				body: map(node.body, statement),
			};
		case 'RecordUpdate':
			return {
				tag: node.tag,
				location,
				module: some(node.module),
				constructor_: node.constructor$,
				record: expression(node.record),
				fields: map(node.fields, each => ({
					label: each.label,
					item: maybe(each.item, expression),
				})),
			};
		case 'FieldAccess':
			return {
				tag: node.tag,
				location,
				container: expression(node.container),
				label: node.label,
			};
		case 'Call':
			return {
				tag: node.tag,
				location,
				function: expression(node.function),
				arguments: map(node.arguments, each => field(each, expression)),
			};
		case 'TupleIndex':
			return {tag: node.tag, location, tuple: expression(node.tuple), index: node.index};
		case 'FnCapture':
			return {
				tag: node.tag,
				location,
				label: some(node.label),
				function: expression(node.function),
				before: map(node.arguments_before, each => field(each, expression)),
				after: map(node.arguments_after, each => field(each, expression)),
			};
		case 'BitString':
			return {
				tag: node.tag,
				location,
				segments: map(node.segments, ([value, options]) => ({
					value: expression(value),
					options: map(options, each => option(each, expression)),
				})),
			};
		case 'Case':
			return {
				tag: node.tag,
				location,
				subjects: map(node.subjects, expression),
				clauses: map(node.clauses, each => ({
					patterns: map(each.patterns, patterns => map(patterns, pattern)),
					guard: maybe(each.guard, expression),
					body: expression(each.body),
				})),
			};
		case 'BinaryOperator':
			return {
				tag: node.tag,
				location,
				operator: node.name.tag,
				left: expression(node.left),
				right: expression(node.right),
			};
		case 'Echo':
			return {
				tag: node.tag,
				location,
				expression: maybe(node.expression, expression),
				message: maybe(node.message, expression),
			};
	}
};

const statement = (node: glance.Statement): ast.Statement => {
	switch (node.tag) {
		case 'Use':
			return {
				tag: node.tag,
				location: span(node.location),
				patterns: map(node.patterns, each => ({
					pattern: pattern(each.pattern),
					annotation: maybe(each.annotation, type),
				})),
				function: expression(node.function),
			};
		case 'Assignment':
			return {
				tag: node.tag,
				location: span(node.location),
				isAssert: node.kind.tag === 'LetAssert',
				message: node.kind.tag === 'LetAssert' ? maybe(node.kind.message, expression) : null,
				pattern: pattern(node.pattern),
				annotation: maybe(node.annotation, type),
				value: expression(node.value),
			};
		case 'Assert':
			return {
				tag: node.tag,
				location: span(node.location),
				expression: expression(node.expression),
				message: maybe(node.message, expression),
			};
		case 'Expression':
			return {tag: node.tag, expression: expression(node[0])};
	}
};

const attribute = (node: glance.Attribute): ast.Attribute => ({
	name: node.name,
	arguments: map(node.arguments, expression),
});

const attributed = <T, U>(
	node: glance.Definition<T>,
	change: (value: T) => U,
): ast.Attributed<U> => ({
	attributes: map(node.attributes, attribute),
	definition: change(node.definition),
});

const unqualified = (node: glance.UnqualifiedImport): ast.Unqualified => ({
	name: node.name,
	alias: some(node.alias),
});

const isPublic = (publicity: glance.Publicity): boolean => publicity.tag === 'Public';

/** A module as glance reads it, written as ours would be. Glance gives them last first. */
const moduleFrom = (node: glance.Module): ast.Module => ({
	imports: map(node.imports, each => ({
		location: span(each.definition.location),
		module: each.definition.module,
		alias: maybe(each.definition.alias, assignmentName),
		types: map(each.definition.unqualified_types, unqualified),
		values: map(each.definition.unqualified_values, unqualified),
	})).toReversed(),
	functions: map(node.functions, each =>
		attributed(each, value => ({
			location: span(value.location),
			name: value.name,
			isPublic: isPublic(value.publicity),
			parameters: map(value.parameters, parameter => ({
				label: some(parameter.label),
				name: assignmentName(parameter.name),
				type: maybe(parameter.type_, type),
			})),
			returns: maybe(value.return, type),
			body: map(value.body, statement),
		})),
	).toReversed(),
	constants: map(node.constants, each =>
		attributed(each, value => ({
			location: span(value.location),
			name: value.name,
			isPublic: isPublic(value.publicity),
			annotation: maybe(value.annotation, type),
			value: expression(value.value),
		})),
	).toReversed(),
	customTypes: map(node.custom_types, each =>
		attributed(each, value => ({
			location: span(value.location),
			name: value.name,
			isPublic: isPublic(value.publicity),
			isOpaque: value.opaque_,
			parameters: value.parameters.toArray(),
			variants: map(value.variants, variant => ({
				attributes: map(variant.attributes, attribute),
				name: variant.name,
				fields: map(variant.fields, each_ => ({
					label: each_.tag === 'LabelledVariantField' ? each_.label : null,
					item: type(each_.item),
				})),
			})),
		})),
	).toReversed(),
	typeAliases: map(node.type_aliases, each =>
		attributed(each, value => ({
			location: span(value.location),
			name: value.name,
			isPublic: isPublic(value.publicity),
			parameters: value.parameters.toArray(),
			aliased: type(value.aliased),
		})),
	).toReversed(),
});

/** Glance counts some of a string's characters as more than one, so only starts can be trusted then. */
const written = (value: unknown, isAscii: boolean): string =>
	JSON.stringify(value, (key, each: unknown) => (key === 'end' && !isAscii ? 0 : each));

type Verdict = 'agree' | 'neither' | 'ours alone' | 'theirs alone' | 'differ';

/** Whether our parser reads some Gleam as glance does. */
export const compareParsers = (source: string): Verdict => {
	const ours = parseModule(source);
	const theirs = glance.parse(source);

	if (ours.tag === 'unexpected') {
		return theirs.tag === 'Error' ? 'neither' : 'theirs alone';
	}

	if (theirs.tag === 'Error') {
		return 'ours alone';
	}

	// oxlint-disable-next-line no-control-regex -- it's what makes it ASCII
	const isAscii = /^[\x00-\x7f]*$/.test(source);
	return written(ours.module, isAscii) === written(moduleFrom(theirs.module), isAscii)
		? 'agree'
		: 'differ';
};

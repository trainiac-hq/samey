import type {
	AssignmentName,
	Attribute,
	Attributed,
	BitArraySize,
	Capture,
	Clause,
	Constant,
	CustomType,
	Expression,
	Field,
	Fn,
	Function as FunctionNode,
	Import as ImportNode,
	Module as ModuleNode,
	Pattern,
	SegmentOption,
	Statement,
	Type,
	TypeAlias,
	Unqualified,
	UsePattern,
} from './ast.ts';
import {parseModule} from './parse.ts';
import {lineAt} from './tokens.ts';
import {usesIn, type Declared, type Import, type Parsed, type Use} from '../../module.ts';
import {
	branch,
	expression,
	itself,
	literal,
	local,
	outer,
	word,
	type Branch,
	type Span,
	type Tree,
} from '../../tree.ts';

type File = {
	/** The module each qualifier stands for. */
	readonly qualifiers: ReadonlyMap<string, string>;
	readonly values: ReadonlyMap<string, Use>;
	readonly types: ReadonlyMap<string, Use>;
	readonly bindings: {count: number};
	/** Type variables, which belong to the whole definition they're in. */
	readonly typeVariables: Map<string, number>;
	/** The definition that's being lowered. */
	readonly within: {name: string};
	/** Names in what's left out of its tree. */
	readonly besides: Use[];
};

type Scope = {
	readonly file: File;
	readonly names: ReadonlyMap<string, number>;
	readonly parent: Scope | null;
};

const optional = <T>(value: T | null): T[] => (value === null ? [] : [value]);

const within = (scope: Scope, names: readonly string[]): Scope =>
	names.length === 0
		? scope
		: {
				file: scope.file,
				names: new Map(
					names.map(name => {
						scope.file.bindings.count += 1;
						return [name, scope.file.bindings.count];
					}),
				),
				parent: scope,
			};

const find = (scope: Scope, name: string): number | undefined =>
	scope.names.get(name) ?? (scope.parent ? find(scope.parent, name) : undefined);

const spanning = (trees: readonly Tree[], otherwise: Span): Span => {
	const first = trees[0];
	const last = trees.at(-1);

	return first && last ? {start: first.start, end: last.end} : otherwise;
};

const part = (kind: string, text: string, children: readonly Tree[], span: Span): Branch =>
	branch('part', kind, text, children, span);

// Names.

const outside = (use: Use, span: Span): Tree => outer(use.name, use.from, span);

const valueNamed = (name: string, span: Span, scope: Scope): Tree => {
	const binding = find(scope, name);

	if (binding !== undefined) {
		return local(name, binding, span);
	}

	const imported = scope.file.values.get(name);
	return imported
		? outside(imported, span)
		: name === scope.file.within.name
			? itself(name, span)
			: outer(name, '', span);
};

const constructorNamed = (module: string | null, name: string, span: Span, scope: Scope): Tree => {
	const from = optional(module).map(
		qualifier => scope.file.qualifiers.get(qualifier) ?? qualifier,
	)[0];

	return from === undefined ? valueNamed(name, span, scope) : outside({name, from}, span);
};

const namesOfAssignment = ({name, isDiscarded}: AssignmentName): string[] =>
	isDiscarded ? [] : [name];

const patternNames = (pattern: Pattern): string[] => {
	switch (pattern.tag) {
		case 'PatternVariable':
			return [pattern.name];
		case 'PatternTuple':
			return pattern.elements.flatMap(patternNames);
		case 'PatternList':
			return [...pattern.elements, ...optional(pattern.tail)].flatMap(patternNames);
		case 'PatternAssignment':
			return [...patternNames(pattern.pattern), pattern.name];
		case 'PatternConcatenate':
			return [...optional(pattern.prefixName), pattern.restName].flatMap(namesOfAssignment);
		case 'PatternBitString':
			return pattern.segments.flatMap(segment => patternNames(segment.value));
		case 'PatternVariant':
			return pattern.arguments.flatMap(field => {
				switch (field.tag) {
					case 'LabelledField':
					case 'UnlabelledField':
						return patternNames(field.item);
					case 'ShorthandField':
						return [field.label];
				}
			});
		case 'PatternInt':
		case 'PatternFloat':
		case 'PatternString':
		case 'PatternDiscard':
			return [];
	}
};

// Types.

const lowerType = (type: Type, scope: Scope): Tree => {
	const span = type.location;

	switch (type.tag) {
		case 'NamedType': {
			const from = optional(type.module).map(
				qualifier => scope.file.qualifiers.get(qualifier) ?? qualifier,
			)[0];
			const imported = scope.file.types.get(type.name);
			const name =
				from !== undefined
					? outside({name: type.name, from}, span)
					: imported
						? outside(imported, span)
						: outer(type.name, '', span);
			const args = type.parameters.map(parameter => lowerType(parameter, scope));
			return args.length === 0
				? name
				: branch('type', 'type with arguments', '', [name, ...args], span);
		}
		case 'TupleType':
			return branch(
				'type',
				'tuple',
				'',
				type.elements.map(element => lowerType(element, scope)),
				span,
			);
		case 'FunctionType':
			return branch(
				'type',
				'function type',
				'',
				[...type.parameters, type.returns].map(each => lowerType(each, scope)),
				span,
			);
		case 'VariableType': {
			const known = scope.file.typeVariables.get(type.name);

			if (known !== undefined) {
				return local(type.name, known, span);
			}

			scope.file.bindings.count += 1;
			scope.file.typeVariables.set(type.name, scope.file.bindings.count);
			return local(type.name, scope.file.bindings.count, span);
		}
		case 'HoleType':
			return word('_', span);
	}
};

const typed = (tree: Tree, annotation: Type | null, scope: Scope): Tree => {
	const types = optional(annotation).map(type => lowerType(type, scope));
	return types.length === 0
		? tree
		: part('typed', '', [tree, ...types], spanning([tree, ...types], tree));
};

// Patterns.

const lowerAssignmentName = (name: AssignmentName, span: Span, scope: Scope): Tree =>
	name.isDiscarded ? word('_', span) : valueNamed(name.name, span, scope);

const lowerSize = (size: BitArraySize, scope: Scope): Tree => {
	const span = size.location;

	switch (size.tag) {
		case 'BitArraySizeInt':
			return word(size.value, span);
		case 'BitArraySizeVariable':
			return valueNamed(size.name, span, scope);
		case 'BitArraySizeBinaryOperator':
			return part(
				'binary',
				size.operator,
				[lowerSize(size.left, scope), lowerSize(size.right, scope)],
				span,
			);
		case 'BitArraySizeBlock':
			return lowerSize(size.inner, scope);
	}
};

const lowerOption = <T>(
	option: SegmentOption<T>,
	span: Span,
	lowerValue: (value: T) => Tree,
): Tree => {
	switch (option.tag) {
		case 'Size':
			return part('size', '', [lowerValue(option.value)], span);
		case 'SizeNumber':
		case 'Unit':
			return word(`${option.tag} ${option.value}`, span);
		case 'Named':
			return word(option.name, span);
	}
};

const lowerField = <T>(field: Field<T>, scope: Scope, lowerItem: (item: T) => Tree): Tree => {
	switch (field.tag) {
		case 'UnlabelledField':
			return lowerItem(field.item);
		case 'LabelledField': {
			const item = lowerItem(field.item);
			return part('labelled', field.label, [item], {
				start: field.labelLocation.start,
				end: item.end,
			});
		}
		case 'ShorthandField': {
			const span = field.location;
			return part('labelled', field.label, [valueNamed(field.label, span, scope)], span);
		}
	}
};

const lowerPattern = (pattern: Pattern, scope: Scope): Tree => {
	const span = pattern.location;
	const all = (patterns: readonly Pattern[]): Tree[] =>
		patterns.map(each => lowerPattern(each, scope));

	switch (pattern.tag) {
		case 'PatternInt':
		case 'PatternFloat':
		case 'PatternString':
			return word(pattern.value, span);
		case 'PatternDiscard':
			return word('_', span);
		case 'PatternVariable':
			return valueNamed(pattern.name, span, scope);
		case 'PatternTuple':
			return part('tuple pattern', '', all(pattern.elements), span);
		case 'PatternList':
			return part(
				'list pattern',
				'',
				[
					...all(pattern.elements),
					...optional(pattern.tail).map(tail =>
						part('rest', '', [lowerPattern(tail, scope)], tail.location),
					),
				],
				span,
			);
		case 'PatternAssignment':
			return part(
				'as',
				'',
				[lowerPattern(pattern.pattern, scope), valueNamed(pattern.name, span, scope)],
				span,
			);
		case 'PatternConcatenate':
			return part(
				'starts with',
				pattern.prefix,
				[...optional(pattern.prefixName), pattern.restName].map(name =>
					lowerAssignmentName(name, span, scope),
				),
				span,
			);
		case 'PatternBitString':
			return part(
				'bits pattern',
				'',
				pattern.segments.map(({value: segment, options}) => {
					const inner = segment.location;
					return part(
						'segment',
						'',
						[
							lowerPattern(segment, scope),
							...options.map(option => lowerOption(option, inner, size => lowerSize(size, scope))),
						],
						inner,
					);
				}),
				span,
			);
		case 'PatternVariant':
			return part(
				'variant pattern',
				`${pattern.constructor_}${pattern.withSpread ? ' ..' : ''}`,
				[
					constructorNamed(pattern.module, pattern.constructor_, span, scope),
					...pattern.arguments.map(field =>
						lowerField(field, scope, item => lowerPattern(item, scope)),
					),
				],
				span,
			);
	}
};

// Expressions.

/** Whether working it out can't do anything, so it doesn't matter when it happens. */
const isPlain = (tree: Tree): boolean => {
	if (tree.role !== 'branch') {
		return true;
	}

	switch (tree.kind) {
		case 'function':
		case 'word':
			return true;
		case 'member':
		case 'index':
		case 'tuple':
		case 'list':
		case 'labelled':
			return tree.children.every(isPlain);
		case 'call': {
			const [callee, ...args] = tree.children;
			return (
				callee !== undefined &&
				callee.role === 'outer' &&
				/^[A-Z]/.test(callee.name) &&
				args.every(isPlain)
			);
		}
		default:
			return false;
	}
};

/** Labelled arguments in the order of their labels, if the order can't matter. */
const ordered = (args: readonly Tree[]): readonly Tree[] => {
	const isLabelled = (tree: Tree): boolean => tree.role === 'branch' && tree.kind === 'labelled';
	const labelled = args.filter(isLabelled);

	if (labelled.length < 2 || !labelled.every(isPlain)) {
		return args;
	}

	const labelOf = (tree: Tree): string => (tree.role === 'branch' ? tree.text : '');
	return [
		...args.filter(arg => !isLabelled(arg)),
		...labelled.toSorted((a, b) => (labelOf(a) < labelOf(b) ? -1 : 1)),
	];
};

const call = (callee: Tree, args: readonly Tree[], span: Span): Branch =>
	expression('call', '', [callee, ...ordered(args)], span);

const lowerFields = (fields: ReadonlyArray<Field<Expression>>, scope: Scope): Tree[] =>
	fields.map(field => lowerField(field, scope, item => lower(item, scope)));

/** `f(a, _, b)`, given what goes in the hole. */
const lowerCapture = (node: Capture, hole: Tree, span: Span, scope: Scope): Branch =>
	call(
		lower(node.function, scope),
		[
			...lowerFields(node.before, scope),
			...(node.label === null ? [hole] : [part('labelled', node.label, [hole], span)]),
			...lowerFields(node.after, scope),
		],
		span,
	);

/** `left |> right` as the call it stands for. */
const lowerPipe = (left: Expression, right: Expression, span: Span, scope: Scope): Tree => {
	const value = lower(left, scope);

	switch (right.tag) {
		case 'Call':
			return call(
				lowerCallee(right.function, scope),
				[value, ...lowerFields(right.arguments, scope)],
				span,
			);
		case 'FnCapture': {
			const before = lowerFields(right.before, scope);
			return before.every(isPlain)
				? lowerCapture(right, value, span, scope)
				: call(lower(right, scope), [value], span);
		}
		default:
			return call(lowerCallee(right, scope), [value], span);
	}
};

/** What's being called. `list.map` is the module's even where there's a `list` in scope. */
const lowerCallee = (node: Expression, scope: Scope): Tree => {
	const from =
		node.tag === 'FieldAccess' && node.container.tag === 'Variable'
			? scope.file.qualifiers.get(node.container.name)
			: undefined;

	return node.tag === 'FieldAccess' && from !== undefined
		? outside({name: node.label, from}, node.location)
		: lower(node, scope);
};

const lowerFn = (
	params: readonly Tree[],
	returns: readonly Tree[],
	body: Branch,
	span: Span,
): Branch =>
	branch(
		'function',
		'function',
		'',
		[
			part('params', '', params, {start: span.start, end: span.start}),
			// What it returns goes by what it does, so it only matters when that's elsewhere.
			...(body.children.length === 0 ? returns.map(type => part('returns', '', [type], type)) : []),
			body,
		],
		span,
	);

/** A function, with a name or without. */
const lowerAnyFunction = (
	{parameters, returns, body}: Pick<FunctionNode, 'parameters' | 'returns' | 'body'> | Fn,
	span: Span,
	scope: Scope,
): Branch => {
	const inside = within(
		scope,
		parameters.flatMap(parameter => namesOfAssignment(parameter.name)),
	);

	const params = parameters.map(({name, type}) =>
		typed(lowerAssignmentName(name, span, inside), type, inside),
	);
	const types = optional(returns).map(type => lowerType(type, inside));
	scope.file.besides.push(...usesIn(types));
	return lowerFn(params, types, lowerBody(body, span, inside), span);
};

const lowerBody = (statements: readonly Statement[], span: Span, scope: Scope): Branch => {
	const trees = lowerStatements(statements, span, scope);
	return branch('block', 'block', '', trees, spanning(trees, span));
};

const lowerClause = (clause: Clause, span: Span, scope: Scope): Tree => {
	const alternatives = clause.patterns.map(patterns => patterns);
	const inside = within(scope, [...new Set(alternatives.flat().flatMap(patternNames))]);
	const trees = [
		...alternatives.map(patterns => {
			const lowered = patterns.map(pattern => lowerPattern(pattern, inside));
			return part('patterns', '', lowered, spanning(lowered, span));
		}),
		...optional(clause.guard).map(guard => {
			const lowered = lower(guard, inside);
			return part('guard', '', [lowered], lowered);
		}),
		lower(clause.body, inside),
	];

	return part('arm', '', trees, spanning(trees, span));
};

const lower = (node: Expression, scope: Scope): Tree => {
	const span = node.location;
	const all = (nodes: readonly Expression[]): Tree[] => nodes.map(each => lower(each, scope));

	switch (node.tag) {
		case 'Int':
		case 'Float':
			return literal('number', node.value.replaceAll('_', ''), span);
		case 'String':
			return literal('string', node.value, span);
		case 'Variable':
			return valueNamed(node.name, span, scope);
		case 'NegateInt':
			return expression('unary', '-', [lower(node.value, scope)], span);
		case 'NegateBool':
			return expression('unary', '!', [lower(node.value, scope)], span);
		case 'Block': {
			const statements = node.statements;
			const only = statements.length === 1 ? statements[0] : undefined;
			return only?.tag === 'Expression'
				? lower(only.expression, scope)
				: lowerBody(statements, span, scope);
		}
		case 'Panic':
		case 'Todo':
			return expression(
				node.tag,
				'',
				optional(node.message).map(message => lower(message, scope)),
				span,
			);
		case 'Tuple':
			return expression('tuple', '', all(node.elements), span);
		case 'List':
			return expression(
				'list',
				'',
				[
					...all(node.elements),
					...optional(node.rest).map(rest => {
						const lowered = lower(rest, scope);
						return part('spread', '', [lowered], lowered);
					}),
				],
				span,
			);
		case 'Fn':
			return lowerAnyFunction(node, span, scope);
		case 'RecordUpdate':
			return expression(
				'record update',
				'',
				[
					constructorNamed(node.module, node.constructor_, span, scope),
					lower(node.record, scope),
					...node.fields.map(field => {
						const value =
							field.item !== null ? lower(field.item, scope) : valueNamed(field.label, span, scope);
						return part('labelled', field.label, [value], value);
					}),
				],
				span,
			);
		case 'FieldAccess': {
			const name = node.container.tag === 'Variable' ? node.container.name : '';
			const from = scope.file.qualifiers.get(name);

			if (from !== undefined && find(scope, name) === undefined) {
				return outside({name: node.label, from}, span);
			}

			// It can still be the module's, when what's in scope has no such field.
			scope.file.besides.push(
				...optional(from ?? null).map(each => ({name: node.label, from: each})),
			);
			return expression('member', `.${node.label}`, [lower(node.container, scope)], span);
		}
		case 'Call':
			return call(lowerCallee(node.function, scope), lowerFields(node.arguments, scope), span);
		case 'TupleIndex':
			return expression('index', String(node.index), [lower(node.tuple, scope)], span);
		case 'FnCapture': {
			const inside = within(scope, ['_']);
			const hole = valueNamed('_', span, inside);
			const body = lowerCapture(node, hole, span, inside);
			return lowerFn([hole], [], branch('block', 'block', '', [body], span), span);
		}
		case 'BitString':
			return expression(
				'bits',
				'',
				node.segments.map(({value: segment, options}) => {
					const value = lower(segment, scope);
					return part(
						'segment',
						'',
						[
							value,
							...options.map(option => lowerOption(option, value, size => lower(size, scope))),
						],
						value,
					);
				}),
				span,
			);
		case 'Case': {
			const subjects = all(node.subjects);
			const arms = node.clauses.map(clause => lowerClause(clause, span, scope));
			return expression(
				'case',
				'',
				[
					part('subjects', '', subjects, spanning(subjects, span)),
					branch('sequence', 'arms', '', arms, spanning(arms, span)),
				],
				span,
			);
		}
		case 'BinaryOperator':
			return node.operator === 'Pipe'
				? lowerPipe(node.left, node.right, span, scope)
				: expression(
						'binary',
						node.operator,
						[lower(node.left, scope), lower(node.right, scope)],
						span,
					);
		case 'Echo':
			return expression(
				'echo',
				'',
				[...optional(node.expression), ...optional(node.message)].map(each => lower(each, scope)),
				span,
			);
	}
};

// Statements.

const usePatternNames = (pattern: UsePattern): string[] => patternNames(pattern.pattern);

/** `use`, as the call it stands for: what's under it is a function handed to that call. */
const lowerUse = (
	node: Extract<Statement, {tag: 'Use'}>,
	rest: readonly Statement[],
	end: Span,
	scope: Scope,
): Tree => {
	const span = node.location;
	const patterns = node.patterns;
	const inside = within(scope, patterns.flatMap(usePatternNames));
	const body = lowerBody(rest, {start: span.end, end: span.end}, inside);
	const whole = {start: span.start, end: rest.length === 0 ? span.end : body.end};
	const callback = lowerFn(
		patterns.map(({pattern, annotation}) =>
			typed(lowerPattern(pattern, inside), annotation, inside),
		),
		[],
		body,
		{start: span.start, end: Math.min(whole.end, Math.max(end.end, whole.end))},
	);

	return node.function.tag === 'Call'
		? call(
				lowerCallee(node.function.function, scope),
				[...lowerFields(node.function.arguments, scope), callback],
				whole,
			)
		: call(lowerCallee(node.function, scope), [callback], whole);
};

const lowerStatements = (statements: readonly Statement[], end: Span, scope: Scope): Tree[] => {
	const [first, ...rest] = statements;

	if (first === undefined) {
		return [];
	}

	switch (first.tag) {
		case 'Use':
			return [lowerUse(first, rest, end, scope)];
		case 'Assignment': {
			const value = lower(first.value, scope);
			const messages = optional(first.message).map(each => lower(each, scope));
			const inside = within(scope, [...new Set(patternNames(first.pattern))]);
			const pattern = typed(lowerPattern(first.pattern, inside), first.annotation, inside);
			return [
				branch(
					'statement',
					'let',
					first.isAssert ? 'assert' : '',
					[pattern, value, ...messages],
					first.location,
				),
				...lowerStatements(rest, end, inside),
			];
		}
		case 'Assert': {
			const children = [first.expression, ...optional(first.message)].map(each =>
				lower(each, scope),
			);
			return [
				branch('statement', 'assert', '', children, first.location),
				...lowerStatements(rest, end, scope),
			];
		}
		case 'Expression':
			return [lower(first.expression, scope), ...lowerStatements(rest, end, scope)];
	}
};

// Definitions.

const textOf = (node: Expression): string =>
	node.tag === 'Variable' ? node.name : node.tag === 'String' ? node.value : node.tag;

/** What an attribute changes about what the code does. */
const marksOf = (attributes: readonly Attribute[]): string =>
	attributes

		.filter(attribute => attribute.name === 'external' || attribute.name === 'target')
		.map(attribute => [attribute.name, ...attribute.arguments.map(textOf)].join(' '))
		.toSorted()
		.join(', ');

const exportedAs = (name: string, isPublic: boolean): string | null => (isPublic ? name : null);

/** Gets ready for another definition. */
const begin = (file: File, name: string): void => {
	file.typeVariables.clear();
	file.within.name = name;
	file.besides.length = 0;
};

const lowerFunction = (
	{attributes, definition: node}: Attributed<FunctionNode>,
	file: File,
): Declared => {
	begin(file, node.name);
	const span = node.location;
	const marks = marksOf(attributes);
	const lowered = lowerAnyFunction(node, span, {file, names: new Map(), parent: null});

	return {
		name: node.name,
		role: 'function',
		exportedAs: exportedAs(node.name, node.isPublic),
		tree: marks === '' ? lowered : branch('function', 'function', marks, lowered.children, span),
		alsoNames: [],
		besides: [...file.besides],
		start: span.start,
		end: span.end,
	};
};

const lowerConstant = ({definition: node}: Attributed<Constant>, file: File): Declared => {
	begin(file, node.name);
	const scope: Scope = {file, names: new Map(), parent: null};
	const value = lower(node.value, scope);
	const types = optional(node.annotation).map(type => lowerType(type, scope));
	const span = node.location;

	return {
		name: node.name,
		role: 'constant',
		exportedAs: exportedAs(node.name, node.isPublic),
		tree: value,
		alsoNames: [],
		besides: [...file.besides, ...usesIn(types)],
		start: span.start,
		end: span.end,
	};
};

const lowerAlias = ({definition: node}: Attributed<TypeAlias>, file: File): Declared => {
	begin(file, node.name);

	return {
		name: node.name,
		role: 'type',
		exportedAs: exportedAs(node.name, node.isPublic),
		tree: lowerType(node.aliased, {file, names: new Map(), parent: null}),
		alsoNames: [],
		besides: [],
		start: node.location.start,
		end: node.location.end,
	};
};

const lowerCustomType = ({definition: node}: Attributed<CustomType>, file: File): Declared => {
	begin(file, node.name);
	const scope: Scope = {file, names: new Map(), parent: null};
	const span = node.location;
	const variants = node.variants;
	const tree = branch(
		'type',
		'custom type',
		node.isOpaque ? 'opaque' : '',
		variants.map(variant => {
			const fields = variant.fields.map(field => {
				const item = lowerType(field.item, scope);
				return field.label !== null ? part('labelled', field.label, [item], item) : item;
			});
			return part('variant', variant.name, fields, spanning(fields, span));
		}),
		span,
	);

	return {
		name: node.name,
		role: 'type',
		exportedAs: exportedAs(node.name, node.isPublic),
		tree,
		alsoNames: variants.map(variant => variant.name),
		besides: [],
		start: span.start,
		end: span.end,
	};
};

// Modules.

const lastPart = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const importsOf = (node: ImportNode): Import[] => [
	{
		local: node.alias === null ? lastPart(node.module) : node.alias.name,
		name: '*',
		from: node.module,
	},
	...[...node.types, ...node.values].map(each => ({
		local: each.alias ?? each.name,
		name: each.name,
		from: node.module,
	})),
];

const unqualified = (
	imports: readonly ImportNode[],
	pick: (node: ImportNode) => readonly Unqualified[],
): ReadonlyMap<string, Use> =>
	new Map(
		imports.flatMap(node =>
			pick(node).map(each => [each.alias ?? each.name, {name: each.name, from: node.module}]),
		),
	);

const lowerModule = (node: ModuleNode): Parsed => {
	const {imports} = node;
	const modules = imports.flatMap(importsOf);
	const file: File = {
		qualifiers: new Map(
			modules.filter(each => each.name === '*').map(each => [each.local, each.from]),
		),
		values: unqualified(imports, each => each.values),
		types: unqualified(imports, each => each.types),
		bindings: {count: 0},
		typeVariables: new Map(),
		within: {name: ''},
		besides: [],
	};

	return {
		tag: 'read',
		read: {
			definitions: [
				...node.functions.map(each => lowerFunction(each, file)),
				...node.constants.map(each => lowerConstant(each, file)),
				...node.typeAliases.map(each => lowerAlias(each, file)),
				...node.customTypes.map(each => lowerCustomType(each, file)),
			].toSorted((a, b) => a.start - b.start),
			script: [],
			besides: [],
			imports: modules,
			reexports: [],
		},
	};
};

export const parseGleam = (source: string): Parsed => {
	const parsed = parseModule(source);

	return parsed.tag === 'ok'
		? lowerModule(parsed.module)
		: {tag: 'unreadable', why: `line ${lineAt(source, parsed.at)} isn't Gleam`};
};

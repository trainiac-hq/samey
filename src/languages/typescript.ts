import {parseSync} from 'oxc-parser';
import type {
	ArrowFunctionExpression,
	BigIntLiteral,
	BooleanLiteral,
	Class,
	Expression,
	ForStatementLeft,
	Function as FunctionNode,
	JSXChild,
	JSXElement,
	JSXFragment,
	MethodDefinition,
	ModuleExportName,
	Node,
	NullLiteral,
	NumericLiteral,
	Program,
	PropertyDefinition,
	PropertyKey,
	RegExpLiteral,
	Statement,
	StringLiteral,
	TSSignature,
	TSTypeAnnotation,
	TSTypeName,
	TSTypeParameterDeclaration,
	VariableDeclarator,
} from 'oxc-parser';
import {
	usesIn,
	type Declared,
	type Import,
	type Parsed,
	type Read,
	type Reexport,
	type Use,
} from '../module.ts';
import {
	exportedIn,
	isRequired,
	isRequiring,
	namesExported,
	propertiesOf,
	requiredIn,
} from './commonjs.ts';
import {
	branch,
	expression,
	itself,
	literal,
	ours,
	local,
	outer,
	word,
	type Branch,
	type Span,
	type Tree,
} from '../tree.ts';

/** Whether the function being read uses its own `this`, which an arrow can't have. */
type Frame = {usesThis: boolean};

type File = {
	readonly imports: ReadonlyMap<string, Import>;
	readonly bindings: {count: number};
	readonly hasVar: boolean;
	/** What's defined at the top of it. */
	readonly own: ReadonlySet<string>;
	/** The definition that's being lowered. */
	readonly within: {name: string};
	/** Names in what's left out of its tree. */
	readonly besides: Use[];
};

type Scope = {
	readonly file: File;
	readonly values: ReadonlyMap<string, number>;
	readonly types: ReadonlyMap<string, number>;
	readonly parent: Scope | null;
	readonly frame: Frame;
};

type Names = {readonly values: readonly string[]; readonly types: readonly string[]};

const NO_NAMES: Names = {values: [], types: []};

const present = <T>(values: ReadonlyArray<T | null | undefined>): T[] =>
	values.flatMap(value => (value === null || value === undefined ? [] : [value]));

const bind = (names: readonly string[], file: File): ReadonlyMap<string, number> =>
	new Map(
		names.map(name => {
			file.bindings.count += 1;
			return [name, file.bindings.count];
		}),
	);

const within = (scope: Scope, names: Names, frame: Frame = scope.frame): Scope => ({
	file: scope.file,
	values: bind(names.values, scope.file),
	types: bind(names.types, scope.file),
	parent: scope,
	frame,
});

const find = (scope: Scope, space: 'values' | 'types', name: string): number | undefined =>
	scope[space].get(name) ?? (scope.parent ? find(scope.parent, space, name) : undefined);

const outside = ({name, from}: Use, span: Span): Tree => ours(name, from, span);

const namedIn = (space: 'values' | 'types', name: string, span: Span, scope: Scope): Tree => {
	const binding = find(scope, space, name);

	if (binding !== undefined) {
		return local(name, binding, span);
	}

	const imported = scope.file.imports.get(name);

	return imported
		? outside(imported, span)
		: name === scope.file.within.name
			? itself(name, span)
			: scope.file.own.has(name)
				? ours(name, '', span)
				: outer(name, '', span);
};

/** The module behind `name`, when it's `import * as name`. */
const namespace = (name: string, scope: Scope): string | null => {
	const imported =
		find(scope, 'values', name) === undefined ? scope.file.imports.get(name) : undefined;

	return imported?.name === '*' ? imported.from : null;
};

// Which names a piece of code declares.

const patternNames = (node: Node): string[] => {
	switch (node.type) {
		case 'Identifier':
			return [node.name];
		case 'ObjectPattern':
			return node.properties.flatMap(patternNames);
		case 'ArrayPattern':
			return present<Node>(node.elements).flatMap(patternNames);
		case 'Property':
			return patternNames(node.value);
		case 'RestElement':
			return patternNames(node.argument);
		case 'AssignmentPattern':
			return patternNames(node.left);
		case 'TSParameterProperty':
			return patternNames(node.parameter);
		default:
			return [];
	}
};

const typeParameterNames = (node: TSTypeParameterDeclaration | null | undefined): string[] =>
	node ? node.params.map(parameter => parameter.name.name) : [];

const declared = (statements: readonly Statement[]): Names =>
	statements.reduce<{values: string[]; types: string[]}>(
		(names, statement) => {
			switch (statement.type) {
				case 'VariableDeclaration':
					names.values.push(
						...statement.declarations.flatMap(declarator => patternNames(declarator.id)),
					);
					break;
				case 'FunctionDeclaration':
					names.values.push(...present([statement.id?.name]));
					break;
				case 'ClassDeclaration':
				case 'TSEnumDeclaration':
					names.values.push(...present([statement.id?.name]));
					names.types.push(...present([statement.id?.name]));
					break;
				case 'TSTypeAliasDeclaration':
				case 'TSInterfaceDeclaration':
					names.types.push(statement.id.name);
					break;
				case 'ExportNamedDeclaration': {
					const inside = statement.declaration ? declared([statement.declaration]) : NO_NAMES;
					names.values.push(...inside.values);
					names.types.push(...inside.types);
					break;
				}
				default:
					break;
			}

			return names;
		},
		{values: [], types: []},
	);

/** What a file defines. */
const ownNames = (program: Program): ReadonlySet<string> => {
	const {values, types} = declared(program.body);
	const main = program.body.flatMap(node => {
		const value = node.type === 'ExportDefaultDeclaration' ? node.declaration : null;
		return value?.type === 'FunctionDeclaration' || value?.type === 'ClassDeclaration'
			? present([value.id?.name])
			: [];
	});
	return new Set([...values, ...types, ...main]);
};

/** The `var`s under some statements, which belong to the whole function. */
const hoisted = (statements: readonly (Statement | null)[]): string[] =>
	present(statements).flatMap(statement => {
		switch (statement.type) {
			case 'VariableDeclaration':
				return statement.kind === 'var'
					? statement.declarations.flatMap(declarator => patternNames(declarator.id))
					: [];
			case 'BlockStatement':
				return hoisted(statement.body);
			case 'IfStatement':
				return hoisted([statement.consequent, statement.alternate]);
			case 'ForStatement':
				return [
					...(statement.init?.type === 'VariableDeclaration' ? hoisted([statement.init]) : []),
					...hoisted([statement.body]),
				];
			case 'ForInStatement':
			case 'ForOfStatement':
				return [
					...(statement.left.type === 'VariableDeclaration' ? hoisted([statement.left]) : []),
					...hoisted([statement.body]),
				];
			case 'WhileStatement':
			case 'DoWhileStatement':
			case 'LabeledStatement':
			case 'WithStatement':
				return hoisted([statement.body]);
			case 'SwitchStatement':
				return statement.cases.flatMap(arm => hoisted(arm.consequent));
			case 'TryStatement':
				return [
					...hoisted(statement.block.body),
					...hoisted(statement.handler ? statement.handler.body.body : []),
					...hoisted(statement.finalizer ? statement.finalizer.body : []),
				];
			default:
				return [];
		}
	});

// Names and literals.

type LiteralNode =
	BooleanLiteral | NullLiteral | NumericLiteral | StringLiteral | BigIntLiteral | RegExpLiteral;

const literalOf = (node: LiteralNode): Tree => {
	if ('regex' in node) {
		return literal('regex', `/${node.regex.pattern}/${node.regex.flags}`, node);
	}

	if ('bigint' in node) {
		return literal('number', `${node.bigint}n`, node);
	}

	if (node.value === null) {
		return word('null', node);
	}

	if (typeof node.value === 'string') {
		return literal('string', node.value, node);
	}

	return literal(typeof node.value === 'number' ? 'number' : 'boolean', String(node.value), node);
};

/** A key's own name, or null when it's worked out (`[key]`). */
const keyName = (key: PropertyKey, computed: boolean): string | null => {
	switch (key.type) {
		case 'Identifier':
			return computed ? null : key.name;
		case 'PrivateIdentifier':
			return `#${key.name}`;
		case 'Literal':
			return key.value === null || typeof key.value === 'object' ? null : String(key.value);
		default:
			return null;
	}
};

const flags = (named: Readonly<Record<string, boolean | string | null | undefined>>): string =>
	Object.entries(named)
		.flatMap(([name, on]) => (on === true ? [name] : typeof on === 'string' ? [on] : []))
		.join(' ');

const keyed = (
	kind: string,
	key: PropertyKey,
	computed: boolean,
	marks: string,
	rest: readonly Tree[],
	span: Span,
	scope: Scope,
): Branch => {
	const name = keyName(key, computed);

	return name === null
		? branch('part', kind, `${marks} []`, [lower(key, scope), ...rest], span)
		: branch('part', kind, `${marks} ${name}`, rest, span);
};

const lowerAll = (nodes: ReadonlyArray<Node | null | undefined>, scope: Scope): Tree[] =>
	present(nodes).map(node => lower(node, scope));

const part = (kind: string, children: readonly Tree[], span: Span): Branch =>
	branch('part', kind, '', children, span);

const statement = (kind: string, text: string, children: readonly Tree[], span: Span): Branch =>
	branch('statement', kind, text, children, span);

const type = (kind: string, text: string, children: readonly Tree[], span: Span): Branch =>
	branch('type', kind, text, children, span);

/** Something left out, kept so that what comes after it stays in its place. */
const orNothing = (node: Node | null, span: Span, scope: Scope): Tree =>
	node ? lower(node, scope) : word('nothing', {start: span.start, end: span.start});

const annotated = (
	tree: Tree,
	node: Span & {
		readonly typeAnnotation?: TSTypeAnnotation | null;
		readonly optional?: boolean;
	},
	scope: Scope,
): Tree =>
	node.typeAnnotation || node.optional
		? branch(
				'part',
				'typed',
				node.optional ? '?' : '',
				[tree, ...lowerAll([node.typeAnnotation], scope)],
				node,
			)
		: tree;

// Statements.

const letIs = (name: Tree, value: Tree, span: Span): Tree =>
	statement('let', '', [name, value], span);

const lowerDeclarator = (node: VariableDeclarator, text: string, scope: Scope): Tree =>
	statement('let', text, lowerAll([node.id, node.init], scope), node);

const lowerStatement = (node: Statement, scope: Scope): Tree[] => {
	switch (node.type) {
		case 'EmptyStatement':
		case 'TSDeclareFunction':
		case 'ImportDeclaration':
		case 'ExportAllDeclaration':
			return [];
		case 'VariableDeclaration': {
			const text = node.kind === 'const' || node.kind === 'let' ? '' : node.kind;
			return node.declarations.map(declarator => lowerDeclarator(declarator, text, scope));
		}
		case 'FunctionDeclaration':
			return [
				letIs(
					node.id ? lower(node.id, scope) : word('default', node),
					lowerFunction(node, scope),
					node,
				),
			];
		case 'ClassDeclaration':
			return [
				letIs(
					node.id ? lower(node.id, scope) : word('default', node),
					lowerClass(node, scope),
					node,
				),
			];
		case 'ExportNamedDeclaration':
			return node.declaration ? lowerStatement(node.declaration, scope) : [];
		default:
			return [lower(node, scope)];
	}
};

const lowerBlock = (statements: readonly Statement[], span: Span, scope: Scope): Branch => {
	const inside = within(scope, declared(statements));

	return branch(
		'block',
		'block',
		'',
		statements.flatMap(node => lowerStatement(node, inside)),
		span,
	);
};

/** A block, with or without its braces. */
const blockOf = (node: Statement, scope: Scope): Branch =>
	node.type === 'BlockStatement'
		? lowerBlock(node.body, node, scope)
		: lowerBlock([node], node, scope);

const lowerLoop = (
	kind: string,
	text: string,
	head: ForStatementLeft,
	over: Node,
	body: Statement,
	span: Span,
	scope: Scope,
): Tree => {
	const names = head.type === 'VariableDeclaration' ? declared([head]) : NO_NAMES;
	const inside = within(scope, names);
	const target =
		head.type === 'VariableDeclaration'
			? part(
					'each',
					head.declarations.map(declarator => lower(declarator.id, inside)),
					head,
				)
			: lower(head, inside);

	return statement(
		'loop',
		`${kind} ${text}`,
		[target, lower(over, scope), blockOf(body, inside)],
		span,
	);
};

// Functions and classes.

/** What it returns goes by what it does, so the type it says that is doesn't matter. */
const lowerFunction = (node: FunctionNode | ArrowFunctionExpression, scope: Scope): Branch => {
	const isArrow = node.type === 'ArrowFunctionExpression';
	const frame = isArrow ? scope.frame : {usesThis: false};
	const ownName = node.type === 'FunctionExpression' ? present([node.id?.name]) : [];
	const body = node.body;
	const vars =
		scope.file.hasVar && body && body.type === 'BlockStatement' ? hoisted(body.body) : [];
	const inside = within(
		within(scope, {values: ownName, types: []}, frame),
		{
			values: [...node.params.flatMap(patternNames), ...vars],
			types: typeParameterNames(node.typeParameters),
		},
		frame,
	);

	const head = [
		...lowerAll([node.typeParameters], inside),
		part('params', lowerAll(node.params, inside), node),
	];

	if (body === null) {
		const returns = node.returnType
			? [part('returns', [lower(node.returnType, inside)], node.returnType)]
			: [];
		return part('signature', [...head, ...returns], node);
	}

	scope.file.besides.push(...usesIn(lowerAll([node.returnType], inside)));

	const block =
		body.type === 'BlockStatement'
			? lowerBlock(body.body, body, inside)
			: branch('block', 'block', '', [statement('return', '', [lower(body, inside)], body)], body);

	return branch(
		'function',
		'function',
		flags({
			async: node.async,
			generator: node.generator,
			this: !isArrow && frame.usesThis,
		}),
		[...head, block],
		node,
	);
};

const lowerMember = (node: MethodDefinition | PropertyDefinition, scope: Scope): Tree => {
	const marks = flags({
		static: node.static,
		override: node.override,
		optional: node.optional,
		accessibility: node.accessibility,
		kind: 'kind' in node ? node.kind : null,
		readonly: 'readonly' in node ? node.readonly : null,
		declare: 'declare' in node ? node.declare : null,
		definite: 'definite' in node ? node.definite : null,
	});

	return keyed(
		'method',
		node.key,
		node.computed,
		`${node.type} ${marks}`,
		[
			...lowerAll(node.decorators, scope),
			...lowerAll(['typeAnnotation' in node ? node.typeAnnotation : null, node.value], scope),
		],
		node,
		scope,
	);
};

const lowerClass = (node: Class, scope: Scope): Branch => {
	const inside = within(
		scope,
		{
			values: present([node.id?.name]),
			types: [...present([node.id?.name]), ...typeParameterNames(node.typeParameters)],
		},
		{usesThis: false},
	);

	return branch(
		'class',
		'class',
		flags({abstract: node.abstract}),
		[
			...lowerAll(node.decorators, scope),
			...lowerAll([node.typeParameters], inside),
			...(node.superClass
				? [
						part(
							'extends',
							lowerAll([node.superClass, node.superTypeArguments], inside),
							node.superClass,
						),
					]
				: []),
			...lowerAll(node.implements ?? [], inside),
			...lowerAll(node.body.body, inside),
		],
		node,
	);
};

// JSX.

/** What React shows for some text: each line trimmed, and empty ones dropped. */
const shownText = (raw: string): string =>
	raw
		.split(/\r\n|\n|\r/)
		.map((line, index, lines) => {
			const led = index === 0 ? line : line.replace(/^[ \t]+/, '');
			return index === lines.length - 1 ? led : led.replace(/[ \t]+$/, '');
		})
		.filter(line => line !== '')
		.join(' ');

const lowerJsxChild = (node: JSXChild, scope: Scope): Tree[] => {
	switch (node.type) {
		case 'JSXText': {
			const text = shownText(node.value);
			return text === '' ? [] : [literal('string', text, node)];
		}
		case 'JSXExpressionContainer':
			return node.expression.type === 'JSXEmptyExpression' ? [] : [lower(node.expression, scope)];
		case 'JSXSpreadChild':
			return [part('spread', [lower(node.expression, scope)], node)];
		case 'JSXElement':
		case 'JSXFragment':
			return [lower(node, scope)];
	}
};

const lowerJsx = (node: JSXElement | JSXFragment, scope: Scope): Branch => {
	const head =
		node.type === 'JSXElement'
			? [
					lower(node.openingElement.name, scope),
					...lowerAll([node.openingElement.typeArguments], scope),
					...lowerAll(node.openingElement.attributes, scope),
				]
			: [word('fragment', node)];

	const [tag] = head;
	const children = node.children.flatMap(child => lowerJsxChild(child, scope));
	const [first] = children;

	return expression(
		'jsx',
		tag?.role === 'outer' ? tag.name : '',
		[
			...head,
			...(first
				? [
						branch('sequence', 'children', '', children, {
							start: first.start,
							end: children.at(-1)?.end ?? first.end,
						}),
					]
				: []),
		],
		node,
	);
};

// Types.

/** What's ours goes by its name here, because all of it has the same hash. */
const rankOf = (tree: Tree): number => (tree.role === 'outer' ? tree.own : tree.exact);

/** In an order that doesn't depend on how they were written. */
const unordered = (trees: readonly Tree[]): Tree[] =>
	trees.toSorted((a, b) => rankOf(a) - rankOf(b) || a.start - b.start);

const lowerSignature = (node: TSSignature, scope: Scope): Tree => {
	switch (node.type) {
		case 'TSPropertySignature':
			return keyed(
				'property',
				node.key,
				node.computed,
				flags({optional: node.optional, readonly: node.readonly}),
				lowerAll([node.typeAnnotation], scope),
				node,
				scope,
			);
		case 'TSIndexSignature': {
			const inside = within(scope, {values: node.parameters.map(each => each.name), types: []});
			return branch(
				'part',
				'index signature',
				flags({readonly: node.readonly, static: node.static}),
				lowerAll([...node.parameters, node.typeAnnotation], inside),
				node,
			);
		}
		case 'TSCallSignatureDeclaration':
		case 'TSConstructSignatureDeclaration':
			return lowerFunctionType(node.type, node, scope);
		case 'TSMethodSignature':
			return keyed(
				'property',
				node.key,
				node.computed,
				flags({optional: node.optional, kind: node.kind === 'method' ? null : node.kind}),
				[lowerFunctionType('TSFunctionType', node, scope)],
				node,
				scope,
			);
	}
};

const lowerFunctionType = (
	text: string,
	node: Span & {
		readonly typeParameters: TSTypeParameterDeclaration | null;
		readonly params: readonly Node[];
		readonly returnType: TSTypeAnnotation | null;
	},
	scope: Scope,
): Tree => {
	const inside = within(scope, {
		values: node.params.flatMap(patternNames),
		types: typeParameterNames(node.typeParameters),
	});

	return type(
		'function type',
		text,
		[
			...lowerAll([node.typeParameters], inside),
			part('params', lowerAll(node.params, inside), node),
			...lowerAll([node.returnType], inside),
		],
		node,
	);
};

const lowerTypeName = (node: TSTypeName, scope: Scope): Tree => {
	switch (node.type) {
		case 'Identifier':
			return namedIn('types', node.name, node, scope);
		case 'TSQualifiedName': {
			const from = node.left.type === 'Identifier' ? namespace(node.left.name, scope) : null;
			return from === null
				? type('member', `.${node.right.name}`, [lowerTypeName(node.left, scope)], node)
				: outside({name: node.right.name, from}, node);
		}
		case 'ThisExpression':
			return part('this', [], node);
	}
};

const namedType = (name: string, args: readonly Tree[], whole: Tree, span: Span): Tree => {
	if (args.length === 1 && name === 'Array') {
		return type('array', '', args, span);
	}

	if (args.length === 1 && name === 'ReadonlyArray') {
		return type('operator', 'readonly', [type('array', '', args, span)], span);
	}

	return args.length === 0 ? whole : type('type with arguments', '', [whole, ...args], span);
};

const lowerTypeLiteral = (node: LiteralNode | Node): Tree =>
	node.type === 'Literal' && 'raw' in node
		? word(String('regex' in node ? node.raw : (node.value ?? 'null')), node)
		: word('literal', node);

const record = (members: readonly TSSignature[], span: Span, scope: Scope): Branch =>
	type('record', '', unordered(members.map(member => lowerSignature(member, scope))), span);

/** A named type's body, with its parameters around it when it has some. */
const parameterised = (
	parameters: TSTypeParameterDeclaration | null | undefined,
	span: Span,
	scope: Scope,
	body: (inside: Scope) => Tree,
): Tree => {
	if (!parameters) {
		return body(scope);
	}

	const inside = within(scope, {values: [], types: typeParameterNames(parameters)});
	return type('type function', '', [lower(parameters, inside), body(inside)], span);
};

const lowerNamedType = (
	node: Extract<
		Statement,
		{type: 'TSTypeAliasDeclaration' | 'TSInterfaceDeclaration' | 'TSEnumDeclaration'}
	>,
	scope: Scope,
): Tree => {
	switch (node.type) {
		case 'TSTypeAliasDeclaration':
			return parameterised(node.typeParameters, node, scope, inside =>
				lower(node.typeAnnotation, inside),
			);
		case 'TSInterfaceDeclaration':
			return parameterised(node.typeParameters, node, scope, inside => {
				const body = record(node.body.body, node.body, inside);
				return node.extends.length === 0
					? body
					: type('interface', '', [body, ...lowerAll(node.extends, inside)], node);
			});
		case 'TSEnumDeclaration':
			return type('enum', flags({const: node.const}), lowerAll(node.body.members, scope), node);
	}
};

// Everything.

const lower = (node: Node, scope: Scope): Tree => {
	switch (node.type) {
		// Names and literals
		case 'Identifier': {
			if (node.name === 'arguments' && find(scope, 'values', node.name) === undefined) {
				scope.frame.usesThis = true;
			}

			return annotated(namedIn('values', node.name, node, scope), node, scope);
		}
		case 'PrivateIdentifier':
			return word(`#${node.name}`, node);
		case 'Literal':
			return literalOf(node);
		case 'TemplateLiteral':
			return node.expressions.length === 0
				? literal(
						'string',
						node.quasis.map(quasi => quasi.value.cooked ?? quasi.value.raw).join(''),
						node,
					)
				: expression(
						'template',
						'',
						node.quasis.flatMap((quasi, index) => [
							lower(quasi, scope),
							...lowerAll([node.expressions[index]], scope),
						]),
						node,
					);
		case 'TemplateElement':
			return literal('string', node.value.raw, node);

		// Expressions
		case 'ThisExpression':
			scope.frame.usesThis = true;
			return part('this', [], node);
		case 'Super':
			scope.frame.usesThis = true;
			return word('super', node);
		case 'MetaProperty':
			scope.frame.usesThis ||= node.meta.name === 'new';
			return word(`${node.meta.name}.${node.property.name}`, node);
		case 'ArrayExpression':
			return expression(
				'list',
				'',
				node.elements.map(element => orNothing(element, node, scope)),
				node,
			);
		case 'ObjectExpression':
			return expression('object', '', lowerAll(node.properties, scope), node);
		case 'Property':
			return keyed(
				'property',
				node.key,
				node.computed,
				node.kind === 'init' ? '' : node.kind,
				[lower(node.value, scope)],
				node,
				scope,
			);
		case 'SpreadElement':
			return part('spread', [lower(node.argument, scope)], node);
		case 'MemberExpression': {
			const name = keyName(node.property, node.computed);
			const from =
				node.object.type === 'Identifier' && !node.optional
					? namespace(node.object.name, scope)
					: null;

			if (name !== null && from !== null) {
				return outside({name, from}, node);
			}

			const mark = node.optional ? '?.' : '.';

			return name === null
				? expression('index', mark, lowerAll([node.object, node.property], scope), node)
				: expression('member', `${mark}${name}`, [lower(node.object, scope)], node);
		}
		case 'CallExpression':
			return expression(
				'call',
				node.optional ? '?.' : '',
				lowerAll([node.callee, node.typeArguments, ...node.arguments], scope),
				node,
			);
		case 'NewExpression':
			return expression(
				'new',
				'',
				lowerAll([node.callee, node.typeArguments, ...node.arguments], scope),
				node,
			);
		case 'ImportExpression':
			return expression(
				'import',
				node.phase ?? '',
				lowerAll([node.source, node.options], scope),
				node,
			);
		case 'TaggedTemplateExpression':
			return expression(
				'tagged',
				'',
				lowerAll([node.tag, node.typeArguments, node.quasi], scope),
				node,
			);
		case 'V8IntrinsicExpression':
			return expression('call', `%${node.name.name}`, lowerAll(node.arguments, scope), node);
		case 'UpdateExpression':
			return expression(
				'assign',
				`${node.prefix ? 'before ' : 'after '}${node.operator}`,
				[lower(node.argument, scope)],
				node,
			);
		case 'UnaryExpression':
			return expression('unary', node.operator, [lower(node.argument, scope)], node);
		case 'BinaryExpression':
		case 'LogicalExpression':
			return expression('binary', node.operator, lowerAll([node.left, node.right], scope), node);
		case 'ConditionalExpression':
			return expression(
				'conditional',
				'',
				lowerAll([node.test, node.consequent, node.alternate], scope),
				node,
			);
		case 'AssignmentExpression':
			return expression('assign', node.operator, lowerAll([node.left, node.right], scope), node);
		case 'SequenceExpression':
			return expression('sequence', '', lowerAll(node.expressions, scope), node);
		case 'AwaitExpression':
			return expression('await', '', [lower(node.argument, scope)], node);
		case 'YieldExpression':
			return expression('yield', node.delegate ? '*' : '', lowerAll([node.argument], scope), node);
		case 'ChainExpression':
			return expression('chain', '', [lower(node.expression, scope)], node);
		case 'ParenthesizedExpression':
			return lower(node.expression, scope);
		case 'TSAsExpression':
		case 'TSTypeAssertion':
			return expression('as', '', lowerAll([node.expression, node.typeAnnotation], scope), node);
		case 'TSSatisfiesExpression':
			return expression(
				'satisfies',
				'',
				lowerAll([node.expression, node.typeAnnotation], scope),
				node,
			);
		case 'TSNonNullExpression':
			return expression('not null', '', [lower(node.expression, scope)], node);
		case 'TSInstantiationExpression':
			return expression(
				'instantiate',
				'',
				lowerAll([node.expression, node.typeArguments], scope),
				node,
			);

		// Functions and classes
		case 'FunctionDeclaration':
		case 'FunctionExpression':
		case 'ArrowFunctionExpression':
		case 'TSDeclareFunction':
		case 'TSEmptyBodyFunctionExpression':
			return lowerFunction(node, scope);
		case 'ClassDeclaration':
		case 'ClassExpression':
			return lowerClass(node, scope);
		case 'ClassBody':
			return part('class body', lowerAll(node.body, scope), node);
		case 'MethodDefinition':
		case 'TSAbstractMethodDefinition':
		case 'PropertyDefinition':
		case 'TSAbstractPropertyDefinition':
			return lowerMember(node, scope);
		case 'AccessorProperty':
		case 'TSAbstractAccessorProperty':
			return keyed(
				'accessor',
				node.key,
				node.computed,
				flags({type: node.type, static: node.static, accessibility: node.accessibility}),
				lowerAll([...node.decorators, node.typeAnnotation, node.value], scope),
				node,
				scope,
			);
		case 'StaticBlock':
			return part('static', [lowerBlock(node.body, node, scope)], node);
		case 'Decorator':
			return part('decorator', [lower(node.expression, scope)], node);
		case 'TSParameterProperty':
			return branch(
				'part',
				'parameter property',
				flags({
					accessibility: node.accessibility,
					override: node.override,
					readonly: node.readonly,
					static: node.static,
				}),
				lowerAll([...node.decorators, node.parameter], scope),
				node,
			);

		// Patterns
		case 'ObjectPattern':
			return annotated(part('object pattern', lowerAll(node.properties, scope), node), node, scope);
		case 'ArrayPattern':
			return annotated(
				part(
					'array pattern',
					node.elements.map(element => orNothing(element, node, scope)),
					node,
				),
				node,
				scope,
			);
		case 'AssignmentPattern':
			return part('default', lowerAll([node.left, node.right], scope), node);
		case 'RestElement':
			return annotated(part('rest', [lower(node.argument, scope)], node), node, scope);

		// Statements
		case 'BlockStatement':
			return lowerBlock(node.body, node, scope);
		case 'ExpressionStatement':
			return lower(node.expression, scope);
		case 'EmptyStatement':
		case 'DebuggerStatement':
			return word(node.type, node);
		case 'VariableDeclaration':
			return part('lets', lowerStatement(node, scope), node);
		case 'VariableDeclarator':
			return lowerDeclarator(node, '', scope);
		case 'IfStatement':
			return statement(
				'if',
				'',
				[
					lower(node.test, scope),
					blockOf(node.consequent, scope),
					...(node.alternate ? [blockOf(node.alternate, scope)] : []),
				],
				node,
			);
		case 'ReturnStatement':
			return statement('return', '', lowerAll([node.argument], scope), node);
		case 'ThrowStatement':
			return statement('throw', '', [lower(node.argument, scope)], node);
		case 'BreakStatement':
			return statement('jump', `break ${node.label ? node.label.name : ''}`, [], node);
		case 'ContinueStatement':
			return statement('jump', `continue ${node.label ? node.label.name : ''}`, [], node);
		case 'LabeledStatement':
			return statement('labelled', node.label.name, [lower(node.body, scope)], node);
		case 'WhileStatement':
			return statement('loop', 'while', [lower(node.test, scope), blockOf(node.body, scope)], node);
		case 'DoWhileStatement':
			return statement('loop', 'do', [blockOf(node.body, scope), lower(node.test, scope)], node);
		case 'WithStatement':
			return statement('with', '', [lower(node.object, scope), blockOf(node.body, scope)], node);
		case 'ForOfStatement':
			return lowerLoop(
				'for of',
				flags({await: node.await}),
				node.left,
				node.right,
				node.body,
				node,
				scope,
			);
		case 'ForInStatement':
			return lowerLoop('for in', '', node.left, node.right, node.body, node, scope);
		case 'ForStatement': {
			const inside = within(
				scope,
				node.init?.type === 'VariableDeclaration' ? declared([node.init]) : NO_NAMES,
			);
			return statement(
				'loop',
				'for',
				[
					orNothing(node.init, node, inside),
					orNothing(node.test, node, inside),
					orNothing(node.update, node, inside),
					blockOf(node.body, inside),
				],
				node,
			);
		}
		case 'SwitchStatement': {
			const inside = within(scope, declared(node.cases.flatMap(arm => arm.consequent)));
			return statement(
				'loop',
				'switch',
				[
					lower(node.discriminant, scope),
					branch('sequence', 'arms', '', lowerAll(node.cases, inside), node),
				],
				node,
			);
		}
		case 'SwitchCase':
			return part(
				'arm',
				[
					orNothing(node.test, node, scope),
					branch(
						'block',
						'block',
						'',
						node.consequent.flatMap(each => lowerStatement(each, scope)),
						node,
					),
				],
				node,
			);
		case 'TryStatement':
			return statement(
				'try',
				'',
				[
					lowerBlock(node.block.body, node.block, scope),
					orNothing(node.handler, node, scope),
					orNothing(node.finalizer, node, scope),
				],
				node,
			);
		case 'CatchClause': {
			const inside = within(scope, {
				values: node.param ? patternNames(node.param) : [],
				types: [],
			});
			return part(
				'catch',
				[...lowerAll([node.param], inside), lowerBlock(node.body.body, node.body, inside)],
				node,
			);
		}

		// JSX
		case 'JSXElement':
		case 'JSXFragment':
			return lowerJsx(node, scope);
		case 'JSXIdentifier':
			return /^[a-z]/.test(node.name)
				? word(node.name, node)
				: namedIn('values', node.name, node, scope);
		case 'JSXNamespacedName':
			return word(`${node.namespace.name}:${node.name.name}`, node);
		case 'JSXMemberExpression': {
			const from = node.object.type === 'JSXIdentifier' ? namespace(node.object.name, scope) : null;

			if (from !== null) {
				return outside({name: node.property.name, from}, node);
			}

			return expression(
				'member',
				`.${node.property.name}`,
				[
					node.object.type === 'JSXIdentifier'
						? namedIn('values', node.object.name, node.object, scope)
						: lower(node.object, scope),
				],
				node,
			);
		}
		case 'JSXAttribute':
			return branch(
				'part',
				'attribute',
				node.name.type === 'JSXIdentifier'
					? node.name.name
					: `${node.name.namespace.name}:${node.name.name.name}`,
				[node.value ? lower(node.value, scope) : literal('boolean', 'true', node)],
				node,
			);
		case 'JSXSpreadAttribute':
			return part('spread', [lower(node.argument, scope)], node);
		case 'JSXExpressionContainer':
			return lower(node.expression, scope);
		case 'JSXSpreadChild':
			return part('spread', [lower(node.expression, scope)], node);
		case 'JSXText':
			return literal('string', shownText(node.value), node);
		case 'JSXEmptyExpression':
		case 'JSXOpeningElement':
		case 'JSXClosingElement':
		case 'JSXOpeningFragment':
		case 'JSXClosingFragment':
			return word(node.type, node);

		// Types
		case 'TSTypeAnnotation':
			return lower(node.typeAnnotation, scope);
		case 'TSParenthesizedType':
			return lower(node.typeAnnotation, scope);
		case 'TSAnyKeyword':
		case 'TSBigIntKeyword':
		case 'TSBooleanKeyword':
		case 'TSIntrinsicKeyword':
		case 'TSNeverKeyword':
		case 'TSNullKeyword':
		case 'TSNumberKeyword':
		case 'TSObjectKeyword':
		case 'TSStringKeyword':
		case 'TSSymbolKeyword':
		case 'TSUndefinedKeyword':
		case 'TSUnknownKeyword':
		case 'TSVoidKeyword':
		case 'TSThisType':
		case 'TSJSDocUnknownType':
			return type('keyword', node.type, [], node);
		case 'TSLiteralType':
			return node.literal.type === 'Literal'
				? type('literal', '', [lowerTypeLiteral(node.literal)], node)
				: type('literal', '', [lower(node.literal, scope)], node);
		case 'TSTemplateLiteralType':
			return type(
				'template',
				'',
				node.quasis.flatMap((quasi, index) => [
					word(quasi.value.raw, quasi),
					...lowerAll([node.types[index]], scope),
				]),
				node,
			);
		case 'TSArrayType':
			return type('array', '', [lower(node.elementType, scope)], node);
		case 'TSTupleType':
			return type('tuple', '', lowerAll(node.elementTypes, scope), node);
		case 'TSNamedTupleMember':
			return branch(
				'part',
				'named',
				`${node.label.name}${node.optional ? '?' : ''}`,
				[lower(node.elementType, scope)],
				node,
			);
		case 'TSOptionalType':
			return part('optional', [lower(node.typeAnnotation, scope)], node);
		case 'TSRestType':
			return part('rest', [lower(node.typeAnnotation, scope)], node);
		case 'TSUnionType':
			return type('union', '', unordered(lowerAll(node.types, scope)), node);
		case 'TSIntersectionType':
			return type('intersection', '', lowerAll(node.types, scope), node);
		case 'TSTypeLiteral':
			return record(node.members, node, scope);
		case 'TSTypeOperator':
			return type('operator', node.operator, [lower(node.typeAnnotation, scope)], node);
		case 'TSIndexedAccessType':
			return type('index', '', lowerAll([node.objectType, node.indexType], scope), node);
		case 'TSConditionalType':
			return type(
				'conditional',
				'',
				lowerAll([node.checkType, node.extendsType, node.trueType, node.falseType], scope),
				node,
			);
		case 'TSInferType':
			return type('infer', '', [lower(node.typeParameter, scope)], node);
		case 'TSMappedType': {
			const inside = within(scope, {values: [], types: [node.key.name]});
			return type(
				'mapped',
				flags({optional: `optional:${node.optional}`, readonly: `readonly:${node.readonly}`}),
				[
					namedIn('types', node.key.name, node.key, inside),
					lower(node.constraint, scope),
					orNothing(node.nameType, node, inside),
					orNothing(node.typeAnnotation, node, inside),
				],
				node,
			);
		}
		case 'TSFunctionType':
			return lowerFunctionType(node.type, node, scope);
		case 'TSConstructorType':
			return lowerFunctionType(`${node.type} ${flags({abstract: node.abstract})}`, node, scope);
		case 'TSTypeReference': {
			const args = node.typeArguments ? lowerAll(node.typeArguments.params, scope) : [];
			const name = lowerTypeName(node.typeName, scope);
			return namedType(
				name.role === 'outer' && name.from === '' ? name.name : '',
				args,
				name,
				node,
			);
		}
		case 'TSQualifiedName':
			return type('member', `.${node.right.name}`, [lower(node.left, scope)], node);
		case 'TSTypeQuery':
			return type(
				'typeof',
				'',
				[
					node.exprName.type === 'TSQualifiedName'
						? lowerValueName(node.exprName, scope)
						: lower(node.exprName, scope),
					...lowerAll([node.typeArguments], scope),
				],
				node,
			);
		case 'TSImportType':
			return type(
				'import',
				node.source.value,
				lowerAll([node.qualifier, node.typeArguments], scope),
				node,
			);
		case 'TSTypePredicate':
			return type(
				'predicate',
				flags({asserts: node.asserts}),
				lowerAll([node.parameterName, node.typeAnnotation], scope),
				node,
			);
		case 'TSTypeParameterInstantiation':
			return part('type arguments', lowerAll(node.params, scope), node);
		case 'TSTypeParameterDeclaration':
			return part('type parameters', lowerAll(node.params, scope), node);
		case 'TSTypeParameter':
			return branch(
				'part',
				'type parameter',
				flags({in: node.in, out: node.out, const: node.const}),
				[
					namedIn('types', node.name.name, node.name, scope),
					orNothing(node.constraint, node, scope),
					orNothing(node.default, node, scope),
				],
				node,
			);
		case 'TSPropertySignature':
		case 'TSIndexSignature':
		case 'TSCallSignatureDeclaration':
		case 'TSConstructSignatureDeclaration':
		case 'TSMethodSignature':
			return lowerSignature(node, scope);
		case 'TSInterfaceHeritage':
		case 'TSClassImplements':
			return part(node.type, lowerAll([node.expression, node.typeArguments], scope), node);
		case 'TSTypeAliasDeclaration':
		case 'TSInterfaceDeclaration':
		case 'TSEnumDeclaration':
			return statement(
				'named type',
				'',
				[namedIn('types', node.id.name, node.id, scope), lowerNamedType(node, scope)],
				node,
			);
		case 'TSInterfaceBody':
			return record(node.body, node, scope);
		case 'TSEnumBody':
			return part('enum body', lowerAll(node.members, scope), node);
		case 'TSEnumMember':
			return keyed(
				'enum member',
				node.id,
				node.computed,
				'',
				lowerAll([node.initializer], scope),
				node,
				scope,
			);
		case 'TSJSDocNullableType':
		case 'TSJSDocNonNullableType':
			return type(node.type, '', [lower(node.typeAnnotation, scope)], node);

		// Modules
		case 'TSModuleDeclaration':
			return part('namespace', lowerAll([node.body], scope), node);
		case 'TSModuleBlock':
			return lowerBlock(node.body, node, scope);
		case 'ExportNamedDeclaration':
			return part('export', lowerAll([node.declaration], scope), node);
		case 'ExportDefaultDeclaration':
			return part('export', [lower(node.declaration, scope)], node);
		case 'TSExportAssignment':
			return part('export', [lower(node.expression, scope)], node);
		case 'Program':
			return lowerBlock(node.body, node, scope);
		case 'Hashbang':
		case 'ImportDeclaration':
		case 'ImportSpecifier':
		case 'ImportDefaultSpecifier':
		case 'ImportNamespaceSpecifier':
		case 'ImportAttribute':
		case 'ExportAllDeclaration':
		case 'ExportSpecifier':
		case 'TSImportEqualsDeclaration':
		case 'TSExternalModuleReference':
		case 'TSNamespaceExportDeclaration':
			return word(node.type, node);
	}
};

const lowerValueName = (node: TSTypeName, scope: Scope): Tree =>
	node.type === 'TSQualifiedName'
		? expression('member', `.${node.right.name}`, [lowerValueName(node.left, scope)], node)
		: lower(node, scope);

// Modules.

const exportName = (node: ModuleExportName): string =>
	node.type === 'Literal' ? node.value : node.name;

const importsOf = (program: Program): Import[] => [
	...requiredIn(program),
	...program.body.flatMap(node =>
		node.type === 'ImportDeclaration'
			? node.specifiers.map(specifier => {
					const local = specifier.local.name;
					const from = node.source.value;

					switch (specifier.type) {
						case 'ImportSpecifier':
							return {local, name: exportName(specifier.imported), from};
						case 'ImportDefaultSpecifier':
							return {local, name: 'default', from};
						case 'ImportNamespaceSpecifier':
							return {local, name: '*', from};
					}
				})
			: [],
	),
];

const reexportsOf = (program: Program): Reexport[] => [
	...namesExported(program),
	...program.body.flatMap((node): Reexport[] => {
		switch (node.type) {
			case 'ExportAllDeclaration': {
				const from = node.source.value;
				return [{name: '*', exportedAs: node.exported ? exportName(node.exported) : '*', from}];
			}
			case 'ExportNamedDeclaration':
				return node.specifiers.map(specifier => ({
					name: exportName(specifier.local),
					exportedAs: exportName(specifier.exported),
					from: node.source?.value ?? '',
				}));
			case 'ExportDefaultDeclaration':
				return node.declaration.type === 'Identifier'
					? [{name: node.declaration.name, exportedAs: 'default', from: ''}]
					: [];
			default:
				return [];
		}
	}),
];

/** Names the file exports with `export {name as other}`, by their name inside it. */
const exportedNames = (program: Program): ReadonlyMap<string, string> =>
	new Map([
		...namesExported(program).map(({name, exportedAs}) => [name, exportedAs] as const),
		...program.body.flatMap(node => {
			if (node.type === 'ExportNamedDeclaration' && !node.source) {
				return node.specifiers.map(
					specifier => [exportName(specifier.local), exportName(specifier.exported)] as const,
				);
			}

			return node.type === 'ExportDefaultDeclaration' && node.declaration.type === 'Identifier'
				? [[node.declaration.name, 'default'] as const]
				: [];
		}),
	]);

type Top = Pick<Read, 'definitions' | 'script' | 'besides'>;

const NOTHING: Top = {definitions: [], script: [], besides: []};

const define = (
	name: string,
	role: Declared['role'],
	tree: Tree,
	span: Span,
	exportedAs: string | null,
	{file}: Scope,
): Top => ({
	definitions: [
		{
			name,
			role,
			tree,
			start: span.start,
			end: span.end,
			exportedAs,
			alsoNames: [],
			besides: [...file.besides],
		},
	],
	script: [],
	besides: [],
});

const runs = (script: readonly Tree[], {file}: Scope): Top => ({
	definitions: [],
	script,
	besides: [...file.besides],
});

/** Gets ready for another definition. */
const begin = (name: string, {file}: Scope): void => {
	file.within.name = name;
	file.besides.length = 0;
};

const roleOf = (tree: Tree): Declared['role'] =>
	tree.role === 'branch' && (tree.sort === 'function' || tree.sort === 'class')
		? tree.sort
		: 'constant';

const lowerTop = (
	node: Statement,
	exports: ReadonlyMap<string, string>,
	exported: 'named' | 'default' | 'no',
	scope: Scope,
): Top => {
	const exportedAs = (name: string): string | null =>
		exported === 'named' ? name : exported === 'default' ? 'default' : (exports.get(name) ?? null);
	begin('', scope);

	switch (node.type) {
		case 'ImportDeclaration':
		case 'ExportAllDeclaration':
		case 'TSImportEqualsDeclaration':
		case 'TSNamespaceExportDeclaration':
		case 'EmptyStatement':
			return NOTHING;
		case 'TSDeclareFunction':
		case 'TSModuleDeclaration':
			return {...NOTHING, besides: usesIn([lower(node, scope)])};
		case 'ExportNamedDeclaration':
			return node.declaration ? lowerTop(node.declaration, exports, 'named', scope) : NOTHING;
		case 'ExportDefaultDeclaration': {
			const value = node.declaration;

			switch (value.type) {
				case 'FunctionDeclaration':
				case 'ClassDeclaration':
				case 'TSInterfaceDeclaration':
					return lowerTop(value, exports, 'default', scope);
				case 'Identifier':
				case 'TSDeclareFunction':
					return NOTHING;
				default: {
					const tree = lower(value, scope);
					return define('default', roleOf(tree), tree, node, 'default', scope);
				}
			}
		}
		case 'FunctionDeclaration': {
			const name = node.id?.name ?? 'default';
			begin(name, scope);
			return define(name, 'function', lowerFunction(node, scope), node, exportedAs(name), scope);
		}
		case 'ClassDeclaration': {
			const name = node.id?.name ?? 'default';
			begin(name, scope);
			return define(name, 'class', lowerClass(node, scope), node, exportedAs(name), scope);
		}
		case 'TSTypeAliasDeclaration':
		case 'TSInterfaceDeclaration':
		case 'TSEnumDeclaration':
			begin(node.id.name, scope);
			return define(
				node.id.name,
				'type',
				lowerNamedType(node, scope),
				node,
				exportedAs(node.id.name),
				scope,
			);
		case 'VariableDeclaration':
			if (isRequiring(node)) {
				return NOTHING;
			}

			return together(
				node.declarations.map(declarator => {
					begin('', scope);

					if (declarator.id.type !== 'Identifier' || !declarator.init) {
						return runs(declarator.init ? [lowerDeclarator(declarator, '', scope)] : [], scope);
					}

					const name = declarator.id.name;
					begin(name, scope);
					scope.file.besides.push(...usesIn(lowerAll([declarator.id.typeAnnotation], scope)));
					const tree = lower(declarator.init, scope);
					const role = roleOf(tree);
					return define(
						name,
						role === 'constant' && node.kind !== 'const' ? 'variable' : role,
						tree,
						node.declarations.length === 1 ? node : declarator,
						exportedAs(name),
						scope,
					);
				}),
			);
		default: {
			const given = exportedIn(node);

			if (!given) {
				return runs(lowerStatement(node, scope), scope);
			}

			const properties = propertiesOf(given);
			return together(
				properties.length === 0
					? [lowerExported(given.name, given.value, node, scope)]
					: properties.map(each => lowerExported(each.key, each.value, each.node, scope)),
			);
		}
	}
};

/** Something that's exported as it's made. Anything else has a name already. */
const lowerExported = (name: string, value: Expression, span: Span, scope: Scope): Top => {
	if (value.type === 'Identifier' || isRequired(value)) {
		return NOTHING;
	}

	begin(name, scope);
	const tree = lower(value, scope);
	return define(name, roleOf(tree), tree, span, name, scope);
};

const together = (tops: readonly Top[]): Top => ({
	definitions: tops.flatMap(top => top.definitions),
	script: tops.flatMap(top => top.script),
	besides: tops.flatMap(top => top.besides),
});

type Programme = {readonly program: Program; readonly fatal: string | null};

const readAs = (path: string, source: string, sourceType?: 'commonjs'): Programme => {
	const {program, errors} = parseSync(path, source, {
		// JavaScript often has JSX in it, whatever the file is called.
		lang: /\.[cm]?jsx?$/.test(path) ? 'jsx' : undefined,
		sourceType,
		astType: 'ts',
		preserveParens: false,
	});
	return {program, fatal: errors.find(error => error.severity === 'Error')?.message ?? null};
};

const read = (path: string, source: string): Programme => {
	const first = readAs(path, source, path.endsWith('.cjs') ? 'commonjs' : undefined);
	const second =
		first.fatal !== null && /\.jsx?$/.test(path) ? readAs(path, source, 'commonjs') : first;
	return second.fatal === null ? second : first;
};

export const parseTypeScript = (path: string, source: string): Parsed => {
	const {program, fatal} = read(path, source);

	if (fatal !== null) {
		return {tag: 'unreadable', why: fatal};
	}

	const imports = importsOf(program);
	const scope: Scope = {
		file: {
			imports: new Map(imports.map(each => [each.local, each])),
			bindings: {count: 0},
			hasVar: /\bvar\b/.test(source),
			own: ownNames(program),
			within: {name: ''},
			besides: [],
		},
		values: new Map(),
		types: new Map(),
		parent: null,
		frame: {usesThis: false},
	};
	const exports = exportedNames(program);
	const top = together(program.body.map(node => lowerTop(node, exports, 'no', scope)));

	return {
		tag: 'read',
		read: {
			definitions: top.definitions,
			script: top.script,
			besides: top.besides,
			imports,
			reexports: reexportsOf(program),
		},
	};
};

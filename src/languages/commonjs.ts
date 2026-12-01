import type {Expression, Program, Statement, VariableDeclarator} from 'oxc-parser';
import type {Import, Reexport} from '../module.ts';
import type {Span} from '../tree.ts';

// What `require` and `module.exports` at the top of a file come to.

/** What `require('from')` gets, or `require('from').name`. */
const requiredBy = (
	node: Expression | null,
): {readonly from: string; readonly name: string} | null => {
	if (node?.type === 'MemberExpression' && node.property.type === 'Identifier' && !node.computed) {
		const inside = requiredBy(node.object.type === 'Super' ? null : node.object);
		return inside?.name === '*' ? {from: inside.from, name: node.property.name} : null;
	}

	if (
		node?.type !== 'CallExpression' ||
		node.callee.type !== 'Identifier' ||
		node.callee.name !== 'require'
	) {
		return null;
	}

	const [from] = node.arguments;
	return from?.type === 'Literal' && typeof from.value === 'string'
		? {from: from.value, name: '*'}
		: null;
};

export const isRequired = (node: Expression): boolean => requiredBy(node) !== null;

const importsIn = ({id, init}: VariableDeclarator): Import[] => {
	const required = requiredBy(init);

	if (!required) {
		return [];
	}

	if (id.type === 'Identifier') {
		return [{local: id.name, ...required}];
	}

	return id.type === 'ObjectPattern' && required.name === '*'
		? id.properties.flatMap((property): Import[] =>
				property.type === 'Property' &&
				property.key.type === 'Identifier' &&
				property.value.type === 'Identifier'
					? [{local: property.value.name, name: property.key.name, from: required.from}]
					: [],
			)
		: [];
};

/** Whether all that a statement does is `require` things. */
export const isRequiring = (node: Statement): boolean =>
	node.type === 'VariableDeclaration' &&
	node.declarations.every(declarator => importsIn(declarator).length > 0);

export const requiredIn = (program: Program): Import[] =>
	program.body.flatMap(node =>
		node.type === 'VariableDeclaration' && isRequiring(node)
			? node.declarations.flatMap(importsIn)
			: [],
	);

/** What `module.exports`, `exports.name` and `module.exports.name` are the name of, if a node is one. */
const exportedBy = (node: Expression | {readonly type: string}): string | null => {
	if (!('object' in node) || node.type !== 'MemberExpression' || node.computed) {
		return null;
	}

	const {object, property} = node;
	const name = property.type === 'Identifier' ? property.name : null;

	if (object.type === 'Identifier') {
		return object.name === 'module' && name === 'exports'
			? 'default'
			: object.name === 'exports'
				? name
				: null;
	}

	return exportedBy(object) === 'default' ? name : null;
};

type Exported = {readonly name: string; readonly value: Expression};

/** What a statement like `exports.name = value` exports. */
export const exportedIn = (node: Statement): Exported | null => {
	if (
		node.type !== 'ExpressionStatement' ||
		node.expression.type !== 'AssignmentExpression' ||
		node.expression.operator !== '='
	) {
		return null;
	}

	const {left, right} = node.expression;
	const name = exportedBy(left);
	return name === null ? null : {name, value: right};
};

/** The names that a file exports things by. */
export const namesExported = (program: Program): Reexport[] =>
	program.body.flatMap((node): Reexport[] => {
		const exported = exportedIn(node);

		if (!exported) {
			return [];
		}

		const {name, value} = exported;
		const required = requiredBy(value);

		if (required) {
			return name === 'default' && required.name === '*'
				? [{name: '*', exportedAs: '*', from: required.from}]
				: [{name: required.name, exportedAs: name, from: required.from}];
		}

		return value.type === 'Identifier'
			? [{name: value.name, exportedAs: name, from: ''}]
			: propertiesOf(exported).flatMap(({key, value: inside}) =>
					inside.type === 'Identifier' ? [{name: inside.name, exportedAs: key, from: ''}] : [],
				);
	});

type ExportedProperty = {
	readonly key: string;
	readonly value: Expression;
	readonly node: Span;
};

/** What's in `module.exports = {}`, when that's what it is and everything in it has a name. */
export const propertiesOf = ({name, value}: Exported): readonly ExportedProperty[] => {
	if (name !== 'default' || value.type !== 'ObjectExpression') {
		return [];
	}

	const properties = value.properties.flatMap((property): ExportedProperty[] =>
		property.type === 'Property' && property.key.type === 'Identifier' && !property.computed
			? [{key: property.key.name, value: property.value, node: property}]
			: [],
	);
	return properties.length === value.properties.length ? properties : [];
};

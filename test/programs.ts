import fc from 'fast-check';
import type {Language} from '../src/module.ts';

// Small programs, made up, and written out in either language.

type Operator = '+' | '-' | '*' | '<' | '==';

type Expression =
	| {readonly tag: 'number'; readonly value: number}
	| {readonly tag: 'text'; readonly value: string}
	| {readonly tag: 'local'; readonly index: number}
	| {readonly tag: 'call'; readonly name: string; readonly args: readonly Expression[]}
	| {
			readonly tag: 'binary';
			readonly operator: Operator;
			readonly left: Expression;
			readonly right: Expression;
	  };

type Program = {readonly lets: readonly Expression[]; readonly result: Expression};

const OPERATORS: readonly Operator[] = ['+', '-', '*', '<', '=='];
const PARAMETERS = 2;

const {expression} = fc.letrec<{expression: Expression}>(tie => ({
	expression: fc.oneof(
		{maxDepth: 4, depthSize: 'small'},
		fc.record({tag: fc.constant('number' as const), value: fc.nat({max: 99})}),
		fc.record({tag: fc.constant('text' as const), value: fc.constantFrom('a', 'b', 'a b')}),
		fc.record({tag: fc.constant('local' as const), index: fc.nat({max: 5})}),
		fc.record({
			tag: fc.constant('call' as const),
			name: fc.constantFrom('go', 'stop', 'turn'),
			args: fc.array(tie('expression'), {minLength: 1, maxLength: 3}),
		}),
		fc.record({
			tag: fc.constant('binary' as const),
			operator: fc.constantFrom(...OPERATORS),
			left: tie('expression'),
			right: tie('expression'),
		}),
	),
}));

export const program: fc.Arbitrary<Program> = fc.record({
	lets: fc.array(expression, {minLength: 1, maxLength: 5}),
	result: expression,
});

/** A program too big not to report when it's there twice. */
export const bigProgram: fc.Arbitrary<Program> = fc.record({
	lets: fc.array(
		fc.record({
			tag: fc.constant('call' as const),
			name: fc.constantFrom('go', 'stop', 'turn'),
			args: fc.tuple(expression, expression),
		}),
		{minLength: 8, maxLength: 10},
	),
	result: expression,
});

/** What the local at each place is called. */
type Names = (index: number) => string;

const writeExpression = (
	language: Language,
	each: Expression,
	locals: number,
	names: Names,
): string => {
	const inner = (one: Expression): string => writeExpression(language, one, locals, names);

	switch (each.tag) {
		case 'number':
			return String(each.value);
		case 'text':
			return `"${each.value}"`;
		case 'local':
			return names(each.index % locals);
		case 'call':
			return `${each.name}(${each.args.map(inner).join(', ')})`;
		case 'binary': {
			const text = `${inner(each.left)} ${each.operator} ${inner(each.right)}`;
			return language === 'gleam' ? `{ ${text} }` : `(${text})`;
		}
	}
};

/** A program as a function called `f`. */
export const write = (language: Language, {lets, result}: Program, names: Names): string => {
	const parameters = Array.from({length: PARAMETERS}, (_each, index) => names(index)).join(', ');
	const values = lets.map((each, index) =>
		writeExpression(language, each, PARAMETERS + index, names),
	);
	const last = writeExpression(language, result, PARAMETERS + lets.length, names);

	return language === 'gleam'
		? [
				`fn f(${parameters}) {`,
				...values.map((value, index) => `  let ${names(PARAMETERS + index)} = ${value}`),
				`  ${last}`,
				'}',
			].join('\n')
		: [
				`const f = (${parameters}) => {`,
				...values.map((value, index) => `\tconst ${names(PARAMETERS + index)} = ${value};`),
				`\treturn ${last};`,
				'};',
			].join('\n');
};

export const plain: Names = index => `a${index}`;
export const other: Names = index => `z${index * 7}`;

/** How many operators a program has. */
const operatorsIn = (each: Expression): number => {
	switch (each.tag) {
		case 'number':
		case 'text':
		case 'local':
			return 0;
		case 'call':
			return each.args.reduce((sum, arg) => sum + operatorsIn(arg), 0);
		case 'binary':
			return 1 + operatorsIn(each.left) + operatorsIn(each.right);
	}
};

const nextOperator = (operator: Operator): Operator =>
	OPERATORS[(OPERATORS.indexOf(operator) + 1) % OPERATORS.length] ?? '+';

/** Changes the operator at a place, counting from the left. */
const changeOperator = (each: Expression, place: number): Expression => {
	switch (each.tag) {
		case 'number':
		case 'text':
		case 'local':
			return each;
		case 'call':
			return {
				...each,
				args: each.args.map((arg, index) =>
					changeOperator(
						arg,
						place - each.args.slice(0, index).reduce((sum, before) => sum + operatorsIn(before), 0),
					),
				),
			};
		case 'binary':
			return place === 0
				? {...each, operator: nextOperator(each.operator)}
				: {
						...each,
						left: changeOperator(each.left, place - 1),
						right: changeOperator(each.right, place - 1 - operatorsIn(each.left)),
					};
	}
};

/** A program with one operator changed, or null when it has none. */
export const withOtherOperator = ({lets, result}: Program, seed: number): Program | null => {
	const all = [...lets, result];
	const counts = all.map(operatorsIn);
	const count = counts.reduce((sum, each) => sum + each, 0);

	if (count === 0) {
		return null;
	}

	const place = seed % count;
	const changed = all.map((each, index) => {
		const before = counts.slice(0, index).reduce((sum, one) => sum + one, 0);
		const own = counts[index] ?? 0;
		return place >= before && place < before + own ? changeOperator(each, place - before) : each;
	});

	return {lets: changed.slice(0, -1), result: changed.at(-1) ?? result};
};

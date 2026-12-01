/**
 * The types of `glance.js`, which is glance 7.0.0 compiled to JavaScript:
 * https://hexdocs.pm/glance/7.0.0/glance.html. Every value says which
 * constructor made it in `tag`. Offsets are counted in bytes of UTF-8.
 */

export type List<T> = {readonly head?: T; toArray(): T[]};

export type Option<T> = {readonly tag: 'Some'; readonly 0: T} | {readonly tag: 'None'};

export type Span = {readonly start: number; readonly end: number};

export type Definition<T> = {readonly attributes: List<Attribute>; readonly definition: T};

export type Attribute = {readonly name: string; readonly arguments: List<Expression>};

export type Module = {
	readonly imports: List<Definition<Import>>;
	readonly custom_types: List<Definition<CustomType>>;
	readonly type_aliases: List<Definition<TypeAlias>>;
	readonly constants: List<Definition<Constant>>;
	readonly functions: List<Definition<Function>>;
};

export type Publicity = {readonly tag: 'Public' | 'Private'};

export type Function = {
	readonly location: Span;
	readonly name: string;
	readonly publicity: Publicity;
	readonly parameters: List<FunctionParameter>;
	readonly return: Option<Type>;
	readonly body: List<Statement>;
};

export type Statement =
	| {
			readonly tag: 'Use';
			readonly location: Span;
			readonly patterns: List<UsePattern>;
			readonly function: Expression;
	  }
	| {
			readonly tag: 'Assignment';
			readonly location: Span;
			readonly kind:
				{readonly tag: 'Let'} | {readonly tag: 'LetAssert'; readonly message: Option<Expression>};
			readonly pattern: Pattern;
			readonly annotation: Option<Type>;
			readonly value: Expression;
	  }
	| {
			readonly tag: 'Assert';
			readonly location: Span;
			readonly expression: Expression;
			readonly message: Option<Expression>;
	  }
	| {readonly tag: 'Expression'; readonly 0: Expression};

export type UsePattern = {readonly pattern: Pattern; readonly annotation: Option<Type>};

export type Pattern =
	| {
			readonly tag: 'PatternInt' | 'PatternFloat' | 'PatternString';
			readonly location: Span;
			readonly value: string;
	  }
	| {
			readonly tag: 'PatternDiscard' | 'PatternVariable';
			readonly location: Span;
			readonly name: string;
	  }
	| {readonly tag: 'PatternTuple'; readonly location: Span; readonly elements: List<Pattern>}
	| {
			readonly tag: 'PatternList';
			readonly location: Span;
			readonly elements: List<Pattern>;
			readonly tail: Option<Pattern>;
	  }
	| {
			readonly tag: 'PatternAssignment';
			readonly location: Span;
			readonly pattern: Pattern;
			readonly name: string;
	  }
	| {
			readonly tag: 'PatternConcatenate';
			readonly location: Span;
			readonly prefix: string;
			readonly prefix_name: Option<AssignmentName>;
			readonly rest_name: AssignmentName;
	  }
	| {
			readonly tag: 'PatternBitString';
			readonly location: Span;
			readonly segments: List<readonly [Pattern, List<SegmentOption<BitArraySize>>]>;
	  }
	| {
			readonly tag: 'PatternVariant';
			readonly location: Span;
			readonly module: Option<string>;
			readonly constructor$: string;
			readonly arguments: List<Field<Pattern>>;
			readonly with_spread: boolean;
	  };

export type Expression =
	| {
			readonly tag: 'Int' | 'Float' | 'String';
			readonly location: Span;
			readonly value: string;
	  }
	| {readonly tag: 'Variable'; readonly location: Span; readonly name: string}
	| {
			readonly tag: 'NegateInt' | 'NegateBool';
			readonly location: Span;
			readonly value: Expression;
	  }
	| {readonly tag: 'Block'; readonly location: Span; readonly statements: List<Statement>}
	| {
			readonly tag: 'Panic' | 'Todo';
			readonly location: Span;
			readonly message: Option<Expression>;
	  }
	| {readonly tag: 'Tuple'; readonly location: Span; readonly elements: List<Expression>}
	| {
			readonly tag: 'List';
			readonly location: Span;
			readonly elements: List<Expression>;
			readonly rest: Option<Expression>;
	  }
	| {
			readonly tag: 'Fn';
			readonly location: Span;
			readonly arguments: List<FnParameter>;
			readonly return_annotation: Option<Type>;
			readonly body: List<Statement>;
	  }
	| {
			readonly tag: 'RecordUpdate';
			readonly location: Span;
			readonly module: Option<string>;
			readonly constructor$: string;
			readonly record: Expression;
			readonly fields: List<RecordUpdateField>;
	  }
	| {
			readonly tag: 'FieldAccess';
			readonly location: Span;
			readonly container: Expression;
			readonly label: string;
	  }
	| {
			readonly tag: 'Call';
			readonly location: Span;
			readonly function: Expression;
			readonly arguments: List<Field<Expression>>;
	  }
	| {
			readonly tag: 'TupleIndex';
			readonly location: Span;
			readonly tuple: Expression;
			readonly index: number;
	  }
	| {
			readonly tag: 'FnCapture';
			readonly location: Span;
			readonly label: Option<string>;
			readonly function: Expression;
			readonly arguments_before: List<Field<Expression>>;
			readonly arguments_after: List<Field<Expression>>;
	  }
	| {
			readonly tag: 'BitString';
			readonly location: Span;
			readonly segments: List<readonly [Expression, List<SegmentOption<Expression>>]>;
	  }
	| {
			readonly tag: 'Case';
			readonly location: Span;
			readonly subjects: List<Expression>;
			readonly clauses: List<Clause>;
	  }
	| {
			readonly tag: 'BinaryOperator';
			readonly location: Span;
			readonly name: BinaryOperator;
			readonly left: Expression;
			readonly right: Expression;
	  }
	| {
			readonly tag: 'Echo';
			readonly location: Span;
			readonly expression: Option<Expression>;
			readonly message: Option<Expression>;
	  };

export type Clause = {
	readonly patterns: List<List<Pattern>>;
	readonly guard: Option<Expression>;
	readonly body: Expression;
};

export type SegmentOption<T> =
	| {
			readonly tag:
				| 'BytesOption'
				| 'IntOption'
				| 'FloatOption'
				| 'BitsOption'
				| 'Utf8Option'
				| 'Utf16Option'
				| 'Utf32Option'
				| 'Utf8CodepointOption'
				| 'Utf16CodepointOption'
				| 'Utf32CodepointOption'
				| 'SignedOption'
				| 'UnsignedOption'
				| 'BigOption'
				| 'LittleOption'
				| 'NativeOption';
	  }
	| {readonly tag: 'SizeValueOption'; readonly 0: T}
	| {readonly tag: 'SizeOption' | 'UnitOption'; readonly 0: number};

export type BitArraySize =
	| {readonly tag: 'BitArraySizeInt'; readonly location: Span; readonly value: string}
	| {readonly tag: 'BitArraySizeVariable'; readonly location: Span; readonly name: string}
	| {
			readonly tag: 'BitArraySizeBinaryOperator';
			readonly location: Span;
			readonly operator: {readonly tag: string};
			readonly left: BitArraySize;
			readonly right: BitArraySize;
	  }
	| {readonly tag: 'BitArraySizeBlock'; readonly location: Span; readonly inner: BitArraySize};

export type BinaryOperator = {
	readonly tag:
		| 'And'
		| 'Or'
		| 'Eq'
		| 'NotEq'
		| 'LtInt'
		| 'LtEqInt'
		| 'LtFloat'
		| 'LtEqFloat'
		| 'GtEqInt'
		| 'GtInt'
		| 'GtEqFloat'
		| 'GtFloat'
		| 'Pipe'
		| 'AddInt'
		| 'AddFloat'
		| 'SubInt'
		| 'SubFloat'
		| 'MultInt'
		| 'MultFloat'
		| 'DivInt'
		| 'DivFloat'
		| 'RemainderInt'
		| 'Concatenate';
};

export type FnParameter = {readonly name: AssignmentName; readonly type_: Option<Type>};

export type FunctionParameter = {
	readonly label: Option<string>;
	readonly name: AssignmentName;
	readonly type_: Option<Type>;
};

export type AssignmentName = {readonly tag: 'Named' | 'Discarded'; readonly 0: string};

export type Import = {
	readonly location: Span;
	readonly module: string;
	readonly alias: Option<AssignmentName>;
	readonly unqualified_types: List<UnqualifiedImport>;
	readonly unqualified_values: List<UnqualifiedImport>;
};

export type Constant = {
	readonly location: Span;
	readonly name: string;
	readonly publicity: Publicity;
	readonly annotation: Option<Type>;
	readonly value: Expression;
};

export type UnqualifiedImport = {readonly name: string; readonly alias: Option<string>};

export type TypeAlias = {
	readonly location: Span;
	readonly name: string;
	readonly publicity: Publicity;
	readonly parameters: List<string>;
	readonly aliased: Type;
};

export type CustomType = {
	readonly location: Span;
	readonly name: string;
	readonly publicity: Publicity;
	readonly opaque_: boolean;
	readonly parameters: List<string>;
	readonly variants: List<Variant>;
};

export type Variant = {
	readonly name: string;
	readonly fields: List<VariantField>;
	readonly attributes: List<Attribute>;
};

export type RecordUpdateField = {readonly label: string; readonly item: Option<Expression>};

export type VariantField =
	| {readonly tag: 'LabelledVariantField'; readonly item: Type; readonly label: string}
	| {readonly tag: 'UnlabelledVariantField'; readonly item: Type};

export type Field<T> =
	| {
			readonly tag: 'LabelledField';
			readonly label: string;
			readonly label_location: Span;
			readonly item: T;
	  }
	| {readonly tag: 'ShorthandField'; readonly label: string; readonly location: Span}
	| {readonly tag: 'UnlabelledField'; readonly item: T};

export type Type =
	| {
			readonly tag: 'NamedType';
			readonly location: Span;
			readonly name: string;
			readonly module: Option<string>;
			readonly parameters: List<Type>;
	  }
	| {readonly tag: 'TupleType'; readonly location: Span; readonly elements: List<Type>}
	| {
			readonly tag: 'FunctionType';
			readonly location: Span;
			readonly parameters: List<Type>;
			readonly return: Type;
	  }
	| {
			readonly tag: 'VariableType' | 'HoleType';
			readonly location: Span;
			readonly name: string;
	  };

export type ParseError =
	| {readonly tag: 'UnexpectedEndOfInput'}
	| {
			readonly tag: 'UnexpectedToken';
			readonly token: {readonly tag: string};
			readonly position: {readonly byte_offset: number};
	  };

export declare const parse: (
	source: string,
) =>
	| {readonly tag: 'Ok'; readonly module: Module}
	| {readonly tag: 'Error'; readonly error: ParseError};

/** Gleam's syntax, in the same shapes as glance's. */

export type Span = {readonly start: number; readonly end: number};

export type Attribute = {readonly name: string; readonly arguments: readonly Expression[]};

export type Attributed<T> = {readonly attributes: readonly Attribute[]; readonly definition: T};

export type Module = {
	readonly imports: readonly Import[];
	readonly functions: ReadonlyArray<Attributed<Function>>;
	readonly constants: ReadonlyArray<Attributed<Constant>>;
	readonly customTypes: ReadonlyArray<Attributed<CustomType>>;
	readonly typeAliases: ReadonlyArray<Attributed<TypeAlias>>;
};

export type Unqualified = {readonly name: string; readonly alias: string | null};

/** A name, or one that starts with `_` and says what's ignored. */
export type AssignmentName = {readonly name: string; readonly isDiscarded: boolean};

export type Import = {
	readonly location: Span;
	readonly module: string;
	readonly alias: AssignmentName | null;
	readonly types: readonly Unqualified[];
	readonly values: readonly Unqualified[];
};

export type Function = {
	readonly location: Span;
	readonly name: string;
	readonly isPublic: boolean;
	readonly parameters: readonly FunctionParameter[];
	readonly returns: Type | null;
	readonly body: readonly Statement[];
};

export type FunctionParameter = {
	readonly label: string | null;
	readonly name: AssignmentName;
	readonly type: Type | null;
};

export type Constant = {
	readonly location: Span;
	readonly name: string;
	readonly isPublic: boolean;
	readonly annotation: Type | null;
	readonly value: Expression;
};

export type TypeAlias = {
	readonly location: Span;
	readonly name: string;
	readonly isPublic: boolean;
	readonly parameters: readonly string[];
	readonly aliased: Type;
};

export type CustomType = {
	readonly location: Span;
	readonly name: string;
	readonly isPublic: boolean;
	readonly isOpaque: boolean;
	readonly parameters: readonly string[];
	readonly variants: readonly Variant[];
};

export type Variant = {
	readonly name: string;
	readonly fields: readonly VariantField[];
	readonly attributes: readonly Attribute[];
};

export type VariantField = {readonly label: string | null; readonly item: Type};

export type Type =
	| {
			readonly tag: 'NamedType';
			readonly location: Span;
			readonly name: string;
			readonly module: string | null;
			readonly parameters: readonly Type[];
	  }
	| {readonly tag: 'TupleType'; readonly location: Span; readonly elements: readonly Type[]}
	| {
			readonly tag: 'FunctionType';
			readonly location: Span;
			readonly parameters: readonly Type[];
			readonly returns: Type;
	  }
	| {
			readonly tag: 'VariableType' | 'HoleType';
			readonly location: Span;
			readonly name: string;
	  };

export type Statement =
	| {
			readonly tag: 'Use';
			readonly location: Span;
			readonly patterns: readonly UsePattern[];
			readonly function: Expression;
	  }
	| {
			readonly tag: 'Assignment';
			readonly location: Span;
			readonly isAssert: boolean;
			readonly message: Expression | null;
			readonly pattern: Pattern;
			readonly annotation: Type | null;
			readonly value: Expression;
	  }
	| {
			readonly tag: 'Assert';
			readonly location: Span;
			readonly expression: Expression;
			readonly message: Expression | null;
	  }
	| {readonly tag: 'Expression'; readonly expression: Expression};

export type UsePattern = {readonly pattern: Pattern; readonly annotation: Type | null};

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
	| {readonly tag: 'PatternTuple'; readonly location: Span; readonly elements: readonly Pattern[]}
	| {
			readonly tag: 'PatternList';
			readonly location: Span;
			readonly elements: readonly Pattern[];
			readonly tail: Pattern | null;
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
			readonly prefixName: AssignmentName | null;
			readonly restName: AssignmentName;
	  }
	| {
			readonly tag: 'PatternBitString';
			readonly location: Span;
			readonly segments: ReadonlyArray<Segment<Pattern, BitArraySize>>;
	  }
	| {
			readonly tag: 'PatternVariant';
			readonly location: Span;
			readonly module: string | null;
			readonly constructor_: string;
			readonly arguments: ReadonlyArray<Field<Pattern>>;
			readonly withSpread: boolean;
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
	| {readonly tag: 'Block'; readonly location: Span; readonly statements: readonly Statement[]}
	| {
			readonly tag: 'Panic' | 'Todo';
			readonly location: Span;
			readonly message: Expression | null;
	  }
	| {readonly tag: 'Tuple'; readonly location: Span; readonly elements: readonly Expression[]}
	| {
			readonly tag: 'List';
			readonly location: Span;
			readonly elements: readonly Expression[];
			readonly rest: Expression | null;
	  }
	| Fn
	| {
			readonly tag: 'RecordUpdate';
			readonly location: Span;
			readonly module: string | null;
			readonly constructor_: string;
			readonly record: Expression;
			readonly fields: readonly RecordUpdateField[];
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
			readonly arguments: ReadonlyArray<Field<Expression>>;
	  }
	| {
			readonly tag: 'TupleIndex';
			readonly location: Span;
			readonly tuple: Expression;
			readonly index: number;
	  }
	| Capture
	| {
			readonly tag: 'BitString';
			readonly location: Span;
			readonly segments: ReadonlyArray<Segment<Expression, Expression>>;
	  }
	| {
			readonly tag: 'Case';
			readonly location: Span;
			readonly subjects: readonly Expression[];
			readonly clauses: readonly Clause[];
	  }
	| {
			readonly tag: 'BinaryOperator';
			readonly location: Span;
			readonly operator: BinaryOperator;
			readonly left: Expression;
			readonly right: Expression;
	  }
	| {
			readonly tag: 'Echo';
			readonly location: Span;
			readonly expression: Expression | null;
			readonly message: Expression | null;
	  };

export type Fn = {
	readonly tag: 'Fn';
	readonly location: Span;
	readonly parameters: readonly FnParameter[];
	readonly returns: Type | null;
	readonly body: readonly Statement[];
};

export type Capture = {
	readonly tag: 'FnCapture';
	readonly location: Span;
	readonly label: string | null;
	readonly function: Expression;
	readonly before: ReadonlyArray<Field<Expression>>;
	readonly after: ReadonlyArray<Field<Expression>>;
};

export type FnParameter = {readonly name: AssignmentName; readonly type: Type | null};

export type RecordUpdateField = {readonly label: string; readonly item: Expression | null};

export type Clause = {
	readonly patterns: ReadonlyArray<readonly Pattern[]>;
	readonly guard: Expression | null;
	readonly body: Expression;
};

export type Field<T> =
	| {
			readonly tag: 'LabelledField';
			readonly label: string;
			readonly labelLocation: Span;
			readonly item: T;
	  }
	| {readonly tag: 'ShorthandField'; readonly label: string; readonly location: Span}
	| {readonly tag: 'UnlabelledField'; readonly item: T};

export type Segment<T, Size> = {
	readonly value: T;
	readonly options: ReadonlyArray<SegmentOption<Size>>;
};

export type SegmentOption<Size> =
	| {readonly tag: 'Named'; readonly name: string}
	| {readonly tag: 'Size'; readonly value: Size}
	| {readonly tag: 'SizeNumber' | 'Unit'; readonly value: string};

export type BitArraySize =
	| {readonly tag: 'BitArraySizeInt'; readonly location: Span; readonly value: string}
	| {readonly tag: 'BitArraySizeVariable'; readonly location: Span; readonly name: string}
	| {
			readonly tag: 'BitArraySizeBinaryOperator';
			readonly location: Span;
			readonly operator: BinaryOperator;
			readonly left: BitArraySize;
			readonly right: BitArraySize;
	  }
	| {readonly tag: 'BitArraySizeBlock'; readonly location: Span; readonly inner: BitArraySize};

export type BinaryOperator =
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

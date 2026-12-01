/** What oxlint gives a rule. */
type Context = {
	readonly cwd: string;
	readonly filename: string;
	readonly sourceCode: {readonly text: string};
	readonly report: (problem: {
		readonly message: string;
		readonly loc: {readonly start: {readonly line: number}};
	}) => unknown;
};

export declare const copies: {
	readonly create: (context: Context) => {readonly Program: () => void};
};

declare const plugin: {
	readonly meta: {readonly name: 'samey'};
	readonly rules: {readonly copies: {readonly create: () => object}};
};

export default plugin;

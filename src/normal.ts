import {IS} from './forest.ts';
import {hashOf, mix} from './hash.ts';
import type {Definition, Module} from './module.ts';

/** Some nodes in a row, after a token for what they're in. */
export type Stretch = {readonly token: number; readonly from: number; readonly to: number};

/** Some code with what doesn't matter taken out, so two pieces can be compared. */
export type Normal = {
	/** The same when they're alike down to what their locals are called. */
	readonly exact: number;
	/** The same when they're alike once their locals are renamed consistently. */
	readonly renamed: number;
	/** The same when they're alike once locals are renamed, but for what's in `slots`. */
	readonly loose: number;
	/** The literals and the names from outside, in order. */
	readonly slots: readonly Slot[];
};

export type Slot = {readonly node: number; readonly value: number};

type Hash = {one: number; two: number};

const begin = (): Hash => ({one: 0x811c9dc5, two: 0x811c9dc5});

const add = (hash: Hash, next: number): void => {
	hash.one = mix(hash.one, next);
	hash.two = (Math.imul(hash.two, 0x01000193) ^ next) >>> 0;
};

/** Both halves in one number, less the bits that don't fit. */
const joined = ({one, two}: Hash): number => one * 0x100000 + (two >>> 12);

const ITSELF = hashOf('itself');

/** What an outer stands for, as a number. */
type Values = (module: Module, ref: number) => number;

export const normalise = (
	module: Module,
	stretches: readonly Stretch[],
	self: Definition | null,
	valueOf: Values,
): Normal => {
	const {marks, own, loose: looseOf, refs} = module.forest;
	const exact = begin();
	const renamed = begin();
	const loose = begin();
	const numbers = new Map<number, number>();
	const slots: Slot[] = [];

	const everywhere = (next: number): void => {
		add(exact, next);
		add(renamed, next);
		add(loose, next);
	};

	const isSelf = (ref: number): boolean => {
		const name = module.names[ref];
		return self !== null && name?.from === '' && name.name === self.name;
	};

	const slot = (node: number, value: number): void => {
		slots.push({node, value});
		add(exact, value);
		add(renamed, value);
		add(loose, looseOf[node] ?? 0);
	};

	stretches.forEach(({token, from, to}) => {
		if (token !== 0) {
			everywhere(token);
		}

		marks.subarray(from, to).forEach((mark, index) => {
			const node = from + index;
			const ref = refs[node] ?? 0;

			if (mark === IS.local) {
				const number = numbers.get(ref) ?? numbers.size;
				numbers.set(ref, number);
				everywhere(number);
				add(exact, own[node] ?? 0);
			} else if (mark === IS.outer) {
				slot(node, isSelf(ref) ? ITSELF : valueOf(module, ref));
			} else if (mark <= IS.regex) {
				slot(node, own[node] ?? 0);
			} else {
				everywhere(own[node] ?? 0);
			}
		});
	});

	return {exact: joined(exact), renamed: joined(renamed), loose: joined(loose), slots};
};

/** Names as they're written, so that it stays the same whatever they stand for. */
export const byName: Values = (module, ref) => hashOf(module.names[ref]?.name ?? '');

/** The first eight hex digits. */
export const shown = (hash: number): string =>
	Math.floor(hash / 0x100000)
		.toString(16)
		.padStart(8, '0');

import {describe, expect, test} from 'bun:test';
import fc from 'fast-check';
import type {Language} from '../src/module.ts';
import {bigProgram, other, plain, program, withOtherOperator, write} from './programs.ts';
import {briefly, compare, findingsIn} from './support.ts';

const LANGUAGES: readonly Language[] = ['typescript', 'gleam'];

LANGUAGES.forEach(language =>
	describe(language, () => {
		const isSame = (one: string, two: string): boolean =>
			['exact', 'renamed'].includes(compare(language, one, two));

		test('renaming every local consistently makes no difference', () => {
			fc.assert(
				fc.property(program, each =>
					isSame(write(language, each, plain), write(language, each, other)),
				),
			);
		});

		test('two programs are the same only when they would be written the same', () => {
			fc.assert(
				fc.property(program, program, (one, two) => {
					const same = write(language, one, plain) === write(language, two, plain);
					expect(isSame(write(language, one, plain), write(language, two, other))).toBe(same);
				}),
			);
		});

		test('changing one operator makes it different', () => {
			fc.assert(
				fc.property(program, fc.nat(), (each, seed) => {
					const changed = withOtherOperator(each, seed);
					fc.pre(changed !== null);

					if (changed !== null) {
						expect(
							compare(language, write(language, each, plain), write(language, changed, plain)),
						).toBe('different');
					}
				}),
			);
		});

		test('changing the order of two lines makes it different', () => {
			fc.assert(
				fc.property(program, fc.nat(), ({lets, result}, seed) => {
					const at = seed % lets.length;
					const swapped = lets.map((each, index) =>
						index === at ? (lets[0] ?? each) : index === 0 ? (lets[at] ?? each) : each,
					);
					const one = write(language, {lets, result}, plain);
					const two = write(language, {lets: swapped, result}, plain);
					fc.pre(one !== two);
					expect(isSame(one, two)).toBe(false);
				}),
			);
		});

		test('a copy is found whatever its locals are called, and only once', async () => {
			const ending = language === 'gleam' ? 'gleam' : 'ts';

			await fc.assert(
				fc.asyncProperty(bigProgram, async each => {
					const found = briefly(
						await findingsIn({
							[`src/one.${ending}`]: write(language, each, plain),
							[`src/two.${ending}`]: write(language, each, other),
						}),
					);
					const whole = `renamed function src/one.${ending}:1 src/two.${ending}:1`;
					expect(found).toContain(whole);
					// Whatever else there is repeats inside the one that stays.
					expect(found.filter(line => line !== whole && line.includes('two'))).toEqual([]);
				}),
				{numRuns: 30},
			);
		});
	}),
);

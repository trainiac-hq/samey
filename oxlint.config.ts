import {defineConfig} from 'oxlint';

export default defineConfig({
	plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'import'],
	categories: {correctness: 'error'},
	options: {typeAware: true},
	env: {builtin: true, es2024: true},
	ignorePatterns: ['test/glance/build/**', 'test/glance/*.js'],
	jsPlugins: ['eslint-plugin-functional', './oxlint.js'],
	rules: {
		'no-var': 'error',
		'no-void': 'error',
		'no-empty': 'error',
		'import/first': 'error',
		'oxc/no-accumulating-spread': 'error',
		'typescript/no-explicit-any': 'error',
		'typescript/no-empty-function': 'error',
		'typescript/no-empty-object-type': 'error',
		'typescript/no-floating-promises': ['error', {ignoreVoid: false, ignoreIIFE: false}],
		'typescript/no-misused-promises': 'error',
		'no-unused-vars': [
			'error',
			{vars: 'all', args: 'after-used', caughtErrors: 'all', ignoreRestSiblings: false},
		],
		'typescript/switch-exhaustiveness-check': [
			'error',
			{
				considerDefaultExhaustiveForUnions: true,
				requireDefaultForNonUnion: true,
				allowDefaultCaseForExhaustiveSwitch: false,
			},
		],
		'samey/copies': 'error',
		'functional/no-let': 'error',
		'functional/no-loop-statements': 'error',
		'functional/no-classes': 'error',
		'functional/no-this-expressions': 'error',
	},
});

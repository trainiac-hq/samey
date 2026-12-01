// Names each of glance's values by its constructor, so a caller can tell them
// apart with `value.tag` whatever the bundler called the classes.
import * as option from './build/dev/javascript/gleam_stdlib/gleam/option.mjs';
import * as glance from './build/dev/javascript/glance/glance.mjs';
import * as token from './build/dev/javascript/glexer/glexer/token.mjs';
import {CustomType, Ok} from './build/dev/javascript/prelude.mjs';

[option, glance, token].forEach(module =>
	Object.entries(module)
		.filter(([, value]) => value?.prototype instanceof CustomType)
		.forEach(([tag, type]) => Object.defineProperty(type.prototype, 'tag', {value: tag})),
);

export const parse = source => {
	const result = glance.module(source);
	return result instanceof Ok ? {tag: 'Ok', module: result[0]} : {tag: 'Error', error: result[0]};
};

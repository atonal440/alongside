import * as v from 'valibot';

/** A name a batch gives something it creates, so later commands can point to it as `@name`. */
export const ClientRefSchema = v.pipe(v.string(), v.regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  v.check(value => !['constructor', 'prototype', '__proto__'].includes(value), 'Client reference uses a reserved object key.'));

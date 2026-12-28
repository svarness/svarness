import * as v from 'valibot';

// Valibot object schemas also accept arrays. Keep the original map, including
// vendor fields, when validating an opaque schema or a stored document.
const properties = v.looseObject({});

export type Fields = v.InferInput<typeof properties>;

export const object_value = v.custom<Fields>(
	(value) => !Array.isArray(value) && v.is(properties, value),
);

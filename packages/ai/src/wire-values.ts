import * as v from 'valibot';

// Provider frames may carry vendor extensions. Check the envelope here;
// adapters validate the specific members they consume.
export const wire_object = v.pipe(
	v.unknown(),
	v.check((value) => !Array.isArray(value)),
	v.looseObject({}),
);

export type WireObject = v.InferOutput<typeof wire_object>;

export function is_object<T>(value: T): value is T & WireObject {
	return v.is(wire_object, value);
}

const string_value = v.string();
const number_value = v.pipe(v.number(), v.finite());
const boolean_value = v.boolean();

export function is_string<T>(value: T): value is T & string {
	return v.is(string_value, value);
}

export function is_number<T>(value: T): value is T & number {
	return v.is(number_value, value);
}

export function is_boolean<T>(value: T): value is T & boolean {
	return v.is(boolean_value, value);
}

export function text_of<T>(value: T): string | undefined {
	return is_string(value) && value !== '' ? value : undefined;
}

export function number_of<T>(value: T): number | undefined {
	return is_number(value) ? value : undefined;
}

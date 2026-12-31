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
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value)
	);
}

export function is_string<T>(value: T): value is T & string {
	return typeof value === 'string';
}

export function is_number<T>(value: T): value is T & number {
	return typeof value === 'number' && Number.isFinite(value);
}

export function is_boolean<T>(value: T): value is T & boolean {
	return typeof value === 'boolean';
}

export function text_of<T>(value: T): string | undefined {
	return is_string(value) && value !== '' ? value : undefined;
}

export function number_of<T>(value: T): number | undefined {
	return is_number(value) ? value : undefined;
}

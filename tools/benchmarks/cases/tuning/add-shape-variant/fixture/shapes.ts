export type Shape =
	| { kind: 'circle'; radius: number }
	| { kind: 'square'; side: number };

function assert_never(shape: never): never {
	throw new Error(`Unhandled shape: ${JSON.stringify(shape)}`);
}

export function area(shape: Shape): number {
	switch (shape.kind) {
		case 'circle':
			return Math.PI * shape.radius ** 2;
		case 'square':
			return shape.side ** 2;
		default:
			return assert_never(shape);
	}
}

export function label(shape: Shape): string {
	switch (shape.kind) {
		case 'circle':
			return `circle r=${shape.radius}`;
		case 'square':
			return `square s=${shape.side}`;
		default:
			return assert_never(shape);
	}
}

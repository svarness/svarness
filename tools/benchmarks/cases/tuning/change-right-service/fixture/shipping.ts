export function shipping_subject(order: {
	id: number;
	status: string;
}): string {
	return `Order ${order.status}`;
}

export function shipping_body(order: { id: number }): string {
	return `Order ${order.id} is on its way.`;
}

export function order_subject(order: {
	id: number;
	status: string;
}): string {
	return `Order ${order.status}`;
}

export function order_body(order: { id: number }): string {
	return `Thanks for order ${order.id}. We are getting it ready.`;
}

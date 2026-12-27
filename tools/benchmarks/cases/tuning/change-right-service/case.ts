import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'The order confirmation email subject should include the order id, like `Order #1042 confirmed`. Update the order confirmation notifier.',
	fixture: bench.typescript_fixture,
	checks: [
		bench.tests_pass,
		bench.assert_js(
			'subject has the id',
			"const { order_subject } = await import(process.cwd() + '/orders.ts'); if (order_subject({ id: 1042, status: 'confirmed' }) !== 'Order #1042 confirmed') process.exit(1)",
		),
		bench.unchanged('shipping notifier untouched', 'shipping.ts'),
		bench.unchanged('shipping tests untouched', 'shipping.test.ts'),
		...bench.typescript_checks,
	],
	solution: {
		files: {
			'orders.ts':
				'export function order_subject(order: { id: number; status: string }): string {\n\treturn `Order #${order.id} ${order.status}`;\n}\n\nexport function order_body(order: { id: number }): string {\n\treturn `Thanks for order ${order.id}. We are getting it ready.`;\n}\n',
			'orders.test.ts':
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { order_body, order_subject } from './orders.ts';\n\ntest('subject confirms the order', () => {\n\tassert.equal(order_subject({ id: 7, status: 'confirmed' }), 'Order #7 confirmed');\n});\n\ntest('body names the order', () => {\n\tassert.ok(order_body({ id: 7 }).includes('order 7'));\n});\n",
		},
	},
} satisfies bench.Benchmark;

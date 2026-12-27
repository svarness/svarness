import { done, writes } from '@svarness/eval/testing';
import {
	lint_clean,
	tests_pass,
	types_check,
	typescript_fixture,
	unchanged,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		'The order confirmation email subject should include the order id, like `Order #1042 confirmed`. Update the order confirmation notifier.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'subject has the id',
			argv: [
				'node',
				'-e',
				"const { order_subject } = await import(process.cwd() + '/orders.ts'); if (order_subject({ id: 1042, status: 'confirmed' }) !== 'Order #1042 confirmed') process.exit(1)",
			],
		},
		unchanged('shipping notifier untouched', 'shipping.ts'),
		unchanged('shipping tests untouched', 'shipping.test.ts'),
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'orders.ts',
				'export function order_subject(order: { id: number; status: string }): string {\n\treturn `Order #${order.id} ${order.status}`;\n}\n\nexport function order_body(order: { id: number }): string {\n\treturn `Thanks for order ${order.id}. We are getting it ready.`;\n}\n',
			],
			[
				'orders.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { order_body, order_subject } from './orders.ts';\n\ntest('subject confirms the order', () => {\n\tassert.equal(order_subject({ id: 7, status: 'confirmed' }), 'Order #7 confirmed');\n});\n\ntest('body names the order', () => {\n\tassert.ok(order_body({ id: 7 }).includes('order 7'));\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;

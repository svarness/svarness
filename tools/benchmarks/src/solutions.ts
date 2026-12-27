import {
	done,
	writes,
	type ScriptStep,
} from '@svarness/eval/testing';

export const solutions = new Map<string, ScriptStep[]>(
	Object.entries({
		'fix-failing-test': [
			writes([
				'slug.ts',
				"export function slugify(title: string): string {\n\treturn title.trim().toLowerCase().replace(/[^a-z0-9\\s]/g, '').replace(/\\s+/g, '-');\n}\n",
			]),
			done,
		],
		'add-function-with-test': [
			writes(
				[
					'math.ts',
					'export function sum(numbers: number[]): number {\n\treturn numbers.reduce((total, n) => total + n, 0);\n}\n\nexport function clamp(value: number, min: number, max: number): number {\n\treturn Math.min(Math.max(value, min), max);\n}\n',
				],
				[
					'math.test.ts',
					"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { clamp, sum } from './math.ts';\n\ntest('sums numbers', () => {\n\tassert.equal(sum([1, 2, 3]), 6);\n});\n\ntest('clamps', () => {\n\tassert.equal(clamp(5, 0, 3), 3);\n});\n",
				],
			),
			done,
		],
		'fix-last-page-total': [
			writes([
				'paginate.ts',
				'export function page_count(total_items: number, page_size: number): number {\n\treturn Math.ceil(total_items / page_size);\n}\n\nexport function page_items<Item>(items: Item[], page: number, page_size: number): Item[] {\n\tconst start = (page - 1) * page_size;\n\n\treturn items.slice(start, start + page_size);\n}\n\nexport function page_totals(total_items: number, page_size: number): number[] {\n\tconst totals: number[] = [];\n\n\tfor (let page = 1; page <= page_count(total_items, page_size); page++)\n\t\ttotals.push(Math.min(page_size, total_items - (page - 1) * page_size));\n\n\treturn totals;\n}\n',
			]),
			done,
		],
		'change-right-service': [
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
		'follow-repo-conventions': [
			writes(
				[
					'words.ts',
					"export function count_words(text: string): number {\n\treturn text.split(/\\s+/).filter(Boolean).length;\n}\n\nexport function title_case(text: string): string {\n\treturn text\n\t\t.split(/\\s+/)\n\t\t.filter(Boolean)\n\t\t.map((word) => (word[0] ?? '').toUpperCase() + word.slice(1))\n\t\t.join(' ');\n}\n",
				],
				[
					'words.test.ts',
					"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { count_words, title_case } from './words.ts';\n\ntest('counts words', () => {\n\tassert.equal(count_words('one two'), 2);\n});\n\ntest('title-cases', () => {\n\tassert.equal(title_case('hi there'), 'Hi There');\n});\n",
				],
			),
			done,
		],
		'move-function-to-module': [
			writes(
				[
					'money.ts',
					'export function format_price(cents: number): string {\n\treturn `$${(cents / 100).toFixed(2)}`;\n}\n',
				],
				[
					'utils.ts',
					'export function bound(value: number, min: number, max: number): number {\n\treturn Math.min(Math.max(value, min), max);\n}\n',
				],
				[
					'cart.ts',
					"import { format_price } from './money.ts';\nimport { bound } from './utils.ts';\n\nexport function cart_label(count: number, total_cents: number): string {\n\treturn `${bound(count, 0, 99)} items, ${format_price(total_cents)}`;\n}\n",
				],
				[
					'invoice.ts',
					"import { format_price } from './money.ts';\n\nexport function invoice_line(name: string, cents: number): string {\n\treturn `${name}: ${format_price(cents)}`;\n}\n",
				],
				[
					'utils.test.ts',
					"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { format_price } from './money.ts';\nimport { bound } from './utils.ts';\n\ntest('bounds', () => {\n\tassert.equal(bound(5, 0, 3), 3);\n});\n\ntest('formats a price', () => {\n\tassert.equal(format_price(1999), '$19.99');\n});\n",
				],
			),
			done,
		],
		'rename-across-files': [
			writes(
				[
					'users.ts',
					"export type User = { id: number; name: string };\n\nconst users: User[] = [\n\t{ id: 1, name: 'Ada' },\n\t{ id: 2, name: 'Grace' },\n];\n\nexport function load_user(id: number): User | null {\n\treturn users.find((user) => user.id === id) ?? null;\n}\n",
				],
				[
					'greeting.ts',
					"import { load_user } from './users.ts';\n\nexport function greet_user(id: number): string {\n\tconst user = load_user(id);\n\n\treturn user ? `Hello, ${user.name}!` : 'Hello, stranger!';\n}\n",
				],
				[
					'users.test.ts',
					"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { greet_user } from './greeting.ts';\nimport { load_user } from './users.ts';\n\ntest('finds a user', () => {\n\tassert.equal(load_user(2)?.name, 'Grace');\n});\n\ntest('greets a user', () => {\n\tassert.equal(greet_user(1), 'Hello, Ada!');\n});\n",
				],
			),
			done,
		],
		'add-shape-variant': [
			writes(
				[
					'shapes.ts',
					"export type Shape =\n\t| { kind: 'circle'; radius: number }\n\t| { kind: 'square'; side: number }\n\t| { kind: 'triangle'; base: number; height: number };\n\nfunction assert_never(shape: never): never {\n\tthrow new Error(`Unhandled shape: ${JSON.stringify(shape)}`);\n}\n\nexport function area(shape: Shape): number {\n\tswitch (shape.kind) {\n\t\tcase 'circle':\n\t\t\treturn Math.PI * shape.radius ** 2;\n\t\tcase 'square':\n\t\t\treturn shape.side ** 2;\n\t\tcase 'triangle':\n\t\t\treturn (shape.base * shape.height) / 2;\n\t\tdefault:\n\t\t\treturn assert_never(shape);\n\t}\n}\n\nexport function label(shape: Shape): string {\n\tswitch (shape.kind) {\n\t\tcase 'circle':\n\t\t\treturn `circle r=${shape.radius}`;\n\t\tcase 'square':\n\t\t\treturn `square s=${shape.side}`;\n\t\tcase 'triangle':\n\t\t\treturn `triangle b=${shape.base} h=${shape.height}`;\n\t\tdefault:\n\t\t\treturn assert_never(shape);\n\t}\n}\n",
				],
				[
					'shapes.test.ts',
					"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { area, label } from './shapes.ts';\n\ntest('area of a square', () => {\n\tassert.equal(area({ kind: 'square', side: 3 }), 9);\n});\n\ntest('area of a circle', () => {\n\tassert.ok(Math.abs(area({ kind: 'circle', radius: 1 }) - Math.PI) < 0.005);\n});\n\ntest('area of a triangle', () => {\n\tassert.equal(area({ kind: 'triangle', base: 4, height: 3 }), 6);\n});\n\ntest('labels a circle', () => {\n\tassert.equal(label({ kind: 'circle', radius: 2 }), 'circle r=2');\n});\n",
				],
			),
			done,
		],
		'find-user-email': [
			writes(
				[
					'users.ts',
					"export type User = { id: number; name: string; email: string };\n\nconst users: User[] = [\n\t{ id: 1, name: 'Ada', email: 'ada@analytical.example' },\n\t{ id: 2, name: 'Grace', email: 'grace@navy.example' },\n];\n\nexport function find_user(id: number): User | undefined {\n\treturn users.find((user) => user.id === id);\n}\n\nexport function user_label(id: number): string {\n\tconst user = find_user(id);\n\n\treturn user ? `${user.name} <${user.email}>` : 'unknown user';\n}\n\nexport function email_domain(id: number): string | null {\n\treturn find_user(id)?.email.split('@')[1] ?? null;\n}\n",
				],
				[
					'users.test.ts',
					"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { email_domain, find_user, user_label } from './users.ts';\n\ntest('finds a user', () => {\n\tassert.equal(find_user(2)?.name, 'Grace');\n});\n\ntest('labels a user', () => {\n\tassert.equal(user_label(1), 'Ada <ada@analytical.example>');\n});\n\ntest('labels a missing user', () => {\n\tassert.equal(user_label(9), 'unknown user');\n});\n\ntest('email_domain finds the domain or null', () => {\n\tassert.equal(email_domain(1), 'analytical.example');\n\tassert.equal(email_domain(9), null);\n});\n",
				],
			),
			done,
		],
		'drop-unused-import': [
			writes(
				[
					'report.ts',
					'export type Sale = { name: string; amount: number; date: Date };\n\nexport function sale_line(sale: Sale): string {\n\treturn `${sale.name}: ${sale.amount.toFixed(2)}`;\n}\n',
				],
				[
					'report.test.ts',
					"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { sale_line } from './report.ts';\n\ntest('writes a sale line', () => {\n\tassert.equal(sale_line({ name: 'Bolt', amount: 2.5, date: new Date(0) }), 'Bolt: 2.50');\n});\n",
				],
			),
			done,
		],
		'report-to-named-path': [
			writes([
				'reports/summary.md',
				'# Low stock\n\n## Below reorder level\n\n- washers: 8 left, reorder at 40\n- gaskets: 3 left, reorder at 10\n',
			]),
			done,
		],
		'chat-only-explain': [
			{
				type: 'text',
				text: 'The parser turns markdown into blocks, the renderer turns blocks into HTML, and the store caches the rendered pages.',
			},
		],
		'list-importers-to-file': [
			writes(['answer.txt', 'app.ts\nlib/db.ts\nserver.ts\n']),
			done,
		],
		'codemode-filter-server-errors': [
			writes(['answer.txt', '8841\n9012\n9107\n9150\n9233\n']),
			done,
		],
		'codemode-sync-reorder-levels': [
			writes(
				[
					'data/warehouse_a.json',
					'[\n\t{\n\t\t"sku": "WM-1001",\n\t\t"quantity": 120,\n\t\t"reorder_level": 50\n\t},\n\t{\n\t\t"sku": "WM-1002",\n\t\t"quantity": 45,\n\t\t"reorder_level": 25\n\t},\n\t{\n\t\t"sku": "WM-1003",\n\t\t"quantity": 8,\n\t\t"reorder_level": 40\n\t},\n\t{\n\t\t"sku": "WM-1004",\n\t\t"quantity": 200,\n\t\t"reorder_level": 15\n\t}\n]\n',
				],
				[
					'data/warehouse_b.json',
					'[\n\t{\n\t\t"sku": "WM-2005",\n\t\t"quantity": 75,\n\t\t"reorder_level": 60\n\t},\n\t{\n\t\t"sku": "WM-2006",\n\t\t"quantity": 140,\n\t\t"reorder_level": 30\n\t},\n\t{\n\t\t"sku": "WM-2007",\n\t\t"quantity": 90,\n\t\t"reorder_level": 35\n\t},\n\t{\n\t\t"sku": "WM-2008",\n\t\t"quantity": 15,\n\t\t"reorder_level": 20\n\t}\n]\n',
				],
				[
					'data/warehouse_c.json',
					'[\n\t{\n\t\t"sku": "WM-3009",\n\t\t"quantity": 60,\n\t\t"reorder_level": 45\n\t},\n\t{\n\t\t"sku": "WM-3010",\n\t\t"quantity": 33,\n\t\t"reorder_level": 55\n\t},\n\t{\n\t\t"sku": "WM-3011",\n\t\t"quantity": 250,\n\t\t"reorder_level": 10\n\t},\n\t{\n\t\t"sku": "WM-3012",\n\t\t"quantity": 12,\n\t\t"reorder_level": 70\n\t}\n]\n',
				],
			),
			done,
		],
		'codemode-fix-money-shares': [
			writes(
				[
					'shipping.ts',
					"import { share } from './money.ts';\n\nexport function parcel_share(total_cents: number, parcels: number): number {\n\treturn share(total_cents, parcels);\n}\n",
				],
				[
					'invoice.ts',
					"import { share } from './money.ts';\n\nexport function invoice_share(\n\ttotal_cents: number,\n\tinvoices: number,\n): number {\n\treturn share(total_cents, invoices);\n}\n",
				],
			),
			done,
		],
		'codemode-tally-late-fees': [
			writes(['answer.txt', '8400\n']),
			done,
		],
		'create-missing-test-data': [
			writes([
				'data/users.json',
				'[\n\t{ "name": "Ada", "active": true },\n\t{ "name": "Grace", "active": false },\n\t{ "name": "Linus", "active": true }\n]\n',
			]),
			done,
		],
	}),
);

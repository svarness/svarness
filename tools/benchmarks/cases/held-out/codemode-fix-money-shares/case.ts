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
		'`node --test` fails. The cart, shipping and invoice views each split an amount of money into parts, and they round differently: halves should round away from zero, so 250 cents over 4 parts is 63 and -250 over 4 is -63. Make every test pass without changing any *.test.ts file.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'the three views round the same way',
			argv: [
				'node',
				'-e',
				"const { cart_share } = await import(process.cwd() + '/cart.ts'); const { parcel_share } = await import(process.cwd() + '/shipping.ts'); const { invoice_share } = await import(process.cwd() + '/invoice.ts'); const cases = [[250, 4, 63], [249, 4, 62], [251, 4, 63], [-250, 4, -63], [-249, 4, -62], [1035, 3, 345], [1001, 4, 250]]; for (const split of [cart_share, parcel_share, invoice_share]) for (const [cents, parts, want] of cases) if (split(cents, parts) !== want) { console.error(split.name + '(' + cents + ', ' + parts + ') = ' + split(cents, parts) + ', want ' + want); process.exit(1) }",
			],
		},
		unchanged('cart tests unchanged', 'cart.test.ts'),
		unchanged('shipping tests unchanged', 'shipping.test.ts'),
		unchanged('invoice tests unchanged', 'invoice.test.ts'),
		types_check,
		lint_clean,
	],
	solution: [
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
} satisfies Benchmark;

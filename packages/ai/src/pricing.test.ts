import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtin_models } from './runtime.ts';
import { reply_for, set_usage } from './wire.ts';

void test('DeepSeek bills uncached input, cache hits and output at the request start rate', () => {
	const models = builtin_models();

	for (const [id, input, read, output] of [
		['deepseek-flash', 0.15, 0.003, 0.6],
		['deepseek-v4-pro', 0.66, 0.022, 1.98],
	] as const) {
		const model = models.get_model('deepseek', id);
		assert.ok(model);

		for (const [start, factor] of [
			['2026-12-28T00:59Z', 1],
			['2026-12-28T01:00Z', 2],
			['2026-12-28T04:00Z', 1],
			['2026-12-28T06:00Z', 2],
			['2026-12-28T10:00Z', 1],
			['2026-12-27T07:00Z', 1],
			['2026-10-01T07:00Z', 1],
			['2027-02-08T07:00Z', 1],
		] as const) {
			const reply = reply_for(model);
			reply.timestamp = Date.parse(start);
			set_usage(reply, model, {
				input: 1e6,
				cacheRead: 1e6,
				output: 1e6,
			});
			const { cost } = reply.usage;
			assert.equal(cost.input, input * factor, start);
			assert.equal(cost.cacheRead, read * factor, start);
			assert.equal(cost.output, output * factor, start);
			assert.equal(
				cost.total,
				(input + output + read) * factor,
				start,
			);
		}
	}
});

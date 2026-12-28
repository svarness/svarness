import { expect, test } from 'vite-plus/test';
import { plan_tools } from './plan/tools.ts';
import { shared_report_detail } from './report.ts';
import { room_fixture } from './room/fixture.ts';

const signal = new AbortController().signal;

test('report files and check names pass through the store’s text redaction, never metadata', async () => {
	const { host, room, store, posts } = room_fixture();
	const save = store.post;
	host.store.post = (id, sender, target, text, recipients, options) =>
		save(
			id,
			sender,
			target,
			text.replaceAll('synthetic-secret', '***'),
			recipients,
			options,
		);
	const [, assign] = plan_tools(host);

	const result = await assign.run(
		{ room: room.id, owner: 'lead', task: 'Check API' },
		signal,
	);

	const { task, version } = JSON.parse(result.text);
	const [, , report] = plan_tools(host);

	const input = {
		room: room.id,
		task,
		version,
		status: 'progress',
		summary: 'Checked synthetic-secret',
	};

	expect(posts).toHaveLength(1);

	const sent = await report.run(
		{
			...input,
			files: ['src/api.ts', 'synthetic-secret'],
			checks: [
				{ name: 'Sample synthetic-secret', result: 'failed' },
				{ name: 'Browser', result: 'not_run' },
			],
		},
		signal,
	);

	expect(sent.is_error).toBeFalsy();
	const saved = posts.at(-1)!;
	expect(JSON.stringify(saved)).not.toContain('synthetic-secret');
	expect(JSON.stringify(saved.metadata)).not.toContain('src/api.ts');
	expect(saved.text).toContain('src/api.ts');
	expect(saved.text).toContain('failed: Sample ***');
	expect(saved.text).toContain('not run: Browser');
	expect(host.deliver).not.toHaveBeenCalled();
});

test('old reports keep their evidence without inventing a list of files or checks', () => {
	const { store, room } = room_fixture();

	const old = store.post(
		room.id,
		'lead',
		'task',
		'Ready\nEvidence: manual review',
		[],
		{
			update: {
				change: { kind: 'task', report: 'verified', depends: [] },
			},
		},
	);

	const detail = shared_report_detail(old);
	expect(detail).toContain('Evidence: manual review');
	expect(detail).toContain('File list unavailable');
	expect(detail).toContain('Check results unavailable');
});

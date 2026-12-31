import { run_command } from '@svarness/app/commands/run';
import { bind_dashboard } from '@svarness/app/dashboard';
import { Settings } from '@svarness/app/settings/settings.svelte';
import { open_test_session } from '@svarness/app/test/session';
import { start_dashboard } from '@svarness/web/dashboard';
import assert from 'node:assert/strict';
import {
	mkdirSync,
	mkdtempDisposableSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { eval_reports } from '../eval.ts';

using project = mkdtempDisposableSync(join(tmpdir(), 'dashboard-'));

const finish = Promise.withResolvers<void>();

const { chat, stores, session, close } = open_test_session(
	{
		async reply() {
			await finish.promise;
		},
	},
	() => false,
);

const { services } = session;
const settings = new Settings();
const opened: string[] = [];

services.open_url = async (url) => {
	opened.push(url);

	return true;
};

const stop = bind_dashboard(chat, services, stores, (readers) =>
	start_dashboard(
		{
			...readers,
			observability: {
				...readers.observability,
				evals: (range) =>
					eval_reports(project.path, range, stores.observability),
			},
		},
		settings,
	),
);

const command = () =>
	run_command('/observability', chat, settings, services);

const where = {
	session_id: services.current_session(),
	workspace: services.workspace,
};

async function verify_read_only(page: Page) {
	await command();
	const base = opened[0];
	assert.match(base, /\/#token=[a-f0-9]{64}$/);
	const api = new URL('/api/trace', base);
	assert.equal((await fetch(api)).status, 401);
	await page.goto(base);
	await page
		.getByRole('heading', { name: 'Observability' })
		.waitFor();
	assert.ok(!page.url().includes('token'));
	assert.equal((await page.request.get(api.href)).status(), 200);

	for (const path of [
		'/action',
		'/api/history',
		'/api/files',
		'/api/usage',
		'/ext/unknown',
	]) {
		const url = new URL(path, base).href;
		assert.equal((await page.request.get(url)).status(), 404);
	}

	assert.equal(
		(await page.request.post(new URL('/action', base).href)).status(),
		405,
	);

	return base;
}

async function verify_palette(page: Page) {
	const palette = page.getByRole('dialog', {
		name: 'Command palette',
	});

	const search = palette.getByRole('combobox');
	await page.keyboard.press('Control+k');
	await search.fill('Last 30 days');
	await search.press('Enter');
	await page
		.locator('a[aria-current="true"]')
		.filter({ hasText: '30d' })
		.waitFor();

	await page
		.getByRole('button', { name: 'Open command palette' })
		.click();
	await search.fill('Sessions report');
	await search.press('Enter');
	await page.waitForURL(/observability\/sessions\?range=30d$/);
	await page
		.getByRole('searchbox', { name: 'Search sessions' })
		.waitFor();
	await page.keyboard.press('Meta+k');
	await search.fill('no such command');
	await palette.getByText('No matching views or commands.').waitFor();
	await search.press('Escape');
	await palette.waitFor({ state: 'hidden' });
}

async function verify_evals(page: Page) {
	await page
		.getByRole('link', { name: 'Evals', exact: true })
		.click();
	await page.getByText(/No saved evals/).waitFor();
	const dir = join(project.path, '.svarness', 'eval-results');
	mkdirSync(dir, { recursive: true });

	const saved = (
		name: string,
		age: number,
		passed: boolean,
		check: string,
	) => {
		const row = {
			case: 'write-report',
			model: 'test/model',
			rounds: 1,
			input_tokens: 10,
			output_tokens: 5,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
			cost_usd: 0.01,
			duration_ms: 1500,
		};

		writeFileSync(
			join(dir, name + '.json'),
			JSON.stringify({
				version: 1,
				started_at: new Date(Date.now() - age).toISOString(),
				attempts: 2,
				models: [row.model],
				suite_hash: check,
				runs: [
					{
						...row,
						attempt: 1,
						passed: true,
						checks: [{ name: check, passed: true, exit_code: 0 }],
					},
					{
						...row,
						attempt: 2,
						session_id: where.session_id,
						passed,
						checks: [
							{ name: check, passed, exit_code: passed ? 0 : 1 },
						],
					},
				],
			}),
		);
	};

	saved('current', 1000, false, 'report exists');
	saved('baseline', 2000, true, 'report exists');
	saved('other', 3000, true, 'different check');
	stores.observability.label_eval_run({
		session_id: where.session_id,
		eval_run_id: 'trial',
		suite: 'sample',
		case_name: 'write-report',
		attempt: 2,
		model: 'test/model',
	});
	await page.getByRole('button', { name: 'Refresh evals' }).click();
	const models = page.getByRole('table', { name: 'Eval models' });
	await models.getByText('1 / 2').waitFor();
	// Both one-cent attempts count towards the one successful result.
	assert.equal(
		await models
			.getByRole('cell', { name: '$0.0200', exact: true })
			.count(),
		2,
	);
	await page
		.getByText('✗ report exists · exit 1', { exact: true })
		.waitFor();

	const compare = page.getByRole('combobox', {
		name: 'Compare with',
	});

	await compare.selectOption('.svarness/eval-results/baseline.json');
	await page.getByText('Regression').waitFor();
	await compare.selectOption('.svarness/eval-results/other.json');
	await page.getByText(/No like-for-like comparison/).waitFor();
	assert.equal(await page.getByText('Regression').count(), 0);
	await page
		.getByRole('button', { name: 'Failures only' })
		.press('Enter');
	await page.getByText('Trace unavailable').waitFor();
	await page.setViewportSize({ width: 390, height: 844 });
	assert.ok(
		await page
			.locator('main')
			.evaluate((el) => el.scrollWidth <= el.clientWidth),
	);
	await page.getByRole('link', { name: 'View trace' }).click();
	await page.waitForURL('**/#/session/' + where.session_id);
	await page.setViewportSize({ width: 1440, height: 900 });
}

async function verify_live_trace(page: Page) {
	const timeline = page.locator('.trace-prompt');
	await timeline.getByText('read', { exact: true }).waitFor();
	await timeline.locator('.trace-span .trace-bar.open').waitFor();
	const elapsed = timeline.locator('.trace-elapsed');
	const initial = await elapsed.innerText();
	await elapsed.filter({ hasNotText: initial }).waitFor();
	await page.locator('.turn-plot').hover();
	await page
		.locator('.lc-tooltip-container')
		.filter({ hasText: 'Turn 1: Running' })
		.waitFor();
	await timeline.locator('.trace-span').hover();
	await page
		.getByRole('tooltip')
		.filter({ hasText: /read/ })
		.waitFor();
	await page.keyboard.press('p');
	await page.getByText(/Paused:/).waitFor();
	const paused = await elapsed.innerText();
	await page.waitForTimeout(1100);
	assert.equal(await elapsed.innerText(), paused);

	return timeline;
}

async function verify_trace_controls(page: Page) {
	const trace = page.locator('.trace-page');
	const read = trace.getByRole('link', { name: /read/ });
	await page.keyboard.press('Control+k');

	const palette = page.getByRole('dialog', {
		name: 'Command palette',
	});

	await palette.getByRole('combobox').fill('Failures only');
	await palette
		.getByRole('option', { name: /Failures only/ })
		.click();
	assert.ok(await trace.getByRole('checkbox').isChecked());
	await page.keyboard.press('f');
	await trace.getByRole('button', { name: /Run 1/ }).click();
	await read.waitFor({ state: 'hidden' });
	await trace.getByRole('button', { name: /Expand all/ }).click();
	await read.waitFor();
	const search = trace.getByRole('searchbox');
	await search.fill('pf');
	await trace.getByText('No matching spans.').waitFor();
	await search.fill('READ');
	await read.waitFor();
	const type = trace.getByRole('combobox', { name: 'Type' });
	await type.selectOption('request');
	await read.waitFor({ state: 'hidden' });
	await type.selectOption('tool');
	await read.waitFor();
	await trace
		.getByRole('combobox', { name: 'Sort' })
		.selectOption('duration');
	await read.click();
	const sheet = page.getByRole('dialog');
	await sheet.getByText('tool call').waitFor();
	assert.equal(
		await sheet.locator('pre.danger').innerText(),
		'missing file',
	);
	await page.keyboard.press('Escape');
	await sheet.waitFor({ state: 'hidden' });
	await trace.getByRole('tab', { name: /Turns/ }).click();
	await trace.getByRole('table', { name: 'turns' }).waitFor();
	await page.keyboard.press('ArrowRight');
	const tools = trace.getByRole('table', { name: 'tool calls' });
	await tools.getByText('missing file', { exact: true }).waitFor();
	await tools.getByRole('link', { name: 'read' }).click();
	await sheet.getByText('tool call').waitFor();
	assert.match(page.url(), /tab=tools&span=/);
	await sheet.getByRole('button', { name: /Close/ }).click();
}

async function verify_context(page: Page) {
	const trace = page.locator('.trace-page');
	stores.observability.record(where, 0, {
		type: 'request',
		provider: 'local',
		model: 'test-model',
		stop_reason: 'stop',
		started_at: Date.now() - 100,
		ended_at: Date.now(),
		input_tokens: 100,
		output_tokens: 20,
		cache_read_tokens: 30,
		cache_write_tokens: 20,
		cost_usd: 0.05,
	});
	const totals = trace.getByLabel('Session totals');
	await totals.getByText('$0.05').waitFor();
	await totals
		.getByRole('img', { name: '100 input tokens, 20 output tokens' })
		.waitFor();
	await trace.getByRole('tab', { name: /Context/ }).click();
	await trace.getByRole('link', { name: 'test-model' }).waitFor();
	await page.setViewportSize({ width: 1024, height: 768 });
	await page.reload();
	await trace
		.getByRole('table')
		.getByText('30', { exact: true })
		.waitFor();
	assert.ok(
		await trace.evaluate((el) => el.scrollWidth === el.clientWidth),
	);
	await page.getByText(/First user prompt/).click();
	await page
		.locator('pre')
		.getByText(/Inspect this session/)
		.waitFor();
}

async function verify_tool_report(page: Page) {
	const log = stores.observability;
	const now = Date.now();

	const script = {
		type: 'tool_end' as const,
		name: 'codemode',
		started_at: now - 60,
		ended_at: now,
		result_bytes: 5,
		is_error: false,
	};

	log.record(where, 1, { ...script, call_id: 'historical' });
	log.record(where, 1, {
		type: 'tool_start',
		name: 'codemode',
		call_id: 'measured',
	});
	log.record(where, 1, {
		type: 'tool_start',
		name: 'list',
		call_id: 'nested',
		parent_call_id: 'measured',
	});
	log.record(where, 1, {
		...script,
		name: 'list',
		call_id: 'nested',
		is_error: true,
	});
	log.record(where, 1, {
		...script,
		call_id: 'measured',
		metrics: {
			calls: 1,
			failures: 1,
			queueMs: 0,
			startupMs: 35,
			elapsedMs: 60,
			toolMs: 10,
			inputBytes: 900,
			outputBytes: 5,
			reused: false,
		},
	});
	log.end_turn(where);
	await page
		.getByRole('link', { name: 'Observability', exact: true })
		.first()
		.click();
	await page.getByText('20% of input', { exact: true }).waitFor();
	await page
		.getByRole('link', { name: 'Tools', exact: true })
		.first()
		.click();
	const panel = page.getByRole('region', { name: 'Code Mode' });
	await panel
		.getByText('Metrics available for 1 of 2 completed scripts.')
		.waitFor();
	await panel.getByText('Nested calls: 1 (1 failed)').waitFor();
	assert.match(
		await panel.innerText(),
		/Succeeded with failed calls\s+1/,
	);
	await panel.getByText('35ms').waitFor();
	await page.setViewportSize({ width: 390, height: 844 });
	assert.ok(
		await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
	);
	await page.setViewportSize({ width: 1440, height: 900 });
	const tools = page.getByRole('table', { name: 'tools' });
	await tools.getByText('Inspect file').waitFor();
	await page
		.getByRole('searchbox', { name: 'Search tools' })
		.fill('read');
	assert.equal(
		await tools.getByTitle('read').innerText(),
		'Inspect file',
	);
	await page.locator('.failures').getByText('Inspect file').waitFor();
}

try {
	await using browser = await chromium.launch();

	const page = await browser.newPage({
		viewport: { width: 1440, height: 900 },
	});

	page.setDefaultTimeout(8000);
	page.setDefaultNavigationTimeout(30000);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	const base = await verify_read_only(page);
	await verify_palette(page);
	const reply = chat.send('Inspect this session');
	await command();
	assert.equal(opened[1], base + '#/session');
	await page.goto('about:blank');
	await page.goto(opened[1]);
	await page
		.getByText(/Nothing is recorded for this session/)
		.waitFor();
	const call = { name: 'read', call_id: 'a' };
	const started_at = Date.now();
	stores.observability.record(where, 0, {
		type: 'tool_start',
		...call,
	});
	const timeline = await verify_live_trace(page);
	stores.observability.record(where, 0, {
		type: 'tool_end',
		...call,
		started_at,
		ended_at: Date.now(),
		result_bytes: 5,
		is_error: true,
		detail: {
			label: 'Inspect file',
			arguments: '{"path":"report.txt"}',
			output: 'missing \x1b[33mfile\x1b[0m',
		},
	});
	await page.keyboard.press('p');
	await timeline.locator('.failed').first().waitFor();
	await timeline
		.locator('.trace-span .trace-bar.open')
		.waitFor({ state: 'hidden' });
	await verify_trace_controls(page);
	await page.getByRole('tab', { name: /Events/ }).click();
	const table = page.getByRole('table');
	await table.getByText('tool_end').waitFor();
	const types = page.getByRole('combobox', { name: 'event types' });
	await types.selectOption('tool_start');
	assert.equal(await table.getByText('tool_end').count(), 0);
	await table.getByText('tool_start').waitFor();
	await types.selectOption({ index: 0 });

	const failures = page.getByRole('checkbox', {
		name: 'Failures only',
	});

	await failures.check();
	await table.getByText('tool_start').waitFor({ state: 'hidden' });
	await table.getByText('tool_end').waitFor();
	await failures.press('Space');
	await table.getByText('tool_start').waitFor();
	await page
		.getByRole('searchbox')
		.fill('json:arguments.path=report.txt');
	await table.getByText('tool_end').waitFor();
	await table.getByText('tool_start').waitFor({ state: 'hidden' });
	await table.getByText(/JSON #/).click();
	await page
		.getByRole('dialog')
		.getByText(/report.txt/)
		.first()
		.waitFor();
	await page.keyboard.press('Escape');
	await verify_context(page);
	await page.setViewportSize({ width: 1440, height: 900 });
	assert.equal(chat.phase, 'replying');
	finish.resolve();
	await reply;
	stores.observability.end_turn(where);
	await page.getByRole('tab', { name: 'Trace', exact: true }).click();
	await timeline.getByText('Running').waitFor({ state: 'hidden' });
	await timeline
		.getByRole('img', { name: '100 input tokens, 20 output tokens' })
		.waitFor();
	await verify_tool_report(page);
	await page
		.getByRole('link', { name: 'Sessions', exact: true })
		.first()
		.click();
	await page
		.getByText(where.session_id.slice(0, 8), { exact: true })
		.first()
		.waitFor();
	services.rename_session('Sample run');
	await page.getByRole('link', { name: 'Sample run' }).waitFor();
	const search = page.getByRole('searchbox');
	await search.fill('sample');
	await search.press('Enter');
	await page.waitForURL(/q=sample/);
	await page.getByRole('link', { name: 'Sample run' }).click();
	await page.getByRole('heading', { name: /Sample run/ }).waitFor();
	await page
		.getByRole('link', { name: 'Observability', exact: true })
		.first()
		.click();
	await verify_evals(page);
	assert.deepEqual(errors, []);
} finally {
	finish.resolve();
	stop();
	close();
}

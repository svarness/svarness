import { Conversation } from '@svarness/core';
import type { AgentInfo } from '@svarness/domain';
import { notice_text, plain_notice } from '@svarness/presentation';
import { expect, test } from 'vite-plus/test';
import { command_of } from '../commands/commands.ts';
import { run_command } from '../commands/run.ts';
import { Settings } from '../settings/settings.svelte.ts';
import { test_services } from '../test/services.ts';
import { context_report, skills_report } from './commands.ts';

const context_text = (...args: Parameters<typeof context_report>) =>
	notice_text(context_report(...args));

const info: AgentInfo = {
	files: [{ path: '/work/AGENTS.md', bytes: 120 }],
	skills: [
		{
			name: 'release',
			description: 'Cut a release.',
			path: '/work/.agents/skills/release/SKILL.md',
			scope: 'project',
			hidden: false,
		},
		{
			name: 'review',
			description: 'Check the diff.',
			path: '/home/u/.config/svarness/skills/review/SKILL.md',
			scope: 'svarness',
			hidden: false,
		},
		{
			name: 'deploy',
			description: 'Ship it.',
			path: '/home/u/.agents/skills/deploy/SKILL.md',
			scope: 'user',
			hidden: true,
		},
	],
	warnings: ['bad.md: description is required'],
};

const agent_only = { agent_info: () => info };
const services = test_services(agent_only);

async function ask(text: string, chat: Conversation) {
	const result = await run_command(
		text,
		chat,
		new Settings(),
		services,
	);

	return result.kind === 'message' ? notice_text(result.text) : '';
}

test('/skills lists skills, their source and which were loaded this session', async () => {
	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({ type: 'skill', name: 'release' });
			},
		},
	});

	expect(await ask('/skills', chat)).toContain('0 loaded');
	await chat.send('go');
	const text = await ask('/skills', chat);
	expect(text).toContain('3 found, 1 loaded this session');
	expect(text).toContain('simplify the skill release');
	expect(text).toContain('project\nrelease: loaded\nCut a release.');
	expect(text).toContain('svarness\nreview\nCheck the diff.');
	expect(text).toContain('shared\ndeploy: not offered to the model');
	expect(text).toContain('Warnings\nbad.md');
	chat.dispose();
});

test('/context lists the files in the prompt and says when project context is off', () => {
	expect(context_text(agent_only, true)).toBe(
		'Context: No request yet, so no sizes to show.\nContext files in the prompt: 1\n/work/AGENTS.md: 120 bytes',
	);
	expect(context_text(agent_only, false)).toContain(
		'Project context is off',
	);

	expect(
		context_text(
			{ agent_info: () => ({ ...info, files: [] }) },
			true,
		),
	).toContain('No context files');
	expect(notice_text(skills_report(undefined, []))).toContain(
		'unavailable',
	);
	expect(context_text(undefined, true)).toContain('unavailable');
});

test('/context shows what fills the context, largest first, above the file list', () => {
	const text = context_text(
		{
			...agent_only,
			context_breakdown: () => ({
				used: 42_300,
				window: 200_000,
				estimated: 38_000,
				parts: [
					{ label: 'Your messages', tokens: 22_300 },
					{ label: 'Tool result: read', tokens: 20_000 },
				],
			}),
		},
		true,
	);

	expect(text).to_start_with(
		'Context: 42k of 200k tokens\nWindow: 42300/200000',
	);
	expect(text).toContain('scaled to the 42k input tokens');
	expect(text).toContain('(38k)');
	expect(text).toContain('Tool result: read: 20k');
	expect(text.indexOf('Your messages')).toBeLessThan(
		text.indexOf('Tool result'),
	);

	expect(text.indexOf('Tool result')).toBeLessThan(
		text.indexOf('Context files in the prompt'),
	);
});

test('/context bars compare each part with the request, not its largest part or the window', () => {
	const request = {
		used: 400,
		window: 4000,
		estimated: 800,
		parts: [
			{ label: 'Your messages', tokens: 300 },
			{ label: 'Replies', tokens: 100 },
		],
	};

	function shares(used: number) {
		const report = context_report(
			{
				...agent_only,
				context_breakdown: () => ({ ...request, used }),
			},
			true,
		);

		if (plain_notice(report)) throw new Error(report);

		return report.sections[0].rows?.map((row) => row.share);
	}

	expect(shares(request.used)).toEqual([0.75, 0.25]);
	expect(shares(0)).toEqual([undefined, undefined]);
});

test('both commands read state only, so they run during a reply', () => {
	expect(command_of('/skills')?.changes).toBeFalsy();
	expect(command_of('/context')?.changes).toBeFalsy();
});

test('project context is on by default', () => {
	expect(new Settings().project_context).toBe('on');
});

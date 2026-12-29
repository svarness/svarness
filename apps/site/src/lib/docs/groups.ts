import { doc_path } from './links.ts';
import type { DocGroup } from './types.ts';

export const doc_groups: readonly DocGroup<string>[] = [
	{
		id: 'core',
		title: 'Core harness',
		description:
			'Edit files, run tests and inspect replies. No extensions needed.',
		action: {
			label: 'Get started',
			href: doc_path('getting-started'),
		},
		topics: [
			{
				title: 'Start here',
				docs: ['getting-started', 'examples', 'providers'],
			},
			{
				title: 'Set up your workspace',
				docs: ['settings', 'trust', 'keys', 'skills'],
			},
			{
				title: 'Send a request',
				docs: ['commands', 'mentions', 'images', 'queue'],
			},
			{
				title: 'Manage a session',
				docs: ['sessions', 'compaction', 'context-sidecar', 'usage'],
			},
			{
				title: 'Review changes',
				docs: [
					'file-edits',
					'diff-review',
					'shell',
					'undo-rewind-branch',
					'evals',
				],
			},
			{
				title: 'Inspect replies',
				docs: [
					'thinking',
					'components',
					'widgets',
					'views',
					'observability',
				],
			},
		],
	},
	{
		id: 'official-extensions',
		title: 'Official extensions',
		description:
			'Add voice input, agents or language tools. Install only the packages you want.',
		action: { label: 'Browse and install', href: '/extensions' },
		topics: [
			{
				title: 'Choose and install',
				docs: ['official-extensions', 'installing-extensions'],
			},
			{
				title: 'Talk to the model',
				docs: ['talk', 'live', 'ask-user'],
			},
			{
				title: 'Inspect code and data',
				docs: ['git', 'sqlite-explorer'],
			},
			{
				title: 'Connect tools',
				docs: ['desktop', 'rex', 'mcp', 'lsp'],
			},
			{
				title: 'Coordinate work',
				docs: [
					'agents',
					'sandboxes',
					'workflows',
					'software-factories',
				],
			},
		],
	},
	{
		id: 'build-your-own',
		title: 'Build your own',
		description:
			'Ask svarness to make a command or write an extension in JavaScript or TypeScript.',
		action: {
			label: 'Create an extension',
			href:
				doc_path('custom-extensions') +
				'#ask-svarness-to-build-an-extension',
		},
		topics: [
			{
				title: 'Custom extensions',
				docs: ['custom-extensions', 'extension-examples'],
			},
			{
				title: 'API reference',
				docs: [
					'extension-api',
					'extension-ui',
					'extension-sessions',
					'style-guide',
				],
			},
		],
	},
];

export function group_docs<T>(group: DocGroup<T>) {
	return group.topics.flatMap((topic) => topic.docs);
}

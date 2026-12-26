export const docs_copy = {
	title: 'Docs',
	description:
		'Start with the core harness, install official extensions or build your own.',
	nav_label: 'Docs',
	index: 'All docs',
	open_menu: 'Browse docs',
	on_this_page: 'On this page',
	adjacent: 'Reading order',
	previous: 'Previous',
	next: 'Next',
	source: 'Edit on GitHub',
	markdown: 'Markdown',
	new_tab: ' (opens in a new tab)',
	questions: [
		[
			'What does it cost?',
			'svarness is open source under the MIT licence. The offline tour uses a scripted model. Your provider and any remote sandbox you choose may charge for live work.',
			'Usage and costs',
			'usage',
		],
		[
			'Which models can I use?',
			'Choose a model from the Svarness catalogue with /model. Connect your provider with an API key, or sign in where that option is available.',
			'Providers and login',
			'providers',
		],
		[
			'What stays on my machine?',
			'The terminal stores session history locally. Live requests send conversation context, including relevant file contents and tool results, to your chosen model provider.',
			'Session storage',
			'sessions',
		],
		[
			'Will it ask before changing files?',
			'File edits apply immediately and shell commands can run without a prompt. Open a changed file to inspect its diff. An extension can intercept a tool call before it runs.',
			'Ask before a shell command',
			'custom-extensions#ask-before-a-shell-command',
		],
		[
			'Can I add a command without changing my project?',
			'Yes. Ask the agent to build a personal extension and save it in your svarness config. Review the code, run /reload, then check /extensions to see whether it loaded.',
			'Add a command',
			'custom-extensions#add-a-command',
		],
		[
			'How can I investigate a failed tool call?',
			'Type /observability in the terminal to open the local dashboard in your browser. Find the tool call to see its arguments and result.',
			'Observability log',
			'observability',
		],
	],
	search: {
		title: 'Search docs',
		submit: 'Search',
		description: 'Search the svarness docs and jump to the section.',
		placeholder: 'Search docs…',
		loading: 'Searching…',
		failed: 'Search unavailable. Reload the page to try again.',
		type: 'Search for a command, setting or phrase. Try:',
		suggestions: [
			'install',
			'--demo',
			'trust and permissions',
			'keyboard shortcuts',
		],
		found: (count: number, more: boolean) => {
			if (count === 0)
				return 'No matches. Try fewer words or a different spelling.';

			if (more) return `Showing the best ${count} matches`;

			return count === 1
				? '1 matching doc'
				: `${count} matching docs`;
		},
	},
} as const;

import { expect, test } from 'vite-plus/test';
import { cases_trust_problem } from './trust.ts';

const store = (saved: Record<string, boolean> = {}) => ({
	saved(cwd: string) {
		const path = Object.keys(saved)
			.filter((key) => cwd === key || cwd.startsWith(`${key}/`))
			.sort()
			.at(-1);

		return path === undefined
			? undefined
			: { path, trusted: saved[path] };
	},
	save: () => {},
});

const input = {
	workspace: '/work/app',
	cases: '/work/app/.svarness/evals',
	setting: 'ask',
};

test('an undecided folder is refused, and the message says how to decide', () => {
	expect(cases_trust_problem({ ...input, store: store() })).toContain(
		'--approve',
	);
});

test('a saved decision for the folder decides', () => {
	expect(
		cases_trust_problem({
			...input,
			store: store({ '/work/app': true }),
		}),
	).toBeUndefined();

	expect(
		cases_trust_problem({
			...input,
			store: store({ '/work/app': false }),
		}),
	).toContain('not trusted');
});

test('a trusted parent folder trusts the project, and a saved no below it wins', () => {
	expect(
		cases_trust_problem({
			...input,
			store: store({ '/work': true }),
		}),
	).toBeUndefined();

	expect(
		cases_trust_problem({
			...input,
			store: store({ '/work': true, '/work/app': false }),
		}),
	).toContain('saved for /work/app');
});

test('the Project trust setting decides when nothing is saved: always runs, never refuses', () => {
	expect(
		cases_trust_problem({
			...input,
			setting: 'always',
			store: store(),
		}),
	).toBeUndefined();

	expect(
		cases_trust_problem({
			...input,
			setting: 'never',
			store: store(),
		}),
	).toContain('Project trust: Never');
});

test('a saved decision beats the setting, and the command line beats both', () => {
	expect(
		cases_trust_problem({
			...input,
			setting: 'always',
			store: store({ '/work/app': false }),
		}),
	).toContain('not trusted');

	expect(
		cases_trust_problem({
			...input,
			setting: 'never',
			store: store({ '/work/app': false }),
			override: true,
		}),
	).toBeUndefined();

	expect(
		cases_trust_problem({
			...input,
			setting: 'always',
			store: store({ '/work/app': true }),
			override: false,
		}),
	).toContain('--no-approve');
});

test.each([
	input.workspace,
	'/work/app/..notes',
	'/work/other',
	'/work',
	'/elsewhere/evals',
])('cases in %s need no project trust decision', (cases) => {
	expect(
		cases_trust_problem({
			...input,
			cases,
			setting: 'never',
			store: store(),
		}),
	).toBeUndefined();
});

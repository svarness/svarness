import type { ExtensionCheckedTool, HarnessApi } from 'svarness';
import { create_sqlite_view } from './view.ts';

function path_argument(args: string): string | undefined {
	const value = args.trim();

	if (!value) return;

	if (
		(value.startsWith('"') && value.endsWith('"')) ||
		(value.startsWith("'") && value.endsWith("'"))
	)
		return value.slice(1, -1);

	return value;
}

export default function register_sqlite_explorer(api: HarnessApi) {
	api.register_command({
		name: 'sqlite',
		description: 'Open a local SQLite database explorer',
		takes_args: true,
		async run(args, ctx) {
			if (!ctx.ui.view)
				return 'SQLite Explorer needs an interactive terminal view.';
			await ctx.ui.view(
				create_sqlite_view(ctx.cwd, path_argument(args), ctx),
				ctx.signal,
			);
		},
	});

	if (!api.interactive) return;

	const parameters = {
		type: 'object',
		properties: {
			path: {
				type: 'string',
				description:
					'Local database file or directory. Defaults to the workspace.',
			},
		},
		additionalProperties: false,
	} as const;

	api.register_tool({
		name: 'open_sqlite',
		description:
			'Open SQLite Explorer for the user to browse tables and fields, edit SQL and run queries themselves. Does not run a query or return database contents. Waits until the user closes the view.',
		checked: true,
		parameters,
		async run({ path }, signal) {
			const ui = api.ui(signal);

			if (!ui.view)
				return {
					is_error: true,
					text: 'SQLite Explorer needs an interactive terminal.',
				};
			await ui.view(create_sqlite_view(api.cwd, path, { ui }));

			return { text: 'SQLite Explorer closed.' };
		},
	} satisfies ExtensionCheckedTool<typeof parameters>);
}

export { create_sqlite_view } from './view.ts';

export {
	database_candidates,
	database_paths,
	display_value,
	table_query,
} from './sqlite.ts';

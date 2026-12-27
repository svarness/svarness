export type PackagePolicy = {
	readonly packages: readonly string[];
	readonly runtime_agnostic?: boolean;
	readonly no_external_dependencies?: boolean;
	readonly apps?: readonly string[];
};

export const package_policy = {
	'svarness-monorepo': {
		packages: [
			'@svarness/core',
			'@svarness/eval',
			'@svarness/eval-case',
			'@svarness/local',
			'@svarness/observability',
			'@svarness/sqlite',
		],
	},

	'@svarness/domain': {
		packages: [],
		runtime_agnostic: true,
		no_external_dependencies: true,
	},
	'@svarness/rules': {
		packages: ['@svarness/domain'],
		runtime_agnostic: true,
		no_external_dependencies: true,
	},
	'@svarness/core': {
		packages: [
			'@svarness/domain',
			'@svarness/rules',
			'@svarness/test-support',
			'@svarness/views',
		],
		runtime_agnostic: true,
	},
	'@svarness/directives': { packages: [], runtime_agnostic: true },
	'@svarness/markdown': { packages: [], runtime_agnostic: true },
	'@svarness/sqlite': { packages: ['@svarness/rules'] },
	'@svarness/http': { packages: [] },
	'@svarness/test-support': { packages: [] },
	'@svarness/views': { packages: ['@svarness/domain'] },
	'@svarness/presentation': {
		packages: [
			'@svarness/core',
			'@svarness/directives',
			'@svarness/domain',
			'@svarness/markdown',
			'@svarness/rules',
		],
		runtime_agnostic: true,
	},
	'@svarness/ui': {
		packages: [
			'@svarness/core',
			'@svarness/directives',
			'@svarness/domain',
			'@svarness/markdown',
			'@svarness/presentation',
			'@svarness/views',
		],
		runtime_agnostic: true,
	},
	'@svarness/history': {
		packages: [
			'@svarness/domain',
			'@svarness/rules',
			'@svarness/sqlite',
		],
	},
	'@svarness/settings': { packages: ['@svarness/sqlite'] },
	'@svarness/telemetry': {
		packages: ['@svarness/domain', '@svarness/sqlite'],
	},
	'@svarness/observability': {
		packages: [
			'@svarness/core',
			'@svarness/domain',
			'@svarness/sqlite',
		],
	},
	'@svarness/context': {
		packages: ['@svarness/domain', '@svarness/sqlite'],
	},
	'@svarness/ai': { packages: [] },
	'@svarness/codemode': { packages: [] },
	'@svarness/local': {
		packages: [
			'@svarness/codemode',
			'@svarness/core',
			'@svarness/domain',
			'@svarness/http',
			'@svarness/rules',
			'@svarness/test-support',
		],
	},
	'@svarness/model': {
		packages: [
			'@svarness/ai',
			'@svarness/core',
			'@svarness/directives',
			'@svarness/domain',
			'@svarness/http',
			'@svarness/markdown',
			'@svarness/rules',
			'@svarness/views',
		],
	},

	'@svarness/eval-case': { packages: ['@svarness/rules'] },

	'@svarness/eval': {
		packages: [
			'@svarness/context',
			'@svarness/core',
			'@svarness/domain',
			'@svarness/eval-case',
			'@svarness/local',
			'@svarness/model',
			'@svarness/observability',
			'@svarness/sqlite',
		],
	},

	'@svarness/app': {
		packages: [
			'@svarness/context',
			'@svarness/core',
			'@svarness/domain',
			'@svarness/eval-case',
			'@svarness/history',
			'@svarness/local',
			'@svarness/markdown',
			'@svarness/model',
			'@svarness/observability',
			'@svarness/rules',
			'@svarness/settings',
			'@svarness/sqlite',
			'@svarness/telemetry',
			'@svarness/test-support',
			'@svarness/presentation',
		],
	},

	'@svarness/web': {
		packages: [
			'@svarness/domain',
			'@svarness/rules',
			'@svarness/presentation',
		],
	},
	'@svarness/site': {
		packages: [
			'@svarness/reels',
			'@svarness/presentation',
			'@svarness/rules',
		],
		apps: ['@svarness/reels'],
	},
	'@svarness/reels': { packages: ['@svarness/presentation'] },
	svarness: {
		packages: [
			'@svarness/ai',
			'@svarness/app',
			'@svarness/context',
			'@svarness/core',
			'@svarness/directives',
			'@svarness/domain',
			'@svarness/eval',
			'@svarness/local',
			'@svarness/markdown',
			'@svarness/model',
			'@svarness/observability',
			'@svarness/rules',
			'@svarness/settings',
			'@svarness/sqlite',
			'@svarness/test-support',
			'@svarness/ui',
			'@svarness/presentation',
			'@svarness/views',
			'@svarness/web',
		],
		apps: ['@svarness/web'],
	},
} satisfies Record<string, PackagePolicy>;

export const external_owners: readonly {
	readonly package: string | RegExp;
	readonly owners: readonly string[];
	readonly reason: string;
}[] = [
	{
		package: '@earendil-works/pi-ai',
		owners: ['@svarness/model', 'svarness'],
		reason: 'model providers are reached through @svarness/model',
	},
];

export const vendored_paths: readonly string[] = [
	'tools/oxlint/anti-slop/',
];

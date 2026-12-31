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
			'@svarness/store',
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
	'@svarness/store': {
		packages: [
			'@svarness/core',
			'@svarness/domain',
			'@svarness/rules',
		],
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
			'@svarness/core',
			'@svarness/domain',
			'@svarness/eval-case',
			'@svarness/local',
			'@svarness/model',
			'@svarness/store',
		],
	},

	'@svarness/app': {
		packages: [
			'@svarness/core',
			'@svarness/domain',
			'@svarness/eval-case',
			'@svarness/local',
			'@svarness/markdown',
			'@svarness/model',
			'@svarness/rules',
			'@svarness/store',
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
			'@svarness/core',
			'@svarness/directives',
			'@svarness/domain',
			'@svarness/eval',
			'@svarness/local',
			'@svarness/markdown',
			'@svarness/model',
			'@svarness/rules',
			'@svarness/store',
			'@svarness/test-support',
			'@svarness/ui',
			'@svarness/presentation',
			'@svarness/views',
			'@svarness/web',
		],
		apps: ['@svarness/web'],
	},
} satisfies Record<string, PackagePolicy>;

import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { join } from 'node:path';
import { defineConfig, searchForWorkspaceRoot } from 'vite';

// Svelte embeds filenames, including components from hoisted dependencies.
const root_dir = searchForWorkspaceRoot(import.meta.dirname);

export default defineConfig({
	root: join(import.meta.dirname, 'client'),
	plugins: [
		tailwindcss(),
		svelte({ compilerOptions: { rootDir: root_dir } }),
	],
	build: {
		outDir: '../dist/client',
		emptyOutDir: true,
		assetsDir: '',
	},
});

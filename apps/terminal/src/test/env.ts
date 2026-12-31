import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostClipboardService } from 'opentui-svelte/core';
import { vi } from 'vite-plus/test';

export const host_clipboard = {
	maxWriteBytes: Infinity,
	read: vi
		.fn<HostClipboardService['read']>()
		.mockResolvedValue({ status: 'empty' }),
	writeText: vi
		.fn<HostClipboardService['writeText']>()
		.mockResolvedValue({ status: 'unsupported' }),
	clear: vi.fn<HostClipboardService['clear']>(),
	dispose: vi.fn<HostClipboardService['dispose']>(),
};

vi.mock(import('opentui-svelte/core'), async (original) => ({
	...(await original()),
	createHostClipboard: () => host_clipboard,
}));

vi.mock(import('opentui-svelte'), async (original) => {
	const real = await original();
	const { show_selection } = await import('./selection.ts');

	return {
		...real,
		testRender: async (...args: Parameters<typeof real.testRender>) =>
			show_selection(await real.testRender(...args)),
	} as typeof real;
});

process.env.XDG_STATE_HOME = mkdtempSync(
	join(tmpdir(), 'svarness-test-state-'),
);

process.env.XDG_CONFIG_HOME = mkdtempSync(
	join(tmpdir(), 'svarness-test-config-'),
);

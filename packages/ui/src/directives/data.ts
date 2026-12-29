import type { UsageScope, UsageSummary } from '@svarness/domain';
import type { ShownTotals } from '@svarness/presentation';
import { getContext, setContext } from 'svelte';

export type UsageData = {
	totals: ShownTotals;
	active?: UsageSummary['active'];
};

export type DirectiveData = {
	badge_style?(): string;
	usage?(scope: UsageScope): UsageData;
	revision?(): number | undefined;
	now?(): number;
};

const directive_data_key = Symbol('directive-data');

export const set_directive_data = (data: DirectiveData) =>
	setContext(directive_data_key, data);

export const directive_data = (): DirectiveData =>
	getContext<DirectiveData | undefined>(directive_data_key) ?? {};

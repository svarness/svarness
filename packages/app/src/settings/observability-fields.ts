import { retention_days, retention_events } from '@svarness/store';

export const default_retention_days = String(retention_days);

export const default_retention_events = String(retention_events);

export const observability_fields = [
	{
		key: 'retention_days',
		label: 'Keep events for',
		hint: 'Observability events older than this are deleted at startup, and so are the eval run labels of that age. No limit keeps them until the count below is passed.',
		kind: 'choice',
		options: [
			...['7', '14', '30', '90', '180', '365'].map((n) => ({
				value: n,
				label: `${n} days`,
			})),
			{ value: '0', label: 'No limit' },
		],
	},
	{
		key: 'retention_events',
		label: 'Most events kept',
		hint: 'Only the newest events up to this many are kept; the rest are deleted at startup. Longer histories make the log file larger.',
		kind: 'choice',
		options: ['10000', '100000', '500000', '1000000'].map((n) => ({
			value: n,
			label: Number(n).toLocaleString('en-US'),
		})),
	},
] as const;

export const request_fields = [
	{
		key: 'speed',
		label: 'Speed',
		hint: 'Fast costs more or uses more of your allowance. Availability depends on your plan. Saved for this provider and model.',
		kind: 'choice',
		options: [
			{ value: 'standard', label: 'Standard' },
			{ value: 'fast', label: 'Fast' },
		],
	},
	{
		key: 'request_timeout',
		label: 'Request timeout',
		hint: 'How long to wait for the provider to answer a model request before it fails. Default: no explicit timeout, so the provider and network limits decide. A slow reasoning model may need a long wait.',
		kind: 'choice',
		options: [
			{ value: 'pi', label: 'Default' },
			...[
				['60000', '1 minute'],
				['120000', '2 minutes'],
				['300000', '5 minutes'],
				['600000', '10 minutes'],
				['1800000', '30 minutes'],
			].map(([value, label]) => ({ value, label })),
		],
	},
	{
		key: 'request_retries',
		label: 'Request retries',
		hint: 'How many times to retry a network error, rate limit or server error, including side requests. Default: 2. The AWS SDK uses its own retry policy.',
		kind: 'choice',
		options: [
			{ value: 'pi', label: '2 retries' },
			{ value: '0', label: 'None' },
			...['1', '4', '8'].map((n) => ({ value: n, label: n })),
		],
	},
	{
		key: 'max_reply',
		label: 'Max reply length',
		hint: "Most tokens the model may write in one reply, thinking included. Default: the provider's output limit, reduced to fit the space left in the context window. A reply cut off at the limit ends there.",
		kind: 'choice',
		options: [
			{ value: 'pi', label: 'Model max' },
			...['4096', '8192', '16384', '32768'].map((n) => ({
				value: n,
				label: `${Number(n) / 1024}k tokens`,
			})),
		],
	},
	{
		key: 'http_proxy',
		label: 'HTTP proxy',
		hint: 'http:// or https:// URL that model requests go through. Blank uses the HTTP_PROXY and HTTPS_PROXY environment variables. The URL is saved as typed, so a password in it is saved with your settings.',
		kind: 'text',
		placeholder: 'none',
	},
] as const;

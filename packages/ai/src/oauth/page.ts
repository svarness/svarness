/**
 * The two pages the loopback callback server answers with.
 *
 * The callback can precede token exchange and credential storage.
 */

function escape_html(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function page(
	title: string,
	heading: string,
	detail?: string,
): string {
	const body = detail ? `<p>${escape_html(detail)}</p>` : '';

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape_html(title)}</title>
</head>
<body>
<h1>${escape_html(heading)}</h1>
${body}
</body>
</html>
`;
}

export function success_page(provider_name: string): string {
	return page(
		'Authorization received',
		`Authorization received from ${provider_name}.`,
		'Return to Svarness to confirm sign-in. You can close this tab.',
	);
}

/** Shown when the callback could not complete the sign-in. */
export function error_page(heading: string, detail?: string): string {
	return page('Sign-in failed', heading, detail);
}

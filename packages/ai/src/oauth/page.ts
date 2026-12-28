/**
 * The two pages the loopback callback server answers with.
 *
 * The callback can precede token exchange and credential storage.
 */

// Inline assets/icon.svg: the callback server can close before a browser requests assets.
const icon = `data:image/svg+xml,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="svarness">
<title>svarness</title>
<defs>
  <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="10.24"/>
    <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
</defs>
<rect x="3.072" y="3.072" width="505.856" height="505.856" rx="97.28" fill="#19103a" stroke="#9d4dff" stroke-width="6.144"/>
<path d="M141.31 309.25L110.59 309.25L145.61 260.3L109.57 210.94L141.31 210.94L177.15 260.1L141.31 309.25" fill="#00eaff" filter="url(#glow)"/>
<path d="M260.3 319.49L251.29 319.49Q237.36 319.49 226.92 315.08Q216.47 310.68 210.64 302.9Q204.8 295.12 204.8 284.67L204.8 284.67L234.91 284.67Q234.91 290.41 239.21 293.27Q243.51 296.14 251.29 296.14L251.29 296.14L260.3 296.14Q268.7 296.14 273.31 293.27Q277.91 290.41 277.91 285.08L277.91 285.08Q277.91 279.96 274.23 277.61Q270.54 275.25 262.96 274.43L262.96 274.43L237.16 271.36Q222.21 269.52 214.22 260.2Q206.23 250.88 206.23 236.95L206.23 236.95Q206.23 202.75 250.06 202.75L250.06 202.75L259.69 202.75Q280.37 202.75 292.66 211.76Q304.95 220.77 304.95 235.93L304.95 235.93L274.84 235.93Q274.84 231.01 270.85 228.35Q266.85 225.69 259.69 225.69L259.69 225.69L250.06 225.69Q242.89 225.69 239.21 228.35Q235.52 231.01 235.52 235.72L235.52 235.72Q235.52 240.44 239.1 242.07Q242.69 243.71 249.24 244.53L249.24 244.53L273.82 247.6Q290.41 249.65 298.8 259.28Q307.2 268.9 307.2 284.67L307.2 284.67Q307.2 301.26 295.32 310.37Q283.44 319.49 260.3 319.49L260.3 319.49" fill="#ff00cc" filter="url(#glow)"/>
<path d="M417.79 351.23L319.49 351.23L319.49 322.56L417.79 322.56L417.79 351.23" fill="#ccff00" filter="url(#glow)"/>
</svg>
`)}`;

function escape_html(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function page(
	status: 'success' | 'error',
	heading: string,
	detail?: string,
): string {
	const success = status === 'success';
	const title = success ? 'Authorization received' : 'Sign-in failed';
	const body = detail ? `<p>${escape_html(detail)}</p>` : '';

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Svarness</title>
<link rel="icon" href="${icon}">
<style>
  body {
    margin: 0;
    min-height: 100vh;
    min-height: 100svh;
    display: grid;
    place-items: center;
    background: radial-gradient(ellipse 32rem 24rem at 50% 44%, #19103a, transparent), #06040f;
    color: #fff7ff;
    font-family: system-ui, sans-serif;
    text-align: center;
    overflow-wrap: anywhere;
  }
  main { padding: 2rem 1.25rem; }
  .logo {
    position: relative;
    width: 7rem;
    margin: 0 auto 2rem;
  }
  img { display: block; width: 100%; filter: drop-shadow(0 0 1.5rem #9d4dff40); }
  svg {
    position: absolute;
    right: -0.5rem;
    bottom: -0.5rem;
    width: 1.5rem;
    padding: 0.3rem;
    border: 4px solid #19103a;
    border-radius: 50%;
    background: ${success ? '#ccff00' : '#ff5efc'};
    stroke: #06040f;
    stroke-width: 3;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
  }
  h1 {
    margin: 0;
    font-size: clamp(1.25rem, 4vw, 1.625rem);
    letter-spacing: -0.025em;
    text-wrap: balance;
  }
  p {
    max-width: 38ch;
    margin: 0.75rem auto 0;
    color: #c4bade;
    line-height: 1.6;
    white-space: pre-line;
    text-wrap: balance;
  }
</style>
</head>
<body>
<main>
  <div class="logo">
    <img src="${icon}" alt="Svarness">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="${success ? 'M5 12l5 5L19 7' : 'M6 6l12 12M6 18L18 6'}"/>
    </svg>
  </div>
  <h1>${escape_html(heading)}</h1>
  ${body}
</main>
${success ? '<script>setTimeout(() => window.close(), 3000);</script>' : ''}
</body>
</html>
`;
}

export function success_page(provider_name: string): string {
	return page(
		'success',
		`Authorization received from ${provider_name}.`,
		'Return to Svarness to confirm sign-in.\nYou can close this tab.',
	);
}

/** Shown when the callback could not complete the sign-in. */
export function error_page(heading: string, detail?: string): string {
	return page('error', heading, detail);
}

/**
 * The provider id → OAuth flow table.
 *
 * Ids are the catalog provider ids. A provider id that is missing here has no
 * built-in sign-in and must not be substituted with another provider's flow.
 */

import { anthropic_oauth } from './anthropic.ts';
import type { OAuthFlow } from './flow.ts';
import { github_copilot_oauth } from './github-copilot.ts';
import { kimi_coding_oauth } from './kimi-coding.ts';
import { meta_oauth } from './meta.ts';
import { openai_chatgpt_oauth } from './openai-chatgpt.ts';
import { openai_codex_oauth } from './openai-codex.ts';
import { openrouter_oauth } from './openrouter.ts';
import { radius_oauth } from './radius.ts';
import { xai_oauth } from './xai.ts';

export const oauth_flows = {
	anthropic: anthropic_oauth,
	openai: openai_chatgpt_oauth,
	'openai-codex': openai_codex_oauth,
	'github-copilot': github_copilot_oauth,
	'kimi-coding': kimi_coding_oauth,
	meta: meta_oauth,
	openrouter: openrouter_oauth,
	radius: radius_oauth,
	xai: xai_oauth,
} as const satisfies Record<string, OAuthFlow>;

export function oauth_flow(id: string): OAuthFlow | undefined {
	for (const [key, flow] of Object.entries(oauth_flows))
		if (key === id) return flow;

	return undefined;
}

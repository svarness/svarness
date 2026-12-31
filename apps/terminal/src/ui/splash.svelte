<script lang="ts">
	import {
		fact_colors,
		facts_typed_in,
		splash_size,
		SplashScene,
		typed_facts,
		type SplashFact,
		type ThemeData,
	} from '@svarness/presentation';
	import { Box, Pixels, Span, Text } from '../primitives/index.ts';
	import { ui_preferences } from './context.ts';

	let {
		theme,
		width,
		facts,
		animate = true,
	}: {
		theme: Pick<
			ThemeData,
			| 'background'
			| 'surface'
			| 'border'
			| 'muted'
			| 'accent'
			| 'success'
			| 'warning'
			| 'syntax'
		>;
		width: number;
		facts: readonly SplashFact[];
		animate?: boolean;
	} = $props();

	const { reduced_motion } = ui_preferences();

	const moves = $derived(animate && !reduced_motion());

	let typing = $state(0);

	const typed = $derived(
		typed_facts(facts, moves ? typing : Infinity),
	);

	const value_colors = $derived(fact_colors(facts, theme));
</script>

<Box
	alignItems="center"
	justifyContent="center"
	flexGrow={1}
	flexDirection="column"
>
	<Pixels
		animate={moves}
		more={typing < facts_typed_in(facts)}
		ontick={(seconds) => (typing += seconds)}
		source={(cell) => {
			const size = splash_size(width, cell);

			return size && new SplashScene(size, theme, { animate: moves });
		}}
	/>
	<Box marginTop={1}>
		{#each typed as fact, i (i)}
			<Box flexDirection="row" height={1}>
				<Text pre fg={theme.muted} content={fact.label} />
				<Text pre>
					{#each fact.value as char, column (column)}
						<Span fg={value_colors[column]}>
							{char}
						</Span>
					{/each}
				</Text>
			</Box>
		{/each}
	</Box>
</Box>

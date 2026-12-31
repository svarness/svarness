<script lang="ts">
	import Pixels from '../primitives/pixels.svelte';
	import type { PixelsProps } from '../primitives/types.ts';

	let props: PixelsProps = $props();
</script>

<Pixels {...props} />

// Oxlint doesn't run content mappers. check:api checks the actual components.
declare module '*.svelte' {
	const component: import('svelte/legacy').LegacyComponentType;
	export default component;
}

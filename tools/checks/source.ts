import { parse } from 'svelte/compiler';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';
import * as v from 'valibot';

const offsets = v.object({ start: v.number(), end: v.number() });

export type SourceImport = {
	asset?: boolean;
	specifier: string;
	line: number;
};

export type ScriptRegion = {
	parsed: ts.SourceFile;
	line: number;
};

export function script_regions(
	api: API,
	file: string,
	source: string,
): ScriptRegion[] {
	let regions = [{ start: 0, end: source.length }];

	if (file.endsWith('.svelte')) {
		const root = parse(source, { modern: true, filename: file });
		regions = [root.module, root.instance].flatMap((script) => {
			if (!script) return [];
			const content = v.safeParse(offsets, script.content);

			if (!content.success) {
				throw new Error(
					'Svelte script source offsets are unavailable.',
				);
			}

			return [content.output];
		});
	}

	return regions.map(({ start, end }) => {
		using parsed = api.createSourceFile(
			file.endsWith('.svelte') ? `${file}.${start}.ts` : file,
			source.slice(start, end),
			{
				scriptKind: file.endsWith('x')
					? ts.ScriptKind.TSX
					: ts.ScriptKind.TS,
			},
		);

		return {
			line: source.slice(0, start).split('\n').length,
			parsed: parsed.sourceFile,
		};
	});
}

export function line_of(region: ScriptRegion, node: ts.Node) {
	return (
		region.line +
		region.parsed.getLineAndCharacterOfPosition(
			node.getStart(region.parsed),
		).line
	);
}

export function collect_imports(file: string, source: string) {
	using api = new API();

	return region_imports(script_regions(api, file, source));
}

export function region_imports(regions: ScriptRegion[]) {
	const imports: SourceImport[] = [];

	for (const region of regions) {
		const parsed = region.parsed;
		const directories = new Set(['import.meta.dirname', '__dirname']);

		function asset(node: ts.Node, specifier: string) {
			imports.push({
				asset: true,
				specifier,
				line: line_of(region, node),
			});
		}

		function visit(node: ts.Node) {
			let specifier: ts.Node | undefined;

			if (
				ts.isImportDeclaration(node) ||
				ts.isExportDeclaration(node)
			) {
				specifier = node.moduleSpecifier;
			} else if (ts.isExternalModuleReference(node)) {
				specifier = node.expression;
			} else if (
				ts.isNewExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === 'URL' &&
				node.arguments?.[1]?.getText(parsed) === 'import.meta.url'
			) {
				const path = node.arguments[0];

				if (ts.isStringLiteralLikeNode(path)) asset(path, path.text);
			} else if (
				ts.isVariableDeclaration(node) &&
				node.initializer?.getText(parsed) === 'import.meta.dirname'
			) {
				directories.add(node.name.getText(parsed));
			} else if (
				ts.isCallExpression(node) &&
				['join', 'resolve', 'path.join', 'path.resolve'].includes(
					node.expression.getText(parsed),
				) &&
				directories.has(node.arguments[0]?.getText(parsed))
			) {
				const parts: string[] = [];

				for (const arg of node.arguments.slice(1)) {
					if (!ts.isStringLiteralLikeNode(arg)) break;
					parts.push(arg.text);
				}

				if (parts.length) asset(node, './' + parts.join('/'));
			} else if (
				ts.isCallExpression(node) &&
				(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
					(ts.isIdentifier(node.expression) &&
						node.expression.text === 'require') ||
					(ts.isPropertyAccessExpression(node.expression) &&
						[
							'require.resolve',
							'import.meta.resolve',
							'import.meta.glob',
						].includes(node.expression.getText(parsed))))
			) {
				specifier = node.arguments[0];
			} else if (
				ts.isImportTypeNode(node) &&
				ts.isLiteralTypeNode(node.argument)
			) {
				specifier = node.argument.literal;
			}

			if (specifier && ts.isStringLiteralLikeNode(specifier)) {
				imports.push({
					specifier: specifier.text,
					line: line_of(region, specifier),
				});
			}

			node.forEachChild(visit);
		}

		visit(parsed);
	}

	return imports;
}

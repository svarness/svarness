import { resolve } from 'node:path';
import { inspect_boundaries } from './boundaries.ts';

const root = resolve(import.meta.dirname, '../..');
const { issues, source_count } = inspect_boundaries(root);

for (const issue of issues)
	console.error(`${issue.file}:${issue.line}: ${issue.message}`);

console.log(
	`Boundary checks: ${issues.length} violations in ${source_count} source files.`,
);

if (issues.length) process.exitCode = 1;

import { outside_root } from '@svarness/domain';
import { isAbsolute, join } from 'node:path';

export const cases_folder = (workspace: string) =>
	join(workspace, '.svarness', 'evals');

export const outside_eval_root = (path: string) =>
	outside_root(path, isAbsolute);

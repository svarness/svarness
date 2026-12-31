import type { ShellTask } from '../index.ts';

export const task_wakes = (task: ShellTask) =>
	task.wake && task.status !== 'running' && task.status !== 'stopped';

import type { ShellTask } from '@svarness/domain';

export const task_wakes = (task: ShellTask) =>
	task.wake && task.status !== 'running' && task.status !== 'stopped';

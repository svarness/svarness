import type { ClassifierContext, Models } from '@svarness/ai';
import type { SideRecorder } from '@svarness/domain';
import {
	failed_request,
	finished_request,
	request_error,
} from '../request/events.ts';
import {
	transport_options,
	type RequestSettings,
} from '../request/options.ts';

export function classifier_access(
	runtime: Models,
	lifetime: AbortSignal,
) {
	return {
		classifiers(provider: string) {
			return runtime
				.get_models_of_type('classifier', provider)
				.map(({ id, name }) => ({ id, name }));
		},
		async classify(
			selection: { provider: string; model: string },
			context: ClassifierContext,
			options: {
				signal: AbortSignal;
				settings: RequestSettings;
				record: SideRecorder;
			},
		) {
			const signal = AbortSignal.any([lifetime, options.signal]);

			if (signal.aborted) return;

			const model = runtime.get_model_of_type(
				'classifier',
				selection.provider,
				selection.model,
			);

			if (!model) return;

			const started = Date.now();
			let result;

			try {
				result = await runtime.classify(model, context, {
					...transport_options(options.settings),
					signal,
				});
			} catch {
				const { type: _, ...record } = failed_request(
					started,
					signal.aborted,
				);

				options.record({ ...selection, ...record });

				return;
			}

			const { type: _, ...record } = finished_request(
				result,
				started,
			);

			// Provider diagnostics can include the submitted state or credentials.
			if (result.stopReason !== 'stop')
				record.error = request_error(result.stopReason === 'aborted');
			options.record(record);

			if (!signal.aborted && result.stopReason === 'stop')
				return result.answers;
		},
	};
}

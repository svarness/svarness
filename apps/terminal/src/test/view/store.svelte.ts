import type { JsonValue } from '@svarness/domain';

export class ShownData {
	data = $state<JsonValue>(null);

	constructor(data: JsonValue) {
		this.data = data;
	}
}

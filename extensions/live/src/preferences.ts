import type { HarnessApi } from 'svarness';

// https://developers.openai.com/api/docs/guides/live-conversations#voice-options
const voices = {
	marin: 'Marin',
	halo: 'Halo (British)',
	vesper: 'Vesper (British)',
	willow: 'Willow (Irish)',
	stone: 'Stone (Irish)',
	pearl: 'Pearl (Australian)',
	quartz: 'Quartz (Australian)',
	ripple: 'Ripple (Australian)',
	gleam: 'Gleam (North American)',
	meridian: 'Meridian (North American)',
	delta: 'Delta (Southern US)',
	cinder: 'Cinder (Southern US)',
	aabha: 'Aabha (Indian)',
	beacon: 'Beacon (Filipino)',
	alloy: 'Alloy',
	ash: 'Ash',
	ballad: 'Ballad',
	cedar: 'Cedar',
	coral: 'Coral',
	echo: 'Echo',
	sage: 'Sage',
	shimmer: 'Shimmer',
	verse: 'Verse',
	yomna: 'Yomna (Arabic)',
	nader: 'Nader (Arabic)',
	brise: 'Brise (French)',
	sillage: 'Sillage (French)',
	nuri: 'Nuri (German)',
	juni: 'Juni (German)',
	flitz: 'Flitz (German)',
	nira: 'Nira (Hindi)',
	harema: 'Harema (Japanese)',
	shida: 'Shida (Japanese)',
	noeul: 'Noeul (Korean)',
	sandeul: 'Sandeul (Korean)',
	bailin: 'Bailin (Mandarin)',
	tanyang: 'Tanyang (Mandarin)',
	bossa: 'Bossa (Brazilian Portuguese)',
	tempo: 'Tempo (Brazilian Portuguese)',
	calandria: 'Calandria (Argentine Spanish)',
	compas: 'Compás (Argentine Spanish)',
	hornero: 'Hornero (Argentine Spanish)',
	luciernaga: 'Luciérnaga (Mexican Spanish)',
	destello: 'Destello (Mexican Spanish)',
	senda: 'Senda (Spanish, Spain)',
	lino: 'Lino (Spanish, Spain)',
	yaz: 'Yaz (Turkish)',
	orkun: 'Orkun (Turkish)',
};

const pace = new Map([
	[
		'Slow',
		'Speak slowly and deliberately, lengthening syllables rather than adding long pauses.',
	],
	['Normal', ''],
	[
		'Fast',
		'Speak at a brisk, clear conversational pace with short pauses.',
	],
	[
		'Very fast',
		'Speak at your fastest clear, fluent pace with minimal pauses. Keep every word intelligible.',
	],
]);

export function register_preferences(
	api: Pick<
		HarnessApi,
		'register_setting' | 'register_settings_group'
	>,
) {
	const group = 'live';
	api.register_settings_group({
		key: group,
		label: 'Live',
		hint: 'Voice and speaking preferences for the next call.',
		empty: 'No Live settings.',
		subscribe: () => () => {},
	});

	const voice = api.register_setting({
		group,
		key: 'voice',
		label: 'Voice',
		hint: 'Choose a built-in GPT-Live voice for the next call.',
		options: Object.entries(voices).map(([value, label]) => ({
			value,
			label,
		})),
		default: 'marin',
	});

	const speed = api.register_setting({
		group,
		key: 'speed',
		label: 'Speaking speed',
		hint: 'How fast Live speaks. You can ask it to change pace during a call.',
		options: [...pace.keys()].map((value) => ({
			value,
			label: value,
		})),
		default: 'Normal',
	});

	const timing = api.register_setting({
		group,
		key: 'timing',
		label: 'Reply timing',
		hint: 'How soon Live starts replying when you pause.',
		options: [
			{ value: 'low', label: 'Wait longer' },
			{ value: 'medium', label: 'Normal' },
			{ value: 'high', label: 'Reply sooner' },
		],
		default: 'medium',
	});

	const gain = api.register_setting({
		group,
		key: 'gain_db',
		kind: 'number',
		label: 'Output volume (dB)',
		hint: 'Adjust the voice from −12 to +12 dB. Zero leaves it unchanged.',
		default: 0,
		validate: (db) =>
			db < -12 || db > 12
				? 'Enter a gain from −12 to +12 dB.'
				: undefined,
	});

	const tone = api.register_setting({
		group,
		key: 'tone',
		kind: 'text',
		label: 'Personality and tone',
		hint: 'Describe how Live should sound, e.g. calm and direct.',
		default: '',
	});

	const accent = api.register_setting({
		group,
		key: 'accent',
		kind: 'text',
		label: 'Accent',
		hint: 'Describe a preferred accent or leave blank for the voice’s own accent.',
		default: '',
	});

	return () => {
		const style = tone();
		const pronunciation = accent();

		return {
			voice: voice(),
			gain_db: gain(),
			speech_eagerness: timing(),
			instructions: [
				pace.get(speed()) ?? '',
				style && `Personality and tone: ${style}.`,
				pronunciation && `Accent: ${pronunciation}.`,
			].filter(Boolean),
		};
	};
}

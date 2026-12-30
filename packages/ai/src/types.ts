import type { reasoning_content_fields } from './replay.ts';
import type { WireObject } from './wire-values.ts';

/** Wire API id. Open string so custom providers can supply their own. */
export type Api = string;

/** Provider id. Open string so extensions can register their own provider. */
export type ProviderId = string;

/** Requested thinking level, without `off`. */
export type ThinkingLevel =
	| 'minimal'
	| 'low'
	| 'medium'
	| 'high'
	| 'xhigh'
	| 'max';

/** Thinking level a model can be asked for, including `off`. */
export type ModelThinkingLevel = 'off' | ThinkingLevel;

/** Maps our thinking levels to provider-specific values. `null` marks unsupported. */
export type ThinkingLevelMap = Partial<
	Record<ModelThinkingLevel, string | null>
>;

export type ModelInputModality = 'text' | 'image';

export type CacheRetention = 'none' | 'short' | 'long';

export type JsonValue =
	| null
	| boolean
	| number
	| string
	| readonly JsonValue[]
	| JsonObject;

export type JsonObject = { [key: string]: JsonValue };

/** Prices in US dollars per million tokens. */
export interface ModelCostRates {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** Price above a prompt-size threshold, used by tiered providers. */
export interface ModelCostTier extends ModelCostRates {
	inputTokensAbove: number;
}

export interface ModelCost extends ModelCostRates {
	/** Image output price, when a model prices it separately. */
	imageOutput?: number;
	tiers?: ModelCostTier[];
	/** Base rates are off-peak when a pricing schedule applies. */
	schedule?: 'deepseek';
}

export interface ModelImageResizeOptions {
	maxWidth?: number;
	maxHeight?: number;
	maxBytes?: number;
	jpegQuality?: number;
}

export interface ModelImageInputLimits {
	resize?: ModelImageResizeOptions;
	maxPerMessage?: number;
	maxPerRequest?: number;
}

export interface ModelInputLimits {
	maxRequestBytes?: number;
	images?: ModelImageInputLimits;
}

/** Prompt cache lifetimes in seconds, per retention tier. */
export interface ModelPromptCache {
	short?: number;
	long?: number;
}

/** Provider-scoped environment overrides; these win over process.env. */
export type ProviderEnv = Record<string, string>;

/** Merged over provider headers. A null value suppresses a default header. */
export type ProviderHeaders = Record<string, string | null>;

export type FetchFunction = typeof globalThis.fetch;

/** Headers of one provider HTTP response, for onResponse observers. */
export interface ProviderResponse {
	status: number;
	headers: Record<string, string>;
}

export type ToolChoice = 'auto' | 'none';

/** Token budgets per thinking level for token-based providers. */
export interface ThinkingBudgets {
	minimal?: number;
	low?: number;
	medium?: number;
	high?: number;
}

/** Native signatures are opaque. Provider records with readable fields stay structured. */
interface SignedContent {
	signature?: string;
}

export type ReasoningDetail = WireObject &
	(
		| { type: 'reasoning.summary'; summary: string }
		| { type: 'reasoning.encrypted'; data: string }
		| {
				type: 'reasoning.text';
				text: string;
				signature?: string | null;
		  }
	);

export type ReasoningField =
	(typeof reasoning_content_fields)[number];

export type ReasoningReplay =
	| { kind: 'response'; item: WireObject; encrypted?: string }
	| { kind: 'field'; field: ReasoningField }
	| { kind: 'details'; details: ReasoningDetail[] };

export interface TextContent extends SignedContent {
	type: 'text';
	text: string;
	replay?: { id: string; phase?: string };
}

export interface ThinkingContent extends SignedContent {
	type: 'thinking';
	thinking: string;
	replay?: ReasoningReplay;
	/** Redacted by a safety filter; the opaque payload is in signature. */
	redacted?: boolean;
}

export interface ImageContent {
	type: 'image';
	data: string;
	mimeType: string;
}

export interface ToolCall extends SignedContent {
	type: 'toolCall';
	id: string;
	name: string;
	arguments: JsonObject;
	/** Namespace for calls to dynamically loaded tools (OpenAI Responses). */
	namespace?: string;
	/**
	 * Set when the model's argument text was not a JSON object; `arguments` is
	 * then {}. Describes the problem and carries the text the model sent.
	 */
	argumentsError?: string;
}

export interface UsageCost {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	total: number;
	/** True when `total` is the provider's billed cost rather than our estimate. */
	totalFromProvider?: boolean;
}

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** Subset of cacheWrite written with 1h retention (Anthropic only). */
	cacheWrite1h?: number;
	/** Reasoning tokens, a subset of `output`, when the provider reports them. */
	reasoning?: number;
	/** Image output tokens, a subset of `output`, when a provider reports them. */
	imageOutput?: number;
	totalTokens: number;
	cost: UsageCost;
}

export type StopReason =
	| 'pending'
	| 'stop'
	| 'length'
	| 'toolUse'
	| 'error'
	| 'aborted'
	/** Provider kept the request running and returned a handle to fetch later. */
	| 'deferred';

export type ProviderSdk =
	| '@aws-sdk/client-bedrock-runtime'
	| 'google-auth-library';

export type ProviderErrorKind =
	| 'authentication'
	| 'billing'
	| 'rate_limit'
	| 'access'
	| 'model_unavailable'
	| 'context_overflow'
	| 'service_unavailable';

export interface AssistantMessage {
	role: 'assistant';
	content: (TextContent | ThinkingContent | ToolCall)[];
	api: Api;
	provider: ProviderId;
	model: string;
	responseModel?: string;
	responseId?: string;
	/** Provider-native effort level used for this response. */
	providerThinkingLevel?: string;
	/** Thinking level the harness asked for. */
	thinkingLevel?: ModelThinkingLevel;
	usage: Usage;
	stopReason: StopReason;
	http_status?: number;
	error_kind?: ProviderErrorKind;
	missing_sdk?: ProviderSdk;
	errorMessage?: string;
	rawStopReason?: string;
	/** Provider indication that the model ended its turn. */
	endTurn?: boolean;
	/** Unix timestamp in milliseconds when the request started. */
	timestamp: number;
	/** Milliseconds from `timestamp` until the response ended. */
	durationMs?: number;
}

export interface SystemMessage {
	role: 'system';
	content: string | TextContent[];
	/**
	 * Named prompt sections rendered after `content`. A later system message
	 * replaces a section by name, and null removes one.
	 */
	sections?: Record<string, string | null>;
	/** Tool definitions that become available at this point. */
	toolsAdded?: Tool[];
	/** Tools that stop being available at this point. */
	toolsRemoved?: ToolReference[];
	timestamp: number;
}

export interface UserMessage {
	role: 'user';
	/** Provider content for this request only. Keep it out of serialised contexts. */
	attachment?: () => JsonObject;
	content: string | (TextContent | ImageContent)[];
	timestamp: number;
}

export interface NestedToolCallRecord {
	id: string;
	name: string;
	arguments?: JsonObject;
	argumentsBytes?: number;
	status: 'ok' | 'error' | 'unfinished';
	durationMs?: number;
	error?: string;
}

export interface NestedToolCalls {
	calls: NestedToolCallRecord[];
	complete: boolean;
}

export interface ToolResultMessage {
	role: 'toolResult';
	toolCallId: string;
	toolName: string;
	content: (TextContent | ImageContent)[];
	details?: JsonValue;
	/** Usage of the tool's own work; not part of model context accounting. */
	usage?: Usage;
	/** Calls this tool made to other tools; kept for the session record. */
	nestedCalls?: NestedToolCalls;
	isError: boolean;
	timestamp: number;
	durationMs?: number;
}

export type Message =
	| SystemMessage
	| UserMessage
	| AssistantMessage
	| ToolResultMessage;

export type ConstrainedSamplingConfig =
	| { type: 'json_schema'; strict: 'prefer' | 'require' }
	| {
			type: 'grammar';
			variants: Partial<
				Record<'openai_lark' | 'openai_regex', string>
			>;
	  };

/** A tool the model may call. `parameters` is its arguments' JSON Schema. */
export interface Tool<TParameters extends object = JsonObject> {
	name: string;
	description: string;
	parameters: TParameters;
	constrainedSampling?: false | ConstrainedSamplingConfig;
}

export interface ToolReference {
	name: string;
}

/**
 * Request input. `systemPrompt` and `tools` are shorthand for a leading system
 * message; `normalize_context` folds them into one, so adapters read the prompt
 * and tools from the leading system message when it is present.
 */
export interface Context {
	systemPrompt?: string;
	messages: Message[];
	tools?: Tool[];
}

/** Options every provider request accepts. */
export interface ProviderRequestOptions<TModel = Model<Api>> {
	signal?: AbortSignal;
	apiKey?: string;
	/** Custom fetch, for tests and proxies. Defaults to globalThis.fetch. */
	fetch?: FetchFunction;
	/** Provider-scoped environment values, taking precedence over process.env. */
	env?: ProviderEnv;
	/** Inspect or replace the request payload. Undefined keeps it as sent. */
	onPayload?: (
		payload: WireObject,
		model: TModel,
	) => WireObject | undefined | Promise<WireObject | undefined>;
	/** Observe each HTTP response, including error and retried responses. */
	onResponse?: (
		response: ProviderResponse,
		model: TModel,
	) => void | Promise<void>;
	headers?: ProviderHeaders;
	/** HTTP timeout in milliseconds. */
	timeoutMs?: number;
	/** Client-side retry count. */
	maxRetries?: number;
	/** Cap on a server-requested retry delay in milliseconds; 0 disables the cap. */
	maxRetryDelayMs?: number;
}

export interface SimpleStreamOptions extends ProviderRequestOptions<
	Model<Api>
> {
	temperature?: number;
	/** Arbitrary sampling parameters merged into the request body. */
	samplingParams?: WireObject;
	maxTokens?: number;
	/** Prompt cache retention; providers map it to what they support. */
	cacheRetention?: CacheRetention;
	/** Session id for session-scoped caching and routing. */
	sessionId?: string;
	metadata?: WireObject;
	/** Requested thinking level. Absent means the model's default. */
	reasoning?: ThinkingLevel;
	thinkingBudgets?: ThinkingBudgets;
	toolChoice?: ToolChoice;
}

export interface Model<TApi extends Api = Api> {
	id: string;
	name: string;
	api: TApi;
	provider: ProviderId;
	baseUrl: string;
	input: ModelInputModality[];
	cost: ModelCost;
	headers?: Record<string, string>;
	/** Order within similar matches; lower sorts first. Unset counts as 0. */
	rank?: number;
	/** Short label shown next to the model, such as "preset". */
	label?: string;
	inputLimits?: ModelInputLimits;
	/** Chat is the default model type, so this may be absent. */
	type?: 'chat';
	reasoning: boolean;
	thinkingLevelMap?: ThinkingLevelMap;
	promptCache?: ModelPromptCache;
	contextWindow: number;
	maxTokens: number;
	/** Per-API compatibility overrides, keyed as the adapter understands them. */
	compat?: WireObject;
}

export interface ClassifierModel<TApi extends Api = Api> {
	id: string;
	name: string;
	api: TApi;
	provider: ProviderId;
	baseUrl: string;
	input: ModelInputModality[];
	cost: ModelCost;
	headers?: Record<string, string>;
	rank?: number;
	label?: string;
	inputLimits?: ModelInputLimits;
	type: 'classifier';
	contextWindow: number;
	compat?: WireObject;
}

export interface ClassifierChoiceQuestion {
	type: 'choice';
	instructions: string;
	criteria: Record<string, string>;
}

export interface ClassifierScoreQuestion {
	type: 'score';
	instructions: string;
	criteria: string[];
}

export interface ClassifierBoolQuestion {
	type: 'bool';
	instructions: string;
	criteria: { true: string; false: string };
}

export type ClassifierQuestion =
	| ClassifierChoiceQuestion
	| ClassifierScoreQuestion
	| ClassifierBoolQuestion;

export interface ClassifierContext {
	state: JsonObject;
	/** Judged with `state`; only models whose input includes image accept these. */
	images?: ImageContent[];
	questions: Record<string, ClassifierQuestion>;
}

export interface ClassifierChoiceAnswer {
	type: 'choice';
	choice: string;
	probabilities: Record<string, number>;
	confidence: number;
}

export interface ClassifierScoreAnswer {
	type: 'score';
	score: number;
	confidence: number;
}

export interface ClassifierBoolAnswer {
	type: 'bool';
	probability: number;
}

export type ClassifierAnswer =
	| ClassifierChoiceAnswer
	| ClassifierScoreAnswer
	| ClassifierBoolAnswer;

export type ClassifierStopReason = 'stop' | 'error' | 'aborted';

export interface ClassifierResult {
	api: Api;
	provider: ProviderId;
	model: string;
	answers: Record<string, ClassifierAnswer>;
	usage?: Usage;
	responseId?: string;
	stopReason: ClassifierStopReason;
	errorMessage?: string;
	timestamp: number;
}

/**
 * Stream event protocol. `start` precedes updates, and `done` or `error`
 * terminates. Producers may omit `partial`/`contentIndex`; make_stream fills
 * the running message for consumers.
 */
export type AssistantMessageEvent =
	| { type: 'start'; partial?: AssistantMessage }
	| {
			type: 'text_start';
			contentIndex?: number;
			partial?: AssistantMessage;
	  }
	| {
			type: 'text_delta';
			contentIndex?: number;
			delta: string;
			partial?: AssistantMessage;
	  }
	| {
			type: 'text_end';
			contentIndex?: number;
			content: string;
			partial?: AssistantMessage;
	  }
	| {
			type: 'thinking_start';
			contentIndex?: number;
			partial?: AssistantMessage;
	  }
	| {
			type: 'thinking_delta';
			contentIndex?: number;
			delta: string;
			partial?: AssistantMessage;
	  }
	| {
			type: 'thinking_end';
			contentIndex?: number;
			content: string;
			partial?: AssistantMessage;
	  }
	| {
			type: 'toolcall_start';
			contentIndex?: number;
			partial?: AssistantMessage;
	  }
	| {
			type: 'toolcall_delta';
			contentIndex?: number;
			delta: string;
			partial?: AssistantMessage;
	  }
	| {
			type: 'toolcall_end';
			contentIndex?: number;
			toolCall: ToolCall;
			partial?: AssistantMessage;
	  }
	| {
			type: 'done';
			reason: Extract<
				StopReason,
				'stop' | 'length' | 'toolUse' | 'deferred'
			>;
			message: AssistantMessage;
	  }
	| {
			type: 'error';
			reason: Extract<StopReason, 'aborted' | 'error'>;
			error: AssistantMessage;
	  };

/** Receives one stream event. Adapters never emit `done` or `error`. */
export type Emit = (event: AssistantMessageEvent) => void;

/** A reply in progress plus its final result. */
export interface AssistantStream extends AsyncIterable<AssistantMessageEvent> {
	result(): Promise<AssistantMessage>;
}

export type AuthType = 'api_key' | 'oauth';

/** Request auth for one model request. Anything else is provider config. */
export interface ModelAuth {
	apiKey?: string;
	headers?: ProviderHeaders;
	baseUrl?: string;
}

/** Stored api-key credential; `env` holds provider config such as an account id. */
export interface ApiKeyCredential {
	type: 'api_key';
	key?: string;
	env?: ProviderEnv;
}

/** Stored OAuth credential. Provider-specific extras are allowed. */
export interface OAuthCredential extends WireObject {
	type: 'oauth';
	/** The application registration used for this grant, when supplied. */
	client_id?: string;
	refresh: string;
	access: string;
	/** Unix timestamp in milliseconds when `access` expires. */
	expires: number;
}

export type Credential = ApiKeyCredential | OAuthCredential;

/** Non-secret credential metadata, for account enumeration. */
export interface CredentialInfo {
	providerId: string;
	type: Credential['type'];
}

export interface AuthOperationOptions {
	signal?: AbortSignal;
}

/**
 * App-owned credential storage keyed by provider id, one credential per
 * provider. `modify` is the only write path, so every write is a serialized
 * read-modify-write and refresh cannot double-rotate a token.
 */
export interface CredentialStore {
	read(
		provider_id: string,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined>;
	list(
		options?: AuthOperationOptions,
	): Promise<readonly CredentialInfo[]>;
	modify(
		provider_id: string,
		change: (
			current: Credential | undefined,
		) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined>;
	delete(
		provider_id: string,
		options?: AuthOperationOptions,
	): Promise<void>;
}

export interface AuthCheck {
	/** Human-readable source, such as an environment variable name. */
	source?: string;
	type: AuthType;
}

/**
 * Prompt shown during login. `signal` cancels a pending prompt when an
 * out-of-band event resolves the step.
 */
export type AuthPrompt = { signal?: AbortSignal } & (
	| { type: 'text'; message: string; placeholder?: string }
	| { type: 'secret'; message: string; placeholder?: string }
	| {
			type: 'select';
			message: string;
			options: readonly {
				id: string;
				label: string;
				description?: string;
			}[];
	  }
	| { type: 'manual_code'; message: string; placeholder?: string }
);

export interface AuthInfoLink {
	url: string;
	label?: string;
}

export type AuthEvent =
	| { type: 'info'; message: string; links?: readonly AuthInfoLink[] }
	| { type: 'auth_url'; url: string; instructions?: string }
	| {
			type: 'device_code';
			userCode: string;
			verificationUri: string;
			openBrowserOnConfirm?: boolean;
			copyCodeOnConfirm?: boolean;
			intervalSeconds?: number;
			expiresInSeconds?: number;
	  }
	| { type: 'progress'; message: string };

/**
 * Login callbacks shared by api-key and OAuth flows. `prompt()` resolves with
 * the entered or selected string (an option id for `select`) and rejects on
 * cancel. `signal` aborts the whole flow.
 */
export interface AuthInteraction {
	signal?: AbortSignal;
	prompt(prompt: AuthPrompt): Promise<string>;
	notify(event: AuthEvent): void;
}

export interface LoginOptions {
	get_device_id?: () => string;
	/** Name this app introduces itself with, such as an OpenAI agent name. */
	agentName?: string;
}

export type OAuthLoginFunction = (
	interaction: AuthInteraction,
	options?: LoginOptions,
) => Promise<OAuthCredential>;

export type OAuthRefreshFunction = (
	credential: OAuthCredential,
	signal: AbortSignal,
) => Promise<OAuthCredential>;

export type OAuthToAuthFunction = (
	credential: OAuthCredential,
) => ModelAuth | Promise<ModelAuth>;

/**
 * Api-key auth. `login: true` means the provider takes a key interactively;
 * absent means ambient sources only (environment, files).
 */
export interface ApiKeyAuth {
	resolve?: () => Promise<
		{ auth: ModelAuth; source?: string } | undefined
	>;
	name: string;
	login?: boolean;
}

/**
 * OAuth auth. The flow functions are optional: providers registered by the host
 * or an extension may carry their own login/refresh/toAuth, and auth uses them
 * when present instead of the built-in flow for that provider id.
 */
export interface OAuthAuth {
	name: string;
	loginLabel?: string;
	isSubscription?: boolean;
	signedInLabel?: string;
	login?: OAuthLoginFunction;
	refresh?: OAuthRefreshFunction;
	toAuth?: OAuthToAuthFunction;
}

/** At least one of `apiKey`/`oauth` is present. */
export interface ProviderAuth {
	apiKey?: ApiKeyAuth;
	oauth?: OAuthAuth;
}

/**
 * A model source. Chat models are required; `streamSimple` is for custom
 * providers that stream themselves, and its presence bypasses stored auth.
 */
export interface Provider<TApi extends Api = Api> {
	readonly id: string;
	readonly name: string;
	readonly baseUrl?: string;
	readonly headers?: ProviderHeaders;
	readonly auth: ProviderAuth;
	getModels(): readonly Model<TApi>[];
	classify?(
		model: ClassifierModel,
		context: ClassifierContext,
		options: SimpleStreamOptions,
	): Promise<ClassifierResult>;
	streamSimple?(
		model: Model<TApi>,
		context: Context,
		options?: SimpleStreamOptions,
	): AssistantStream;
}

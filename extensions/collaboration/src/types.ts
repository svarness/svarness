import type {
	ExtensionJson,
	ExtensionReplyPart,
	ExtensionSession,
	MailOutcome,
	MessageDisplay,
	SessionPeer,
} from 'svarness';

export type ReplyParts = readonly ExtensionReplyPart[];

export type RoomParticipant = SessionPeer & {
	kind: 'session' | 'agent' | 'human';
	owner?: string;
	status?: string;
};

export type RoomMember = Omit<RoomParticipant, 'status'> & {
	alias: string;
	responsibility?: string;
};

export type RoomRecord = {
	id: string;
	name: string;
	coordinator: string;
	listening?: boolean;
	members: RoomMember[];
};

export type ChannelPost<Data = ExtensionJson> = {
	id: string;
	room: string;
	sender: string;
	/** The session carrying a human post, used to verify peer messages. */
	via?: string;
	role?: 'user' | 'assistant';
	author: string;
	target: string;
	text: string;
	time: number;
	reply_to?: string;
	metadata?: Data;
	parts?: ReplyParts;
};

export type ChannelOutcome = {
	recipient: string;
	state: 'pending' | 'claimed' | 'queued' | 'delivered' | 'failed';
};

export type PostOptions = Pick<
	RoomPost,
	'reply_to' | 'role' | 'parts'
>;

export type ListeningStore = {
	listen(room: string, enabled: boolean): void;
	responsibility(room: string, member: string, text: string): void;
	waiting(member: string): string[];
	take_listener(member: string, post: string): boolean;
};

export type RoomStore = ListeningStore & {
	unread(self: string): Unread;
	mark_read(self: string, destination: string, total: number): void;
	direct_history(self: string, peer: string): DirectMessage[];
	save_direct(sender: string, recipient: string, text: string): void;
	revision(): number;
	list(session: string): RoomRecord[];
	selection(session: string): {
		rooms: RoomRecord[];
		current?: RoomRecord;
	};
	active(session: string): string | undefined;
	select(session: string, channel?: string): void;
	create(name: string, coordinator: RoomMember): RoomRecord;
	invite(channel: string, member: RoomMember): void;
	rename(channel: string, name: string): void;
	remove(channel: string, member: string): void;
	delete(channel: string): void;
	post(
		channel: string,
		sender: string,
		target: string,
		text: string,
		recipients: readonly string[],
		options?: PostOptions & {
			online?: ReadonlySet<string>;
			update?: PlanEdit;
			read_along?: boolean;
		},
	): RoomPost;
	history(
		channel: string,
		options?: { structured?: boolean },
	): RoomPost[];
	lookup(session: string, post: string): RoomPost | undefined;
	outcomes(post: string): ChannelOutcome[];
	room_outcomes(channel: string): Map<string, ChannelOutcome[]>;
	recover(recipient: string): void;
	pending(recipient: string): RoomPost[];
	claim(recipient: string, post: string): boolean;
	settle(
		recipient: string,
		post: string,
		outcome: Exclude<ChannelOutcome['state'], 'claimed'>,
	): void;
};

export type RoomSnapshot = {
	format: 1;
	source: string;
	rooms: RoomRecord[];
	selections: { session: string; room: string }[];
	posts: ChannelPost[];
	deliveries: (ChannelOutcome & { post: string })[];
};

export type ListenClassifier = ExtensionSession['classify'];

export type RoomMessaging = {
	classify?: ListenClassifier;
	/** Retire legacy writers and return their history. Retry with the same durable destination ID. */
	handoff: (destination: string) => RoomSnapshot;
	/** Mask message text with the host's current log redactor before saving it. */
	redact: (text: string) => string;
	self: () => SessionPeer;
	retain: (peer: SessionPeer) => void;
	agents: (parent?: string) => RoomParticipant[];
	local_ids?: () => string[];
	parts?: (id: string) => ReplyParts | undefined;
	request?: (
		id: string,
		request: {
			display?: MessageDisplay;
			input(): string | undefined;
			reply(text: string, parts?: ReplyParts): void;
			receipt(outcome: MailOutcome): void;
		},
	) => void;
	peers: (signal: AbortSignal) => Promise<SessionPeer[]>;
	lifetime: () => AbortSignal;
	deliver: (
		member: RoomParticipant,
		text: string,
		signal: AbortSignal,
		receipt?: (outcome: MailOutcome) => void,
		display?: MessageDisplay,
	) => Promise<string>;
	record: (
		local: string,
		post: ChannelPost,
		recipient: string,
		outcome: MailOutcome,
	) => void;
	notify: (message: string) => void;
};

export type RoomHost = Omit<RoomMessaging, 'handoff' | 'redact'> & {
	store: RoomStore;
	coordinator: string;
	everyone: string;
};

export type DirectMessage = {
	sender: string;
	time: number;
	text: string;
};

export type Unread = Map<string, { total: number; count: number }>;

export type RoomPost = ChannelPost<PlanChange>;

export const report_kinds = [
	'progress',
	'blocked',
	'handoff',
	'verified',
] as const;

export type PlanChange = {
	kind: 'goal' | 'task' | 'question' | 'decision';
	item?: string;
	owner?: string;
	depends: string[];
	report?: (typeof report_kinds)[number];
	notify?: string;
	based_on?: string;
	shared?: ('files' | 'checks')[];
};

export type PlanEdit = { base?: string; change: PlanChange };

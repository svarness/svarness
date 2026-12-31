CREATE TABLE context_sources (
    id TEXT PRIMARY KEY,
    workspace TEXT NOT NULL,
    session_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    summary TEXT,
    created_at INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    lines INTEGER NOT NULL,
    content_hash TEXT NOT NULL
);

CREATE INDEX context_sources_session
    ON context_sources (workspace, session_id);

CREATE INDEX context_sources_created
    ON context_sources (workspace, created_at);

CREATE TABLE context_chunks (
    id INTEGER PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES context_sources (id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    UNIQUE (source_id, ordinal)
);

CREATE VIRTUAL TABLE context_fts USING fts5(
    title, content, content='context_chunks', content_rowid='id'
);

CREATE TRIGGER context_fts_insert AFTER INSERT ON context_chunks BEGIN
    INSERT INTO context_fts (rowid, title, content)
    VALUES (new.id, new.title, new.content);
END;

CREATE TRIGGER context_fts_delete AFTER DELETE ON context_chunks BEGIN
    INSERT INTO context_fts (context_fts, rowid, title, content)
    VALUES ('delete', old.id, old.title, old.content);
END;

CREATE TRIGGER context_fts_update AFTER UPDATE ON context_chunks BEGIN
    INSERT INTO context_fts (context_fts, rowid, title, content)
    VALUES ('delete', old.id, old.title, old.content);
    INSERT INTO context_fts (rowid, title, content)
    VALUES (new.id, new.title, new.content);
END;

CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    workspace TEXT NOT NULL,
    session_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    turn_ordinal INTEGER NOT NULL CHECK (turn_ordinal >= 0),
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    ts INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (
        type IN ('tool_start', 'tool_end', 'request', 'side_request', 'check', 'revert')
    ),
    provider TEXT,
    model TEXT,
    payload_json TEXT NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
    call_id TEXT,
    tool_name TEXT,
    tool_scope TEXT,
    is_error INTEGER CHECK (is_error IN (0, 1)),
    error_text TEXT,
    exit_code INTEGER,
    duration_ms INTEGER,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    cost_usd REAL,
    UNIQUE (turn_id, sequence)
);

CREATE INDEX events_session ON events (workspace, session_id, turn_ordinal);
CREATE INDEX events_ts ON events (ts);
CREATE INDEX events_errors ON events (tool_name) WHERE is_error = 1;
CREATE INDEX events_tool_starts ON events (turn_id, call_id, sequence) WHERE type = 'tool_start';

CREATE VIEW tool_spans AS
SELECT
    id, workspace, session_id, turn_id, turn_ordinal, sequence,
    ts - duration_ms AS started_at,
    ts AS ended_at,
    duration_ms, call_id, tool_name, is_error, error_text, exit_code,
    payload_json, tool_scope,
    coalesce((
        SELECT s.id FROM events s WHERE s.turn_id = events.turn_id AND s.call_id = events.call_id
            AND s.type = 'tool_start' AND s.sequence < events.sequence
        ORDER BY s.sequence DESC LIMIT 1
    ), id) AS span_id
FROM events
WHERE type = 'tool_end';

CREATE VIEW turn_spans AS
SELECT
    workspace, session_id, turn_id,
    min(turn_ordinal) AS turn_ordinal,
    min(CASE WHEN type NOT IN ('check', 'revert') THEN coalesce(ts - duration_ms, ts) END) AS started_at,
    max(CASE WHEN type NOT IN ('check', 'revert') THEN ts END) AS ended_at,
    count(*) AS events,
    sum(type = 'request') AS requests,
    count(*) FILTER (WHERE tool_scope = 'direct') AS tools,
    count(*) FILTER (WHERE tool_scope = 'direct' AND is_error = 1) AS tool_errors,
    count(*) FILTER (WHERE tool_scope = 'nested') AS nested_tool_calls,
    count(*) FILTER (WHERE tool_scope = 'nested' AND is_error = 1) AS nested_tool_errors,
    sum(type = 'request' AND is_error = 1) AS request_errors,
    coalesce(sum(input_tokens), 0) AS input_tokens,
    coalesce(sum(output_tokens), 0) AS output_tokens,
    coalesce(sum(cache_read_tokens), 0) AS cache_read_tokens,
    coalesce(sum(cache_write_tokens), 0) AS cache_write_tokens,
    coalesce(sum(cost_usd), 0) AS cost_usd,
    CASE
        WHEN sum(type = 'check' AND is_error = 1) > 0 THEN 'failed'
        WHEN sum(type = 'check' AND is_error = 0) > 0 THEN 'passed'
        ELSE 'none'
    END AS check_outcome,
    max(type = 'revert') AS reverted
FROM events
WHERE type <> 'side_request'
GROUP BY workspace, session_id, turn_id
HAVING max(type NOT IN ('check', 'revert')) = 1;

CREATE TABLE eval_runs (
    session_id TEXT PRIMARY KEY,
    eval_run_id TEXT NOT NULL,
    suite TEXT NOT NULL,
    case_name TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK (attempt >= 1),
    model TEXT NOT NULL,
    started_at INTEGER NOT NULL
);

CREATE INDEX eval_runs_run ON eval_runs (eval_run_id, case_name, attempt);

CREATE TABLE message_deliveries (
    workspace TEXT NOT NULL,
    session_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    message_id TEXT NOT NULL,
    sender TEXT NOT NULL,
    sender_session_id TEXT,
    recipient TEXT NOT NULL,
    recipient_session_id TEXT,
    kind TEXT NOT NULL,
    reply_to TEXT,
    outcome TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (workspace, session_id, channel, message_id, recipient)
);

CREATE INDEX message_delivery_time ON message_deliveries (updated_at);
CREATE INDEX message_replies ON message_deliveries (workspace, session_id, channel, reply_to) WHERE reply_to IS NOT NULL;

CREATE VIEW message_outcomes AS
SELECT m.*,
    m.kind = 'question' AND m.outcome <> 'failed' AND NOT EXISTS (
        SELECT 1 FROM message_deliveries r
        WHERE r.workspace = m.workspace AND r.session_id = m.session_id
          AND r.channel = m.channel AND r.reply_to = m.message_id
          AND r.sender = m.recipient AND r.recipient = m.sender
          AND r.outcome IN ('queued', 'steer', 'inbox')
    ) AS unanswered
FROM message_deliveries m;

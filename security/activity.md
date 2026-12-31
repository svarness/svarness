# Activity evidence and local export

Tested source
[405f0c92](https://github.com/svarness/svarness/commit/405f0c92e0d930d4b49d3cf27bd69c45b6599964),
Node 26.15.0, synthetic data only. This tests host code and the Agents
extension separately, not a published CLI, live provider, or rendered
screens.

## Reproduce the sample

From the source checkout with workspace dependencies installed:

```sh
node --experimental-ffi --import opentui-svelte/register --test security/examples/activity-export.test.ts
```

The [test](examples/activity-export.test.ts) creates a temporary
database with the real observability writer, no loaded extensions and
no credential store. It dispatches two `read` calls against an
in-memory substitute. Both raw results contain a fake GitHub token.
Stored tool details mask it but keep `benign output` and `not found`.

The [sample](examples/activity-export.jsonl) matches stdout byte for
byte. For `[1000, 1600)` the six source events yield three rows: a
synthetic request ending at 1000, a successful read at 1200 and a
failed read at 1500. Two starts and the request at 1600 are excluded.
The fake token, also used as the session ID, is absent. Advancing the
test clock beyond the configured one day and calling `prune()` removes
all six; the identical export returns no bytes.

## Export an isolated pilot

The [example](examples/activity-export.ts) needs only Node's built-in
SQLite reader. It opens the specified `observability.db` read-only,
without migrations or forwarding. Use a dedicated pilot database: this
includes every workspace in the file. Set `PILOT_DB` to the pilot's
`observability.db` under the
[active storage folder](../packages/store/src/location.ts), not a
shared user's store. From the checkout, choose a new private output
file outside the repository and replace the example times:

```sh
(umask 077; set -C
  node security/examples/activity-export.ts "${PILOT_DB:?Set the pilot database path}" 1000 1600 > "$HOME/activity.jsonl"
)
```

Keep only a successful run's stdout. Review it locally before sharing.
Exact times and activity patterns can identify people or work. The
output file has its own lifetime; pruning the database does not delete
it.

### JSON Lines fields

One line per retained `request` or `tool_end`, ordered by completion
time then source row ID. The
[query convention](../packages/store/src/observability/queries.ts) is
Unix milliseconds, inclusive start and exclusive end. Tested with the
[v1 observability schema](../packages/store/src/observability/schema.sql).

| Fields                    | Meaning                                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session`, `turn`         | One-based ranks of workspace/session and workspace/session/turn ID within this export. A turn is a recorded run, not a prompt number. Do not join ranks across files. |
| `sequence`                | Zero-based event position within that run. Gaps include omitted events.                                                                                               |
| `ended_ms`, `duration_ms` | Recorded end and elapsed milliseconds; subtract duration when present to recover start.                                                                               |
| `event`, `scope`          | Request or completed tool. `direct` and `nested` distinguish tool calls from calls inside scripts, not agents. Missing scope is `null`.                               |
| `result`                  | `ok`, `error` or `unknown` from the recorded error flag. A request with no recorded error is not proof of task success.                                               |

The query emits numbers, fixed labels and nulls only. No names, paths,
original IDs, prompts, code, arguments, responses, output, errors or
credentials are copied as text. This is field selection, not a scan of
a dump. The separate
[turn export](../packages/core/src/turn/export.ts) retains source
material behind a handle, including prompts and file contents for
undo.

## Coverage and limits

[Event columns](../packages/store/src/observability/columns.ts) record
request, side-request and tool outcomes.
[Tool spans](../packages/store/src/observability/schema.sql) also
expose names, errors and exit codes locally. Usage queries read the
same `events` table and `turn_spans` view (including `side_request`
rows). The export does not include side requests, checks, reverts,
mail, unfinished starts or unobserved extension activity.

The [writer](../packages/store/src/observability/index.ts) buffers
events and can lose writes. [Startup](../packages/app/src/storage.ts)
attempts [pruning](../packages/store/src/observability/retention.ts):
defaults are 14 days and the newest 100,000 events by ID. Zero days
disables age pruning, not the count cap. A missing row is not proof
that nothing happened.

There is no verified human identity, trusted clock, signature or
tamper protection. The
[dashboard](../packages/app/src/dashboard/response.ts) can link a
spawn call to saved child sessions. The export omits those links; it
cannot attribute delegated work or reconcile tree totals
([#664](https://github.com/svarness/svarness/issues/664)).

## What masking was tested

The [host redactor](../packages/app/src/observe.ts) combines
[patterns](../packages/local/src/redact/index.ts) with available
stored and registered values.
[Known values](../packages/local/src/redact/known-values.ts) need at
least eight characters and are matched as plain text, JSON, URI, hex
and base64, including base64 of a larger text that holds the value.
Unknown, short, compressed, otherwise transformed or split secrets can
survive. The
[redactor tests](../packages/local/src/redact/redact.test.ts) check
both matches and unrelated text.

| Surface                  | Synthetic evidence                                                                                                                                                                                                                                       | Limit                                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Tool output and failures | [Host](../packages/app/src/observe.test.ts), [storage](../packages/store/src/observability/index.test.ts) and the export test check arguments, output and errors; benign diagnostics survive.                                                            | Not all metadata is masked. [Raw event reads](../packages/store/src/observability/raw-events.ts) do not re-mask saved output or arguments. |
| Terminal                 | [Reply tests](../packages/core/src/command-run.test.ts) check masked script and expandable tool details in message data using a supplied mask.                                                                                                           | Not proof for live shell streams, ordinary messages or terminal scrollback.                                                                |
| Dashboard                | [Context](../packages/app/src/dashboard/context.test.ts), [titles](../packages/app/src/dashboard/dashboard.test.ts) and [responses](../packages/app/src/dashboard/response.test.ts) check reader output.                                                 | History retains the source prompt. Session listings include workspace and session identifiers.                                             |
| Restore                  | [Session tests](../packages/app/src/session/services.test.ts) check masked saved tool rounds and resumed evidence.                                                                                                                                       | Live context still contains the original result. This does not scrub chat history.                                                         |
| Extension credentials    | [Private files](../packages/app/src/extensions/private/redactions.test.ts) and [stored keys](../packages/app/src/extensions/credentials.test.ts) exercise cold reads without loading an owner ([#714](https://github.com/svarness/svarness/issues/714)). | [Runtime registrations](../packages/app/src/extensions/registered/redactions.test.ts) expire with their owner.                             |
| Agents                   | [Delegation tests](../extensions/agents/src/delegation.test.ts) check `/agent-tree` spawn call and task rows with a supplied session mask ([#821](https://github.com/svarness/svarness/issues/821)).                                                     | [Without a session](../extensions/agents/src/extension.ts) the fallback helper matches patterns only. No guarantee for other extensions.   |
| Exports and evals        | The sample omits free text. [Eval tests](../packages/eval/src/observed.test.ts) check a synthetic credential file ([#445](https://github.com/svarness/svarness/issues/445)).                                                                             | The [eval redactor](../packages/eval/src/observe.ts) reads model secrets; do not assume host extension coverage or share raw exports.      |

Masking is not an outbound filter.
[Tool hooks](../packages/model/src/tools/dispatch.ts) can see
arguments and results. Tools can send data themselves. The
[model loop](../packages/model/src/protocol.ts) can send prompts, file
data and tool results in requests even when the logged copy is masked.
[Large results](../packages/model/src/tools/result.ts) can also be
captured as context. No network traffic or third-party retention was
tested.

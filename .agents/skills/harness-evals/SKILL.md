---
name: harness-evals
# prettier-ignore
description: Use when improving the svarness harness from traces and evals, to pick a change from evidence, make it one PR, and adopt it only when the eval comparison supports it.
---

# Improving the harness from traces and evals

The model stays fixed; the harness around it changes. A change is kept
when repeated eval runs show it helps. The method is from Joel
Niklaus, "Don't Train the Model, Evolve the Harness"
(<https://huggingface.co/spaces/joelniklaus/harness-optimization>).
Run [developer benchmarks](../../../tools/benchmarks/src/cli.ts) with
`pnpm run eval`. See
[eval traces](../../../docs/observability.md#eval-runs). Baselines and
results go as comments on epic #148.

## The loop

1. **Evidence.** Read failed eval runs (`eval-results/*.json`, then
   the run's `session_id` in the trace view or the `events` table) and
   failing tool calls from real sessions (`/observability`, the tools
   page's recent failures). Look at what the model actually did before
   blaming it: a failed check can be a faulty check.
2. **One cause.** Pick the most common failure pattern with a cause in
   the harness. Say how many runs or calls show it.
3. **One change per PR**, aimed at that cause, in this order of
   preference:
   - a deterministic step or check after the turn (that work's largest
     gain was delivering the file where the reader looks);
   - a tool's behaviour, argument handling or error message;
   - a tool description;
   - prompt wording last: gains there often do not carry to another
     model.
4. **Measure.** The user runs the baseline on `main` and the candidate
   on the PR branch with the same models, cases and attempts (paid;
   ask first), then `pnpm run eval compare`. Adopt when no model got
   worse and one got better or cost fell. A gain on one model only is
   a per-model setting or is dropped.

[`pnpm run eval improve`](../../../tools/benchmarks/src/improve/command.ts)
uses the
[automated gate](../../../tools/benchmarks/src/improve/gate.ts).

## Judgment

- Iterate on the cheap model; confirm on the strong one before
  adopting.
- If every model passes nearly every case, the cases cannot show a
  gain: add harder cases before changing the harness (#226).
- Tune on the default suite. Confirm on
  `--cases tools/benchmarks/cases/held-out` before adopting a change.
- A case's checks must accept every correct answer. Read the traces of
  a case that fails on all attempts of one model before trusting it.
- Real-session traces are the user's data: read them locally,
  summarise patterns in PRs, never quote secrets or private content.

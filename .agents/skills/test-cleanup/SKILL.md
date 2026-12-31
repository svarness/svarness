---
name: test-cleanup
# prettier-ignore
description: Use when simplifying svarness tests, removing duplicate setup or replacing implementation checks with behavioural coverage.
---

# Simplify tests without losing coverage

Aim for less code to maintain, not fewer tests. For each case, name
one bug it would catch. If two cases catch different bugs, keep both
outcomes visible even when they share every setup step.

## Pick one behaviour

Read the production path and its tests across package and app
boundaries. Run the relevant tests before editing. Look for repeated
setup, tests that recreate an implementation, and long scenarios
replayed just to reach the same state.

## Decide what to share

- Prefer the observable result: press a key and read the OpenTUI
  frame, reopen settings from in-memory SQLite, read the changed file,
  or inspect the request sent to a test provider. Keep external calls
  offline.
- Keep focused tests for complex logic, permissions, persistence,
  failure and cancellation. Check what must _not_ happen too.
- Share setup up to the point where behaviour differs.
- Combine successive observations of one interaction. Use `test.each`
  when only inputs and expected results change. Keep separate tests if
  combining them would make one case depend on another's state.
- Reuse the nearest fixture. Give each test fresh state and cleanup
  that runs on failure. Wait for a frame, event or controlled promise
  instead of sleeping. Avoid helpers that hide the action or repeat
  the logic under test.

## Verify the change

Rerun the same tests. Review removed assertions against the bugs they
caught. If a replacement is uncertain, use the opt-in `test:mutation`
command in `README.md` on the relevant production lines and tests. For
a surviving mutation, identify an observable difference before adding
an assertion. A score alone does not justify a test.

Rerun the boundary check. Report what coverage changed and net lines
removed, including new fixtures.

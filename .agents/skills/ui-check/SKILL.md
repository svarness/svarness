---
name: ui-check
# prettier-ignore
description: Use when building or changing the terminal UI, observability dashboard, website pages or reels.
---

# Checking UI in the terminal, dashboard and reels

Check the affected UI running. Tests and `pnpm run check` cannot see a
dead click target or an overlapping box. Say what you could not check.

## Terminal

Use `pnpm run start --demo` or OpenTUI test renders at narrow and wide
widths (`apps/terminal/src/demo-tour.test.ts`).

- Follow the [style guide](../../../docs/style-guide.md) for colour,
  frames, separators and folding.
- Build terminal UI with `Box`, `Text` and `Span` from
  `get_primitives()`. Import them from `apps/terminal/src/primitives/`
  in components rendered without that context, such as
  `header.svelte`. Raw OpenTUI tags remain only where a component
  needs an event, handle or option the primitives do not expose.
- [`packages/ui/src/folds.ts`](../../../packages/ui/src/folds.ts)
  lists how each transcript item folds. `ActivityRow` applies it.
- Chevrons expand, pin controls act, links open and paths resolve.
- Markdown renders without stray markers in headers, thinking or tool
  output. Tables and borders survive wrapping. Long output clears the
  scrollbar; scrolling up pauses following and offers a way back.
- Actions have a key or command and a visible hint. Check for clashes
  with the key handler in `apps/terminal/src/app.svelte` and the
  OpenTUI textarea bindings.
- Check the demo tour (`packages/app/src/demo/`) and the relevant
  docs.

## Observability dashboard

Open `/observability` in a new tab and close it afterwards, or run
`pnpm --filter svarness run test:browser`. Check the affected reports
or trace, including keyboard controls and live updates. The dashboard
reads the log; it does not operate the session. Use native HTML and
verify each button's `aria-keyshortcuts` matches the key that works.

If both interfaces show a figure, compare it for the same recorded
input. Check the underlying contract or calculation, not identical
phrasing or layout (`.agents/skills/one-source/SKILL.md`).

## Website pages

- Follow the [site guide](../../../apps/site/README.md#site-ui). Reuse
  the local shadcn-svelte primitives in
  `apps/site/src/lib/components/ui/` for interactive controls. Use
  existing copy controls, icons, theme tokens and navigation patterns.
  Keep semantic links for navigation and preserve file downloads.
- Keep content with its owner. For example, the
  [security index](../../../security/README.md) supplies the page and
  outline; the
  [release index](../../../apps/site/src/lib/server/inventories.ts)
  reads reports from GitHub Releases. Check link rewriting, section
  anchors, metadata, palette, sitemap and machine-readable links when
  relevant.
- Run `pnpm --filter @svarness/site run check`,
  `pnpm --filter @svarness/site run test` and `pnpm run site:build`.
  Start a fresh `pnpm run site:preview` for the built assets. Check
  desktop and narrow mobile widths, keyboard use, focus, wrapping,
  themes, copy results and downloads as applicable. Verify downloaded
  bytes, not just link labels. Check the browser for failed requests.
  Use [site-deploy](../site-deploy/SKILL.md) after merge.

## Website reels

If a change affects a recorded scene, see `apps/reels/README.md` for
capture and playback. Check the wide and tall layouts, theme changes,
pause, replay and reduced motion on the site.

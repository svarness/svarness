---
name: site-deploy
# prettier-ignore
description: Use when checking a svarness.com deployment or reconnecting Cloudflare Workers Builds after a repository change.
---

# Verify a Cloudflare deployment

1. Find the merged commit and the Workers Builds check for that SHA. A
   green GitHub CI job does not prove the site deployed. If the check
   is missing, inspect Workers & Pages → svarness → Settings → Builds
   and the organisation’s GitHub App installation.
2. Before an authorised reconnect, record production and preview
   branch settings, commands, root, watch paths, cache, token
   selection, hooks and variable names privately. Do not copy secret
   values. Compare
   [deployment notes](../../../apps/site/README.md#deploy) and
   [Worker configuration](../../../wrangler.jsonc) with the live
   state.
3. Confirm the correct organisation and selected repository are
   available before disconnecting. Restore the intended settings on
   both tabs. Reload and compare each field, including whether preview
   builds are enabled. Report any differences rather than assuming the
   provider preserved them.
4. Verify the next real merge, not a throwaway commit. Match the
   successful build SHA to the intended production revision. Fetch the
   [live site](https://svarness.com/) signed out and check changed
   links and content. Check the
   [catalogue](https://svarness.com/api/extensions) separately from
   static assets. For
   [inventory downloads](https://svarness.com/security/inventory),
   match the links to GitHub Release assets and compare downloads with
   the verified reports byte for byte. Check `/api/inventories` after
   the hourly refresh. A release upload does not deploy the site.

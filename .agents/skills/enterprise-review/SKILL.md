---
name: enterprise-review
# prettier-ignore
description: Use when preparing enterprise security evidence, a workstation pilot or a v1 readiness decision for svarness.
---

# Make the review reproducible

1. Identify the decision the reviewer needs to make. A security
   questionnaire or successful pilot is not a SOC 2 report. Record the
   product version and archive integrity separately from the evidence
   revision, platform, provider configuration and extensions.
2. Use the [review index](../../../security/README.md) as the source
   for the site. Check it against the implementation and tested
   versions. Separate the CLI, local dashboard, hosted catalogue and
   optional services. Distinguish maintainer, operator and provider
   responsibilities. Cite evidence or mark the answer unverified.
3. Start in a disposable profile with synthetic data and no
   extensions. Trace a file read through the
   [offline example](../../../security/data-flows.md#reproduce-the-offline-comparison).
   Check [trust boundaries](../../../security/threat-model.md),
   [storage and removal](../../../security/local-data.md) and
   [activity export](../../../security/activity.md). Verify both
   masking and useful output. A masked log is not an outbound filter.
4. Follow the [pilot](../../../security/pilot.md) for install,
   upgrade, rollback, removal and the opt-in tool decision example.
   Compare enabled, disabled and removed states. Defaults and hooks do
   not enforce workstation policy. Follow
   [harness design](../harness-design/SKILL.md) for proposed behaviour
   changes.
5. Give a different reviewer the published instructions and
   [verified artefacts](../release/SKILL.md#verify-publication).
   Request sanitised pass, fail or not verified results, with blockers
   and retests. Keep rehearsals distinct from independent acceptance.
6. For
   [v1 readiness](https://github.com/svarness/svarness/issues/890),
   check the enterprise epic, CLI and extension API compatibility
   commitments and independent pilot. Record a separate go or no-go
   decision for the candidate; do not infer a release from issue
   closure.

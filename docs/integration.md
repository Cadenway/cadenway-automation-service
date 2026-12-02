# Domain and integration

[Documentation index](README.md) · [Repository instructions](../AGENTS.md)

**Status:** This page records the target design from repository instructions and skills. Its behavior has not been verified as implemented in this snapshot.

The tables and rules on this page are **target domain behavior**, not proof of a running service or an approved API. Source: `cw-automation-domain` ([Claude](../.claude/skills/cw-automation-domain/SKILL.md), [Codex](../.codex/skills/cw-automation-domain/SKILL.md)). The linked mockup and guides remain the source for product details; confirm ambiguous values before implementation.

## What this service owns

"When… then…" rules.

**Data**: Rules and their execution log.

**API**: Rules (list, create, enable, delete), latest runs.

**Events emitted**: `automation.executed`.

**Events consumed**: `task.created`, `task.status-changed`.

**External systems**: None.

**Mockup screens**: The Automations dialog (general rules).

## Rules this service guards

- Triggers: task created, or status becomes X. Actions: assign, change priority, notify someone, add a comment.
- Actions go through task-service and notification-service APIs with the source `automation`; this service never writes their data.
- The dialog shows the 8 latest runs.
- One decision per execution (organization, rule, triggering event): once the monthly automation run allowance is used up, as reported by billing-service, an execution is skipped and never runs later. When Billing cannot answer, it runs.

## Notes

Built in this repository from the start: it never lives as a module of another service.

Decided: actions call the internal APIs of cadenway-task-service and cadenway-notification-service directly, with this service's own internal token (`aud` set to the called service) and the actor type `automation`. An event whose actor type is `automation` never triggers a rule, so a rule cannot loop on its own action.

Everything above comes from the [repositories document](https://claude.ai/artifact/BPinmYxoF3mbK8w9BMB43N) and the
[integration guide](https://claude.ai/artifact/CpJHVCiFfF9j3KbHQ2S1Et). If the mockup disagrees with this guide, update the guide and its source skill for both assistants.

## Engineering standards

These skills fix the engineering standards this service follows. They are target conventions, not proof of an implementation in this snapshot.

| Skill                                                                                                                                                | What it fixes                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cw-database-conventions` ([Claude](../.claude/skills/cw-database-conventions/SKILL.md), [Codex](../.codex/skills/cw-database-conventions/SKILL.md)) | Plural snake_case tables, `id` from `uuidv7()`, `organization_id` first in tenant indexes, `version`, `timestamptz` dates, `text` with `CHECK` for enumerations, forced row-level security, a pool of 5 connections, timeouts per role. |
| `cw-logging-and-tracing` ([Claude](../.claude/skills/cw-logging-and-tracing/SKILL.md), [Codex](../.codex/skills/cw-logging-and-tracing/SKILL.md))    | JSON logs with fixed fields and masking, W3C `traceparent` over HTTP and NATS, the ESM start-up flags, metrics per route and lag alerts, health and shutdown semantics.                                                                 |

## Contract and delivery sequence

The `cadenway-api-contracts` repository owns HTTP and event specifications. Consumers use published `@cadenway/contracts` packages and `@cadenway/nest-messaging`; do not redefine payloads or connect to another service's database. Change contracts first, then the producing service, followed by gateways and listeners, and finally the webapp. Planned event names on this page must be checked against the actual published specification before use.

## References

[Interactive mockup](https://claude.ai/artifact/KYRM7AnsYLiBLBLKy8i4HE), [integration guide](https://claude.ai/artifact/CpJHVCiFfF9j3KbHQ2S1Et), and [repositories and packages](https://claude.ai/artifact/BPinmYxoF3mbK8w9BMB43N). Use [AGENTS.md](../AGENTS.md) as the local source for ownership and hard limits.

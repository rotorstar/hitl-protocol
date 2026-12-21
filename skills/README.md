# Skill for agents

[`SKILL.md`](../SKILL.md) in the root of the repository teaches an agent HITL Protocol v0.9. It follows the [Agent Skills format](https://agentskills.io/specification) and stays short; the two guides are loaded only when they are needed.

| File | For |
|---|---|
| [`SKILL.md`](../SKILL.md) | Rules for both roles |
| [`references/agent-integration.md`](references/agent-integration.md) | Agents that handle reviews |
| [`references/service-integration.md`](references/service-integration.md) | Services that create reviews |

The raw file is also available at <https://rotorstar.github.io/hitl-protocol/SKILL.md>.

## Publish a new version

The skill on ClawHub is published by hand. Its version follows the version in the front matter of `SKILL.md`:

```bash
clawhub skill publish . --slug hitl-protocol --name "HITL Protocol" --version 0.9.0
```

To announce reviews of your own service, add `metadata.hitl` to your skill as described in [section 12 of the specification](../spec/v0.9/hitl-protocol.md#12-skillmd-extension).

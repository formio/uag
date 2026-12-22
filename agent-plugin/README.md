# Form.io UAG extension — `@formio/ai-uag`

Agentic forms with the [Form.io Universal Agent Gateway (UAG)](https://github.com/formio/uag) 2.0, as an extension of the Form.io agentic coding toolset ([`formio/ai`](https://github.com/formio/ai)). It ships one skill, `formio-uag`, which tags and configures your forms for agents, designs their tasks, deploys the UAG and its model engines, and wires your application to it: conversation forms over MCP, a chat widget, forms that fill themselves in from a description, document extraction with the AI Document component, and agents that work on every submission.

The extension is installed separately from the core library so that projects that never use the UAG do not carry its skill. When it is not installed, the core library's `formio-extensions` skill recognizes a UAG request and tells you how to install it. [How Form.io extensions work](https://github.com/formio/ai/tree/main/plugins#readme) explains the pattern.

## Requirements

- **The Form.io core library, `formio/ai` 1.2.0 or later.** The extension uses the core library's Form.io MCP server and its skills (`formio-form-builder` writes forms, `formio-mcp-setup` connects the server). Versions before 1.2.0 bundle their own copy of `formio-uag`, so the two would be installed side by side.
- **Claude Code 2.1.319 or later**, for a Claude Code plugin install to install the core plugin automatically as a dependency.

## Install

| Client | Install |
| --- | --- |
| Claude Code | `/plugin install formio-ai-uag@formio` — from the `formio` marketplace (`/plugin marketplace add https://github.com/formio/ai.git`). Installs the `formio-ai` core plugin with it. |
| Claude Code, from `formio/uag` | `/plugin marketplace add https://github.com/formio/ai.git`, then `/plugin marketplace add https://github.com/formio/uag.git` and `/plugin install formio-ai-uag@formio-uag`. The core plugin comes from the `formio` marketplace, and Claude Code does not add it for you: without it the install stops with `Dependency "formio-ai@formio" (required by formio-ai-uag@formio-uag) not found`. Use this route or the one above, not both: each installs its own copy of the skill. |
| Codex | `codex plugin add formio-ai-uag@formio`, after `codex plugin marketplace add formio/ai` and `codex plugin add formio-ai@formio`. |
| GitHub Copilot CLI | `copilot plugin install formio-ai-uag@formio`, after `copilot plugin marketplace add formio/ai` and `copilot plugin install formio-ai@formio`. |
| Cursor, VS Code, Kiro | Follow that client's section of the [`formio/ai` install steps](https://github.com/formio/ai#option-2-agent-plugin-installation) for `formio-ai`, then add `formio-ai-uag` the same way. |
| Any skills-capable agent | `npx skills add formio/uag`, beside `npx skills add formio/ai` for the core library. |

The skill checks that the core library is present before it does anything that needs it, and tells you how to install it if it is not.

## Examples

Each prompt builds a feature shown in the [live demos](https://formio.github.io/uag/examples) on the UAG's site. The UAG's own documentation is at [formio.github.io/uag/developers](https://formio.github.io/uag/developers).

- [A claim wizard that fills itself in](./examples/claim-formflow.md) — Agent Input decides the wizard's pages and prefills them; the server re-decides before the save.
- [Two agents that review every application](./examples/admissions-workflow.md) — chained "Agent: Run task" actions with an agent role and owned fields.
- [A chat that files service requests](./examples/service-chat.md) — the chat widget on a public form, on Form.io Open Source with no license.

## Source

The extension is developed in [`formio/ai`](https://github.com/formio/ai/tree/main/plugins/formio-ai-uag), where it is tested with the rest of the library, and published to npm as `@formio/ai-uag`. The copy in `formio/uag`'s `agent-plugin/` directory is synced from each published version; change it in `formio/ai`.

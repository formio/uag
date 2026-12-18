# @formio/ai-uag

## 1.0.1

### Patch Changes

- 6d53176: The source moved within the `formio/ai` repository: the core plugin is now at `plugins/formio-ai/` and the UAG extension at `plugins/formio-ai-uag/`, side by side, with a Cursor marketplace (`.cursor-plugin/marketplace.json`) beside the Claude Code one. Package names, plugin names, skills and the MCP server are unchanged. Links into the old `plugin/` and `extensions/uag/` paths on GitHub no longer resolve; `@formio/ai-uag`'s `homepage` and `repository.directory` point at `plugins/formio-ai-uag/`.

## 1.0.0

### Major Changes

- 140631f: First release of the Form.io UAG extension: the `formio-uag` skill for agentic forms with the Form.io Universal Agent Gateway (UAG) 2.0, installed beside the `@formio/ai` core library (1.2.0 or later) rather than bundled in it. Install it with `npx skills add formio/uag`, or in Claude Code with `/plugin install formio-ai-uag@formio`, which installs the core plugin with it. The skill checks that the core library is present before any step that needs it, and names the core install when it is not. It ships with the UAG example prompts: a claim wizard that fills itself in, two agents that review every application, and a chat that files service requests.

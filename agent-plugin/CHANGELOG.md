# @formio/ai-uag

## 1.0.0

### Major Changes

- 140631f: First release of the Form.io UAG extension: the `formio-uag` skill for agentic forms with the Form.io Universal Agent Gateway (UAG) 2.0, installed beside the `@formio/ai` core library (1.2.0 or later) rather than bundled in it. Install it with `npx skills add formio/uag`, or in Claude Code with `/plugin install formio-ai-uag@formio`, which installs the core plugin with it. The skill checks that the core library is present before any step that needs it, and names the core install when it is not. It ships with the UAG example prompts: a claim wizard that fills itself in, two agents that review every application, and a chat that files service requests.

# Project skills

Third-party agent skills, copied here so that cloud sessions can use them. They are not part of StreamWindows. Each keeps its own license.

| Skill | Source | License |
| --- | --- | --- |
| `100x` and `100x-*`, `unslop-text` | [DeadInternetStudios/100x-engineer-skill](https://github.com/DeadInternetStudios/100x-engineer-skill) | MIT, see `100x/LICENSE` and `100x/NOTICE.md` |
| `find-docs` (Context7) | [upstash/context7](https://github.com/upstash/context7) | MIT |
| `codebase-design`, `improve-codebase-architecture`, `tdd` | [mattpocock/skills](https://github.com/mattpocock/skills) | MIT |
| `security-best-practices` | [openai/skills](https://github.com/openai/skills) | Apache 2.0 |
| `frontend-design` | [anthropics/skills](https://github.com/anthropics/skills) | Apache 2.0 |
| `vercel-react-best-practices` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | MIT |
| `electron` | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser) | Apache 2.0 |

Changes from the sources: `find-docs` and `electron` have an added paragraph on finding their command line tools, `improve-codebase-architecture` can be started by the agent, and most skills have added or changed `agents/openai.yaml` settings for Codex.

The `100x` skills need the `100x` command, `electron` needs `agent-browser`, and `find-docs` needs `ctx7` or `npx`. None of these are installed by this folder.

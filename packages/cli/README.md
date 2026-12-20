# @open-meaning/cli

`openmeaning`: draft an [OpenMeaning](https://github.com/EnterpriseX-Platform/OpenMeaning) ontology from your database with any
OpenAI-compatible model, check every claim against the data with read-only queries, keep it as YAML in git, and serve
it to AI agents over MCP.

```bash
npm install -g @open-meaning/cli better-sqlite3    # better-sqlite3 only for SQLite files
openmeaning draft ontology --db postgres://reader@host/db --model <model> --languages en,th
openmeaning check ontology --db postgres://reader@host/db
openmeaning mcp ontology --db postgres://reader@host/db
```

Connect as a database user that can only read. Full documentation:
[github.com/EnterpriseX-Platform/OpenMeaning](https://github.com/EnterpriseX-Platform/OpenMeaning). Apache-2.0.

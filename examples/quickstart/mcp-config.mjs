// Print an MCP server config with absolute paths, ready to paste into Claude Desktop or Cursor.
//
//   node examples/quickstart/mcp-config.mjs            from a clone: runs the built CLI with this Node
//   node examples/quickstart/mcp-config.mjs --npx      once @open-meaning/cli is on npm
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const ontology = path.join(here, "ontology");
const db = path.join(here, "sales.db");
const server = process.argv.includes("--npx")
  ? { command: "npx", args: ["-y", "@open-meaning/cli", "mcp", ontology, "--db", db] }
  : { command: process.execPath, args: [path.join(root, "packages", "cli", "dist", "index.js"), "mcp", ontology, "--db", db] };
// JSON.stringify escapes the backslashes of a Windows path, which is what the config file needs.
console.log(JSON.stringify({ mcpServers: { "openmeaning-sales": server } }, null, 2));

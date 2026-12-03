// Runs the built functions locally (same code Vercel runs): node scripts/dev-server.mjs
// Needs `pnpm --filter @ballastline/api build` first. Reads the same env vars as the deployment.
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const api = join(dirname(fileURLToPath(import.meta.url)), "..", "api");
const port = Number(process.env.PORT ?? 3001);

createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  const name = path === "/mcp" ? "mcp" : path.replace(/^\/api\//, "");
  try {
    const handler = require(join(api, `${name}.js`));
    handler(req, res);
  } catch (e) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found", detail: String(e) }));
  }
}).listen(port, () => console.log(`api on http://localhost:${port}`));

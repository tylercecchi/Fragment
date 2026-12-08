import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";

// Installed (npx fragment), the launcher sets FRAGMENT_CLIENT_DIR and nothing is read from wherever the
// person happens to run it: no .env from their folder. From source, a .env in the repo still works.
const clientDir = process.env.FRAGMENT_CLIENT_DIR;
if (!clientDir) {
  try {
    process.loadEnvFile();
  } catch {
    // No .env file. Credentials may come from the shell or an `ant auth login` profile.
  }
}

const { app } = await import("./app.js");
const { closeBrowser } = await import("./screenshot.js");

const port = Number(process.env.FRAGMENT_PORT ?? 8787);
serve({ fetch: clientDir ? withClient(app, clientDir).fetch : app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(clientDir ? `Fragment is running at http://127.0.0.1:${port}` : `Fragment server on http://127.0.0.1:${port}. Open http://127.0.0.1:5173`);
});

/** Installed: one server for both the API and the built interface. Anything that isn't a file is the app. */
function withClient(api: { fetch: (req: Request) => Response | Promise<Response> }, dir: string) {
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png",
    ".woff2": "font/woff2", ".woff": "font/woff", ".ico": "image/x-icon", ".json": "application/json",
  };
  const root = path.resolve(dir);
  const site = new Hono();
  site.all("/api/*", (c) => api.fetch(c.req.raw));
  site.get("*", (c) => {
    const wanted = path.resolve(root, "." + decodeURIComponent(new URL(c.req.url).pathname));
    const file = wanted.startsWith(root + path.sep) && fs.existsSync(wanted) && fs.statSync(wanted).isFile() ? wanted : path.join(root, "index.html");
    const cache = file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache";
    return new Response(fs.readFileSync(file), { headers: { "content-type": types[path.extname(file)] ?? "application/octet-stream", "cache-control": cache } });
  });
  return site;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void closeBrowser().finally(() => process.exit(0));
  });
}

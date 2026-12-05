/**
 * Static file server for the exported dashboard, behaving like the nginx container rather than like `serve`.
 *
 * `serve` sends `Content-Disposition: inline; filename="<path basename>"` for media, which **overrides** an anchor's
 * `download` attribute. nginx on 8769 sends no such header, so a download that is named correctly in production gets
 * the wrong filename under `serve`. Two `creator-preview` cases failed for exactly that reason while the application was
 * correct — a harness that disagrees with production about response headers produces failures that point at the wrong
 * thing.
 *
 * This server serves the same `out/` directory with nginx's header behaviour:
 *   - no `Content-Disposition` anywhere, so `download` attributes decide filenames
 *   - `trailingSlash` routing: a directory resolves to its `index.html`
 *   - `.mp4` and `.jpg` served with their real content types
 *   - a missing path returns the export's 404 page rather than a directory listing
 *
 * Usage: node scripts/preview-server.mjs [--port 3101] [--dir out]
 */
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const PORT = Number(arg("port", process.env.PORT ?? "3101"));
const ROOT = arg("dir", "out");
const HOST = arg("host", "127.0.0.1");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
};

/** Resolve a request path to a file inside the export, following Next's `trailingSlash` rules. */
function resolve(urlPath) {
  // Strip the query and decode, then normalise so `..` cannot escape the export directory.
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const rel = normalize(clean).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  const candidates = [];
  if (rel && rel !== ".") {
    candidates.push(join(ROOT, rel));
    candidates.push(join(ROOT, rel, "index.html"));
    if (!extname(rel)) candidates.push(join(ROOT, `${rel}.html`));
  }
  candidates.push(join(ROOT, "index.html"));
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const server = createServer((req, res) => {
  const file = resolve(req.url ?? "/");
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  const size = statSync(file).size;
  const headers = { "Content-Type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "Content-Length": size };
  // Deliberately NO Content-Disposition: nginx does not send one, and sending it changes download filenames.
  // Range support keeps video seeking working the way it does in the container.
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start <= end && start < size) {
        res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1, "Accept-Ranges": "bytes" });
        createReadStream(file, { start, end }).pipe(res);
        return;
      }
    }
  }
  res.writeHead(200, { ...headers, "Accept-Ranges": "bytes" });
  createReadStream(file).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`preview ${ROOT} on http://${HOST}:${PORT} (nginx-like: no Content-Disposition)`);
});

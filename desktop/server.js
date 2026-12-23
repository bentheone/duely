// Serves the bundled Duely web app on 127.0.0.1 only. A fixed http://localhost origin lets Google
// sign-in and the Duely API accept the desktop app like the web app, and the two headers turn on
// cross-origin isolation, which the on-device database (SQLite in WebAssembly) needs.
const http = require('http');
const fs = require('fs');
const path = require('path');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function resolveFile(root, urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  const file = path.normalize(path.join(root, p));
  if (!file.startsWith(root + path.sep) && file !== root) return null; // no escaping the web folder
  if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  if (fs.existsSync(file + '.html')) return file + '.html'; // expo-router static routes
  return path.join(root, 'index.html'); // single-page app fallback
}

// Shown in the browser after Google sign-in, while the app window finishes signing in.
const SIGNED_IN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Duely</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 -apple-system,system-ui,sans-serif;background:#fff;color:#111317}
@media (prefers-color-scheme:dark){body{background:#0e0f12;color:#f3f4f6}}main{text-align:center;padding:24px}h1{font-size:24px;margin:0 0 8px}p{margin:0;opacity:.7}</style>
</head><body><main><h1>Back to Duely</h1><p>Sign-in continues in the Duely app. You can close this tab.</p></main></body></html>`;

// The desktop app sends this header on its own requests, so the server can tell the app window
// apart from the browser that Google sends back to after sign-in.
const APP_HEADER = 'x-duely-desktop';

function startServer(root, port, { onOAuthCallback } = {}) {
  root = path.resolve(root);
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    // Google sign-in happens in the user's browser (Google blocks it inside apps). When Google
    // sends the browser back here, hand the result to the app window and show a short page.
    const url = new URL(req.url || '/', 'http://localhost');
    if (onOAuthCallback && url.pathname === '/oauth-callback' && !req.headers[APP_HEADER]) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.end(SIGNED_IN_PAGE);
      onOAuthCallback(url.search);
      return;
    }
    const file = resolveFile(root, req.url || '/');
    if (!file) {
      res.writeHead(400).end();
      return;
    }
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { startServer, resolveFile, APP_HEADER };

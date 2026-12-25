// node serve.mjs [port]: serves this directory with the headers that give performance.now() its full resolution.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = import.meta.dirname;
const port = Number(process.argv[2] ?? 8123);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.txt': 'text/plain', '.css': 'text/css' };
createServer(async (request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  const file = path.join(root, name.endsWith('/') ? `${name}index.html` : name);
  const headers = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  };
  try {
    if (!file.startsWith(root)) throw new Error('outside');
    const body = await readFile(file);
    response.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    response.end(body);
  } catch {
    response.writeHead(404, headers);
    response.end('not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/?api=webgpu`));

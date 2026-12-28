// node run.mjs <checkout with node_modules> [page and query] [port] : runs a page without a window and prints its report.
//   "api=webgpu" is index.html, "times.html?api=webgpu" the other page
//   CDP_URL=http://127.0.0.1:9222   use a Chrome that is already running (with a real GPU)
//   CHROME=<executable>  CHROME_ARGS="--flag --flag"   start one
import { createRequire } from 'node:module';
import path from 'node:path';

const [tree, address = 'api=webgl', port = '8123'] = process.argv.slice(2);
const { chromium } = createRequire(path.resolve(tree, 'package.json'))('playwright');
const { CDP_URL, CHROME, CHROME_ARGS = '--enable-unsafe-webgpu --enable-gpu --ignore-gpu-blocklist' } = process.env;
const browser = CDP_URL
  ? await chromium.connectOverCDP(CDP_URL)
  : await chromium.launch({ executablePath: CHROME, args: CHROME_ARGS.split(' ').filter(Boolean) });
const page = await (browser.contexts()[0] ?? (await browser.newContext())).newPage();
page.on('pageerror', (error) => console.error('page error', error.message));
await page.goto(`http://localhost:${port}/${address.includes('?') ? '' : '?'}${address}`);
await page.waitForFunction(() => document.title === 'done', null, { timeout: 3600000, polling: 1000 });
console.log(await page.inputValue('#report'));
await page.close();
await browser.close();

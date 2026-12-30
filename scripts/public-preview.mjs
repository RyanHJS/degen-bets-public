import {createServer} from 'node:http';
import {mkdir, readFile, readdir, rename, writeFile, link, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, extname, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import board from '../board/data/games.json' with {type: 'json'};
import seed from '../board/data/history.json' with {type: 'json'};
import {createApi, fetchUpstream} from '../netlify/public-api.mjs';

const root = fileURLToPath(new URL('../board', import.meta.url));
const store = resolve(process.env.DEGEN_PREVIEW_STORE ?? join(tmpdir(), 'degen-bets-preview'));
await mkdir(store, {recursive: true});
const read = async key => {
  try { return JSON.parse(await readFile(join(store, encodeURIComponent(key)), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
};
async function save(key, value, isNew) {
  const target = join(store, encodeURIComponent(key));
  const temporary = join(store, '.' + randomUUID());
  await writeFile(temporary, JSON.stringify(value), {flag: 'wx'});
  if (!isNew) return rename(temporary, target);
  try { await link(temporary, target); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { await unlink(temporary); }
}
const api = createApi({board, seed, fetchUpstream, read,
  write: (key, value) => save(key, value, false),
  add: (key, value) => save(key, value, true),
  list: async prefix => (await readdir(store)).filter(key => !key.startsWith('.'))
    .map(decodeURIComponent).filter(key => key.startsWith(prefix)),
});
const types = {'.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.json': 'application/json',
  '.ipynb': 'application/x-ipynb+json', '.zip': 'application/zip'};
const port = Number(process.env.PORT ?? 8785);
const origin = 'http://127.0.0.1:' + port;
createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname.startsWith('/api/')) {
      const result = await api(new Request(url, {method: request.method}));
      response.writeHead(result.status, Object.fromEntries(result.headers));
      return response.end(await result.text());
    }
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405).end();
    const path = decodeURIComponent(url.pathname);
    const file = resolve(root, '.' + path + (path.endsWith('/') ? 'index.html' : ''));
    if (!file.startsWith(root + sep) || !Object.hasOwn(types, extname(file))) return response.writeHead(404).end();
    const data = await readFile(file);
    response.writeHead(200, {'content-type': types[extname(file)], 'content-length': data.length});
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
  }
}).listen(port, '127.0.0.1', () => console.log(origin));

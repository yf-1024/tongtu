// 接收页面用 fetch 发来的截图并写成 png：node scripts/shot-receiver.mjs <输出目录> [端口]
// 页面侧：fetch('http://localhost:5199/名称.png', { method: 'POST', body: tongtu.screenshot({ maxWidth: 1000 }) })
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const dir = process.argv[2];
const port = Number(process.argv[3] ?? 5199);
if (!dir) throw new Error('用法：node scripts/shot-receiver.mjs <输出目录> [端口]');
mkdirSync(dir, { recursive: true });

createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method !== 'POST') return void res.writeHead(204).end();
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const file = join(dir, basename(new URL(req.url, 'http://x').pathname) || 'shot.png');
    writeFileSync(file, Buffer.from(body.replace(/^data:image\/png;base64,/, ''), 'base64'));
    console.log('已写入', file);
    res.writeHead(200).end('ok');
  });
}).listen(port, '127.0.0.1');

// 接收页面用 fetch 发来的截图并写成 png：node scripts/shot-receiver.mjs <输出目录> [端口]
// 不传端口时由系统分配空闲端口，并打印“监听端口 N”；页面脚本按打印出的端口发：
//   fetch('http://localhost:N/名称.png', { method: 'POST', body: tongtu.screenshot({ maxWidth: 1000 }) })
// 传了端口但已被占用时直接报错退出，不会写进别人的目录。响应正文是写入的文件路径。
import { createServer } from 'node:http';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, join, resolve } from 'node:path';

const PORT_FILE = fileURLToPath(new URL('../.shot-receiver.json', import.meta.url));
const dir = process.argv[2] && resolve(process.argv[2]);
const port = Number(process.argv[3] ?? 0);
if (!dir) throw new Error('用法：node scripts/shot-receiver.mjs <输出目录> [端口]');
mkdirSync(dir, { recursive: true });

const server = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method !== 'POST') return void res.writeHead(204).end();
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const file = join(dir, basename(decodeURIComponent(new URL(req.url, 'http://x').pathname)) || 'shot.png');
    writeFileSync(file, Buffer.from(body.replace(/^data:image\/png;base64,/, ''), 'base64'));
    console.log('已写入', file);
    res.writeHead(200).end(file);
  });
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `端口 ${port} 已被占用，换一个端口或不传端口` : e);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  // 开发服务器的 /__shot-receiver（vite.config.ts）读这个文件，tongtu.saveShot 据此找到端口，不必在脚本里写端口
  writeFileSync(PORT_FILE, JSON.stringify({ port: server.address().port }));
  const cleanup = () => rmSync(PORT_FILE, { force: true });
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  console.log(`监听端口 ${server.address().port}，输出目录 ${dir}`);
});

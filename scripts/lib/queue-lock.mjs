// 整台机器共用的排队锁，供 scripts/test-queue.mjs 使用。
//
// 锁是一个本机套接字：POSIX 上是 /tmp 里的 Unix 域套接字（不用 os.tmpdir()：不同会话的 TMPDIR 可能不同，
// 排不到同一个队里），Windows 上是命名管道。持有者监听它，排队者连上去等连接关闭，不轮询。
// 持有者退出（包括被 kill -9）时连接随之关闭：命名管道随进程消失；Unix 域套接字的文件会残留，
// 连接被拒说明持有者已不在，删掉文件后重新抢。
import net from 'node:net';
import fs from 'node:fs';

const WINDOWS = process.platform === 'win32';
const LOCK_PATH = process.env.TONGTU_TEST_QUEUE_LOCK
  || (WINDOWS ? '\\\\?\\pipe\\tongtu-test-queue' : `/tmp/tongtu-test-queue-${process.getuid?.() ?? 0}.sock`);


/** 连接被拒后隔多久再确认一次持有者已不在 */
const STALE_RECHECK_MS = 200;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 试着成为持有者：成功返回 server，锁已被占返回 null */
function tryListen(holderInfo) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      // 排队者只读这一行用来打印，然后等连接关闭；连接保持到本进程退出
      socket.on('error', () => {});
      socket.write(`${JSON.stringify(holderInfo)}\n`);
    });
    // 几个排队者同时 listen 同一路径时，macOS 上后到的除了 EADDRINUSE 还可能报 EEXIST，两者都说明锁已被占
    server.once('error', (err) => (err.code === 'EADDRINUSE' || err.code === 'EEXIST' ? resolve(null) : reject(err)));
    server.listen(LOCK_PATH, () => resolve(server));
  });
}

function socketFileId() {
  try {
    const st = fs.lstatSync(LOCK_PATH);
    return `${st.dev}:${st.ino}`;
  } catch {
    return null;
  }
}

/** 连上持有者，等它退出。返回 'released'（持有者结束）或 'stale'（没有进程在监听） */
function waitForHolder(onHolder) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    let buffer = '';
    let connected = false;
    const socket = net.connect(LOCK_PATH);
    socket.setEncoding('utf8');
    socket.on('connect', () => (connected = true));
    socket.on('data', (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end >= 0) {
        try {
          onHolder(JSON.parse(buffer.slice(0, end)));
        } catch {
          onHolder(null);
        }
        buffer = '';
      }
    });
    socket.on('error', (err) => {
      if (!connected && (err.code === 'ECONNREFUSED' || err.code === 'ENOENT')) done('stale');
    });
    socket.on('close', () => done('released'));
  });
}

/** 连一下锁，连接被拒（没有进程在监听）返回 true；连上了立即断开 */
function connectRefused() {
  return new Promise((resolve) => {
    const socket = net.connect(LOCK_PATH);
    socket.on('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', (err) => resolve(err.code === 'ECONNREFUSED' || err.code === 'ENOENT'));
  });
}

/** 排队拿锁，返回 server，关闭它即释放。holderInfo 展示给排队者：{ pid, cwd, command, since, limitS? } */
export async function acquire(holderInfo, startedText) {
  const waitStart = Date.now();
  let lastHolderPid = null;
  for (;;) {
    const server = await tryListen(holderInfo);
    if (server) {
      if (lastHolderPid !== null) {
        console.log(`[test-queue] 等了 ${((Date.now() - waitStart) / 1000).toFixed(1)} s，${startedText}`);
      }
      return server;
    }
    const idBefore = socketFileId();
    const result = await waitForHolder((holder) => {
      const pid = holder?.pid ?? -1;
      if (pid === lastHolderPid) return;
      lastHolderPid = pid;
      const limit = holder?.limitS ? `，时限 ${Math.round(holder.limitS / 60)} 分钟` : '';
      const detail = holder
        ? `${holder.cwd}（进程 ${holder.pid}，${holder.command}，已跑 ${Math.round((Date.now() - holder.since) / 1000)} s${limit}）`
        : '持有者信息读不出';
      console.log(`[test-queue] 等待别的检查结束：${detail}`);
    });
    if (lastHolderPid === null) lastHolderPid = -1;
    // 持有者 bind 建好文件到 listen 之间连接也会被拒，隔一会儿再确认一次，免得删掉刚拿到锁的持有者的文件。
    // 只删连接被拒时看到的那个文件：若别的排队者已删掉并重建，文件标识变了，不能删它的
    if (result === 'stale' && !WINDOWS && idBefore !== null) {
      await sleep(STALE_RECHECK_MS);
      if (socketFileId() === idBefore && (await connectRefused()) && socketFileId() === idBefore) {
        try {
          fs.unlinkSync(LOCK_PATH);
        } catch {}
      }
    }
    // 几个排队者同时醒来时错开抢锁
    await sleep(Math.random() * 200);
  }
}

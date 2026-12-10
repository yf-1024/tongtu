import './app/migrateStorageOnLoad';
import { App } from './app/App';
import { createDevApi, type DevApp } from './app/devApi';
import { markLoad } from './app/loadMarks';
import { runPerfAuto } from './app/perfAuto';

markLoad('脚本开始');

const viewport = document.getElementById('viewport');
const ui = document.getElementById('ui');
if (!viewport || !ui) throw new Error('index.html 缺少 #viewport 或 #ui');

const app = new App(viewport, ui);
app.start();

// 开发时方便在控制台里调试
if (import.meta.env.DEV) {
  const dev = createDevApi(app);
  (window as unknown as { tongtu: DevApp }).tongtu = Object.assign(app, dev);
  void runPerfAuto(app, dev, location.search);
}

// 热更新时先拆掉旧实例，否则会叠出两个画布和两套事件监听
import.meta.hot?.dispose(() => app.dispose());

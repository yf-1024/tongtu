// 测量检查点（scripts/measure.mjs 的 --checkpoint-save / --checkpoint-load，用法见 docs/testing.md"测量"）：
// 把模拟的完整可变状态存下来，之后用同样的车道图、配置、种子新建模拟，把状态写回去接着跑。只给脚本和测试用。
//
// 不为每个类手写序列化：引擎里的状态散在几十个类里，手写会漏，以后新加字段也会漏。这里通用地遍历对象图：
// 每个对象一个编号，共享引用记成编号（同一个数组被几个对象引用时读回来仍是同一个）；车道图、配置这类
// 由调用方重建的只读对象按名字记成外部对象，不存。读回时沿同一路径把数据原地写进新建模拟里对应的对象，
// 所以原型都保留；对不上的（数组扩容后换了一个）才新建。函数沿用新建模拟里同一位置的那个：引擎里的闭包
// （如感应信号的 rideWalk）只引用所在的对象，对象原地写回后仍然对；闭包自己的局部变量存不下来，引擎里不要把状态放在那里。
// 产物只含数、字符串、数组、类型化数组和普通对象，调用方用 v8.serialize 写文件。

/** 检查点格式版本：节点结构变了才加。 */
export const CHECKPOINT_FORMAT = 1;

/** 值：基本类型原样存；对象存成 { $: 节点编号 }。 */
type Value = number | string | boolean | null | undefined | bigint | { readonly $: number };

type StateNode =
  | { readonly k: 'ext'; readonly name: string }
  | { readonly k: 'fn'; readonly path: string }
  | { readonly k: 'ta'; readonly t: string; readonly data: ArrayBufferView }
  | { readonly k: 'arr'; readonly items: Value[] }
  | { readonly k: 'map'; readonly entries: [Value, Value][] }
  | { readonly k: 'set'; readonly items: Value[] }
  /** c：构造函数名，普通对象为 null。 */
  | { readonly k: 'obj'; readonly c: string | null; readonly f: Record<string, Value> };

export interface StateData {
  readonly nodes: StateNode[];
  readonly root: Value;
}

type Obj = Record<string, unknown>;

const isObject = (x: unknown): x is object => (typeof x === 'object' && x !== null) || typeof x === 'function';
const ctorName = (x: object): string | null => {
  const p = Object.getPrototypeOf(x) as { constructor?: { name: string } } | null;
  return p === null || p === Object.prototype ? null : (p.constructor?.name ?? '?');
};

/**
 * 深度优先遍历 root 能到达的对象，visit 在第一次遇到一个对象时调用（带第一次到达它的路径）。
 * externals 里的对象不往下走。存和读用同一个遍历，保证两边编号顺序一致。
 */
function walk(root: object, externals: ReadonlyMap<object, string>, visit: (x: object, path: string) => void): void {
  const seen = new Set<object>();
  // 路径只在遇到新对象时才拼：大场景有上百万个数，给每个数拼路径太慢
  const go = (x: unknown, path: () => string): void => {
    if (!isObject(x) || seen.has(x)) return;
    seen.add(x);
    const p = path();
    visit(x, p);
    if (externals.has(x) || typeof x === 'function' || ArrayBuffer.isView(x)) return;
    if (Array.isArray(x)) x.forEach((y, i) => go(y, () => `${p}[${i}]`));
    else if (x instanceof Map) for (const [k, v] of x) {
      go(k, () => `${p}.<key>`);
      go(v, () => `${p}.get(${isObject(k) ? '<对象>' : isObject(k) ? '<对象>' : String(k)})`);
    }
    else if (x instanceof Set) for (const v of x) go(v, () => `${p}.<item>`);
    else for (const k of Object.keys(x)) go((x as Obj)[k], () => `${p}.${k}`);
  };
  go(root, () => 'root');
}

/** 把 root 能到达的全部状态存成 StateData。externals：不存、读回时由调用方给出的对象及其名字。 */
export function captureState(root: object, externals: ReadonlyMap<object, string>): StateData {
  const ids = new Map<object, number>();
  const nodes: StateNode[] = [];
  // 两个类型化数组共用一块内存时分开存会丢掉共用关系，引擎里目前没有，遇到就报错而不是悄悄存错
  const buffers = new Map<ArrayBufferLike, string>();
  const value = (x: unknown): Value => {
    if (!isObject(x)) {
      if (typeof x === 'symbol') throw new Error('检查点存不了 symbol');
      return x as Value;
    }
    return { $: ids.get(x)! };
  };
  walk(root, externals, (x, path) => {
    ids.set(x, nodes.length);
    nodes.push(null as unknown as StateNode);
  });
  // 先编号再填节点：值里引用的对象都已有编号
  walk(root, externals, (x, path) => {
    const id = ids.get(x)!;
    const ext = externals.get(x);
    let n: StateNode;
    if (ext !== undefined) n = { k: 'ext', name: ext };
    else if (typeof x === 'function') n = { k: 'fn', path };
    else if (ArrayBuffer.isView(x)) {
      const other = buffers.get(x.buffer);
      if (other !== undefined) throw new Error(`检查点：${path} 与 ${other} 共用一块内存，分开存会丢掉共用关系`);
      buffers.set(x.buffer, path);
      if (x instanceof DataView) throw new Error(`检查点存不了 DataView（${path}）`);
      n = { k: 'ta', t: ctorName(x)!, data: (x as unknown as Uint8Array).slice() };
    } else if (Array.isArray(x)) n = { k: 'arr', items: Array.from(x, value) };
    else if (x instanceof Map) n = { k: 'map', entries: Array.from(x, ([k, v]) => [value(k), value(v)] as [Value, Value]) };
    else if (x instanceof Set) n = { k: 'set', items: Array.from(x, value) };
    else if (x instanceof ArrayBuffer || x instanceof WeakMap || x instanceof WeakSet || x instanceof Promise || x instanceof Date || x instanceof RegExp) {
      throw new Error(`检查点存不了 ${ctorName(x)}（${path}）`);
    } else {
      const f: Record<string, Value> = {};
      for (const k of Object.keys(x)) f[k] = value((x as Obj)[k]);
      n = { k: 'obj', c: ctorName(x), f };
    }
    nodes[id] = n;
  });
  return { nodes, root: value(root) };
}

/**
 * 把 data 写回 root（用同样参数新建、还没跑过的对象图）。返回警告：新代码里多出、沿用初始值的字段，
 * 检查点里有、新代码里已没有而跳过的字段。对不上又没法跳过的（找不到类、函数位置变了、外部对象没给）抛错。
 * classes：模拟跑起来以后才创建、新建的对象图里还没有实例的类（如按需建的缓存），新建这些对象时要用它们的原型。
 */
export function restoreState(
  root: object,
  data: StateData,
  externals: ReadonlyMap<string, object>,
  classes: readonly (abstract new (...args: never[]) => unknown)[] = [],
): string[] {
  const warnings: string[] = [];
  // 新建对象用的原型：从新建的对象图里和 classes 收集，同名的不同类记为有歧义
  const protos = new Map<string, object | null>();
  const addProto = (c: string, p: object): void => {
    const had = protos.get(c);
    protos.set(c, had === undefined || had === p ? p : null);
  };
  for (const c of classes) addProto(c.name, c.prototype as object);
  walk(root, new Map([...externals].map(([k, v]) => [v, k])), (x) => {
    const c = ctorName(x);
    if (c !== null) addProto(c, Object.getPrototypeOf(x) as object);
  });
  const done = new Map<number, unknown>();
  const used = new Set<object>();
  const reuse = (fresh: unknown, ok: (x: object) => boolean): fresh is object => isObject(fresh) && !used.has(fresh) && ok(fresh);

  // path 只在值是对象时才拼（报错信息用）
  const val = (v: Value, fresh: unknown, path: () => string): unknown => (isObject(v) ? node(v.$, fresh, path()) : v);

  const node = (id: number, fresh: unknown, path: string): unknown => {
    if (done.has(id)) return done.get(id);
    const n = data.nodes[id]!;
    const keep = (x: unknown): unknown => {
      done.set(id, x);
      if (x === fresh && isObject(x)) used.add(x);
      return x;
    };
    switch (n.k) {
      case 'ext': {
        const x = externals.get(n.name);
        if (x === undefined) throw new Error(`检查点：没给外部对象 ${n.name}（${path}）`);
        return keep(x);
      }
      case 'fn':
        if (typeof fresh !== 'function') throw new Error(`检查点：${n.path} 是函数，新建的模拟里这个位置没有函数`);
        return keep(fresh);
      case 'ta': {
        const t = n.data as unknown as Uint8Array;
        if (reuse(fresh, (x) => ctorName(x) === n.t && (x as Uint8Array).length === t.length)) {
          (fresh as Uint8Array).set(t);
          return keep(fresh);
        }
        // 复制一份：Node 的 v8.deserialize 让类型化数组直接指着读入的整块缓冲区，几个数组共用一块
        return keep(t.slice());
      }
      case 'arr': {
        const x = (reuse(fresh, Array.isArray) ? fresh : []) as unknown[];
        const old = x === fresh ? x.slice() : [];
        keep(x);
        x.length = n.items.length;
        n.items.forEach((v, i) => (x[i] = val(v, old[i], () => `${path}[${i}]`)));
        return x;
      }
      case 'map': {
        const x = (reuse(fresh, (x) => x instanceof Map) ? fresh : new Map()) as Map<unknown, unknown>;
        const old = new Map(x === fresh ? x : []);
        keep(x);
        x.clear();
        for (const [kv, vv] of n.entries) {
          const k = val(kv, undefined, () => `${path}.<key>`);
          x.set(k, val(vv, old.get(k), () => `${path}.get(${isObject(k) ? "<对象>" : String(k)})`));
        }
        return x;
      }
      case 'set': {
        const x = (reuse(fresh, (x) => x instanceof Set) ? fresh : new Set()) as Set<unknown>;
        keep(x);
        x.clear();
        for (const v of n.items) x.add(val(v, undefined, () => `${path}.<item>`));
        return x;
      }
      case 'obj': {
        let x: Obj;
        if (reuse(fresh, (x) => !Array.isArray(x) && !(x instanceof Map) && !(x instanceof Set) && !ArrayBuffer.isView(x) && typeof x !== 'function' && ctorName(x) === n.c)) {
          x = fresh as Obj;
        } else if (n.c === null) x = {};
        else {
          const p = protos.get(n.c);
          if (p === undefined) throw new Error(`检查点：${path} 是 ${n.c}，新建的模拟里没有这个类的对象，要把它加进 restoreState 的 classes`);
          if (p === null) throw new Error(`检查点：${path} 是 ${n.c}，新建的模拟里有几个同名的类`);
          x = Object.create(p) as Obj;
        }
        keep(x);
        const reused = x === fresh;
        const old: Obj = reused ? { ...x } : {};
        for (const [k, v] of Object.entries(n.f)) {
          if (reused && !(k in old)) {
            warnings.push(`检查点里的 ${path}.${k} 新代码里已没有，跳过`);
            continue;
          }
          x[k] = val(v, old[k], () => `${path}.${k}`);
        }
        if (reused) for (const k of Object.keys(old)) if (!(k in n.f)) warnings.push(`${path}.${k} 检查点里没有，沿用新建模拟的初始值`);
        return x;
      }
    }
  };
  if (!isObject(data.root)) throw new Error('检查点：根不是对象');
  if (node(data.root.$, root, 'root') !== root) throw new Error('检查点：根对象的类型对不上');
  return warnings;
}

/** 墙钟耗时（performance.now 累计）：每次运行都不同，不算进状态哈希；检查点里照样存。 */
const WALL_CLOCK_FIELDS = new Set(['lastStepMs', 'elapsedMs']);

/**
 * StateData 的哈希（两路 32 位 FNV 式，十六进制 16 位）：比较两份状态是否逐位相同，比较完整的序列化字节省事。
 * 只看节点内容和引用编号，与 v8 序列化的字节无关；不算墙钟耗时字段。
 */
export function hashState(data: StateData): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  const word = (w: number): void => {
    h1 = Math.imul(h1 ^ w, 0x01000193);
    h2 = Math.imul(h2 ^ w, 0x5bd1e995) ^ (h2 >>> 15);
  };
  const str = (s: string): void => {
    word(s.length);
    for (let i = 0; i < s.length; i++) word(s.charCodeAt(i));
  };
  const num = (x: number): void => {
    f64[0] = x;
    word(u32[0]!);
    word(u32[1]!);
  };
  const value = (v: Value): void => {
    if (typeof v === 'number') num(v);
    else if (typeof v === 'string') str(v);
    else if (typeof v === 'boolean') word(v ? 3 : 2);
    else if (v === null) word(4);
    else if (v === undefined) word(5);
    else if (typeof v === 'bigint') str(`n${v}`);
    else {
      word(6);
      word(v.$);
    }
  };
  for (const n of data.nodes) {
    str(n.k);
    switch (n.k) {
      case 'ext':
        str(n.name);
        break;
      case 'fn':
        str(n.path);
        break;
      case 'ta': {
        str(n.t);
        // 按 4 字节一组散列：逐字节对几十 MB 的状态太慢；slice 出来的数组从缓冲区开头起，零头逐字节
        const len = n.data.byteLength;
        const whole = len >>> 2;
        word(len);
        const w = new Uint32Array(n.data.buffer, n.data.byteOffset, n.data.byteOffset % 4 === 0 ? whole : 0);
        for (let i = 0; i < w.length; i++) word(w[i]!);
        const b = new Uint8Array(n.data.buffer, n.data.byteOffset, len);
        for (let i = w.length * 4; i < len; i++) word(b[i]!);
        break;
      }
      case 'arr':
      case 'set':
        word(n.items.length);
        n.items.forEach(value);
        break;
      case 'map':
        word(n.entries.length);
        for (const [k, v] of n.entries) {
          value(k);
          value(v);
        }
        break;
      case 'obj':
        str(n.c ?? '');
        for (const [k, v] of Object.entries(n.f)) {
          if (WALL_CLOCK_FIELDS.has(k)) continue;
          str(k);
          value(v);
        }
        break;
    }
  }
  value(data.root);
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

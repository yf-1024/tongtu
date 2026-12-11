// 参数描述：同一份描述既校验 unknown 入参，也导出 JSON Schema 和中文说明。
// 自己写、不引入库；只有目录里用到的几种类型。入口校验规则见 docs/architecture.md 第 14 节。

export type IdKind = 'node' | 'junction' | 'segment' | 'vehicle';

interface Base {
  /** 中文说明，写清单位。 */
  readonly description: string;
  /** 对象字段里：没有值时可以不传。有 default 的字段也可以不传。 */
  readonly optional?: boolean;
  readonly default?: unknown;
}

export type Spec =
  | (Base & { readonly type: 'number'; readonly min?: number; readonly max?: number; readonly unit?: string })
  | (Base & { readonly type: 'integer'; readonly min?: number; readonly max?: number })
  | (Base & { readonly type: 'string' })
  | (Base & { readonly type: 'boolean' })
  | (Base & { readonly type: 'enum'; readonly values: readonly string[]; readonly valueNotes?: Readonly<Record<string, string>> })
  | (Base & { readonly type: 'id'; readonly idKind: IdKind })
  | (Base & { readonly type: 'array'; readonly items: Spec; readonly maxItems?: number })
  | ObjectSpec;

export type ObjectSpec = Base & { readonly type: 'object'; readonly fields: Readonly<Record<string, Spec>> };

export interface ParamError {
  /** 出错参数的路径，如 `near.radius`、`ids[2]`；整个参数对象出错时为空串。 */
  readonly path: string;
  readonly message: string;
}

/** 检查 id 指向的对象存在且种类对；返回错误说明，通过返回 null。 */
export type IdChecker = (kind: IdKind, id: number) => string | null;

export type Validated = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly errors: readonly ParamError[] };

const ID_KIND_NAMES: Readonly<Record<IdKind, string>> = { node: '节点', junction: '平面路口', segment: '路段', vehicle: '车辆' };

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '数组';
  return typeof v === 'object' ? '对象' : typeof v;
}

function join(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}

function check(spec: Spec, value: unknown, path: string, ids: IdChecker, errors: ParamError[]): unknown {
  const fail = (message: string): undefined => {
    errors.push({ path, message });
    return undefined;
  };
  switch (spec.type) {
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`应为${spec.type === 'integer' ? '整数' : '数字'}，收到 ${typeName(value)}`);
      if (spec.type === 'integer' && !Number.isInteger(value)) return fail(`应为整数，收到 ${value}`);
      if (spec.min !== undefined && value < spec.min) return fail(`不能小于 ${spec.min}，收到 ${value}`);
      if (spec.max !== undefined && value > spec.max) return fail(`不能大于 ${spec.max}，收到 ${value}`);
      return value;
    }
    case 'string':
      return typeof value === 'string' ? value : fail(`应为字符串，收到 ${typeName(value)}`);
    case 'boolean':
      return typeof value === 'boolean' ? value : fail(`应为布尔值，收到 ${typeName(value)}`);
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value) ? value : fail(`应为 ${spec.values.map((x) => `"${x}"`).join('、')} 之一，收到 ${JSON.stringify(value)}`);
    case 'id': {
      if (typeof value !== 'number' || !Number.isInteger(value)) return fail(`应为${ID_KIND_NAMES[spec.idKind]} id（整数），收到 ${typeName(value)}`);
      const problem = ids(spec.idKind, value);
      return problem === null ? value : fail(problem);
    }
    case 'array': {
      if (!Array.isArray(value)) return fail(`应为数组，收到 ${typeName(value)}`);
      if (spec.maxItems !== undefined && value.length > spec.maxItems) return fail(`最多 ${spec.maxItems} 项，收到 ${value.length} 项`);
      return value.map((item, i) => check(spec.items, item, `${path}[${i}]`, ids, errors));
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(`应为对象，收到 ${typeName(value)}`);
      const input = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input)) {
        if (!Object.hasOwn(spec.fields, key)) errors.push({ path: join(path, key), message: `没有这个参数，可用的有：${Object.keys(spec.fields).join('、') || '（无）'}` });
      }
      for (const [key, field] of Object.entries(spec.fields)) {
        const given = input[key];
        const at = join(path, key);
        if (given === undefined) {
          if (field.default !== undefined) out[key] = field.default;
          else if (!field.optional) errors.push({ path: at, message: '必填' });
          continue;
        }
        out[key] = check(field, given, at, ids, errors);
      }
      return out;
    }
  }
}

/** 校验入参：不抛错；通过时返回填好默认值的新对象，不通过时返回全部错误（带路径）。 */
export function validateParams(spec: ObjectSpec, value: unknown, ids: IdChecker): Validated {
  const errors: ParamError[] = [];
  // 不带参数调用等同于空对象
  const out = check(spec, value === undefined ? {} : value, '', ids, errors);
  return errors.length === 0 ? { ok: true, value: out } : { ok: false, errors };
}

/** 导出 JSON Schema（draft 2020-12 的子集）。id 类参数导出为整数，种类写在 description 里。 */
export function toJsonSchema(spec: Spec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let description = spec.description;
  if (spec.type === 'id') description += `（${ID_KIND_NAMES[spec.idKind]} id）`;
  if (spec.type === 'enum' && spec.valueNotes) description += `。${spec.values.filter((v) => spec.valueNotes![v]).map((v) => `${v}：${spec.valueNotes![v]}`).join('；')}`;
  if (spec.type === 'number' && spec.unit) description += `（${spec.unit}）`;
  out.description = description;
  switch (spec.type) {
    case 'number':
    case 'integer':
      out.type = spec.type;
      if (spec.min !== undefined) out.minimum = spec.min;
      if (spec.max !== undefined) out.maximum = spec.max;
      break;
    case 'string':
    case 'boolean':
      out.type = spec.type;
      break;
    case 'enum':
      out.type = 'string';
      out.enum = [...spec.values];
      break;
    case 'id':
      out.type = 'integer';
      break;
    case 'array':
      out.type = 'array';
      out.items = toJsonSchema(spec.items);
      if (spec.maxItems !== undefined) out.maxItems = spec.maxItems;
      break;
    case 'object':
      out.type = 'object';
      out.properties = Object.fromEntries(Object.entries(spec.fields).map(([k, f]) => [k, toJsonSchema(f)]));
      out.required = Object.entries(spec.fields).filter(([, f]) => !f.optional && f.default === undefined).map(([k]) => k);
      out.additionalProperties = false;
      break;
  }
  if (spec.default !== undefined) out.default = spec.default;
  return out;
}

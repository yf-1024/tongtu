import { describe, expect, it } from 'vitest';
import { type ObjectSpec, toJsonSchema, validateParams } from './schema';

const spec: ObjectSpec = {
  type: 'object',
  description: '测试',
  fields: {
    id: { type: 'id', idKind: 'segment', description: '路段' },
    kind: { type: 'enum', values: ['a', 'b'], description: '种类' },
    near: { type: 'object', optional: true, description: '范围', fields: { radius: { type: 'number', min: 0, description: '半径' } } },
    limit: { type: 'integer', min: 1, default: 10, description: '上限' },
    ids: { type: 'array', optional: true, description: '列表', items: { type: 'integer', description: '项' } },
  },
};
const ids = (_: string, id: number) => (id === 1 ? null : `路段 ${id} 不存在`);

describe('参数校验', () => {
  it('通过时填默认值', () => {
    expect(validateParams(spec, { id: 1, kind: 'a' }, ids)).toEqual({ ok: true, value: { id: 1, kind: 'a', limit: 10 } });
  });

  it('一次返回全部错误，路径指到出错的参数', () => {
    const r = validateParams(spec, { id: 2, kind: 'c', near: { radius: -1 }, ids: [1, 'x'], extra: 1 }, ids);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.path).sort()).toEqual(['extra', 'ids[1]', 'id', 'kind', 'near.radius'].sort());
  });

  it('缺必填参数和整个参数不是对象', () => {
    expect(validateParams(spec, {}, ids)).toMatchObject({ ok: false, errors: [{ path: 'id', message: '必填' }, { path: 'kind' }] });
    expect(validateParams(spec, 5, ids)).toMatchObject({ ok: false, errors: [{ path: '' }] });
  });

  it('导出 JSON Schema：必填项、范围、默认值', () => {
    const s = toJsonSchema(spec) as { required: string[]; properties: Record<string, Record<string, unknown>>; additionalProperties: boolean };
    expect(s.required).toEqual(['id', 'kind']);
    expect(s.additionalProperties).toBe(false);
    expect(s.properties.limit).toMatchObject({ type: 'integer', minimum: 1, default: 10 });
    expect(s.properties.kind).toMatchObject({ type: 'string', enum: ['a', 'b'] });
  });
});

import type { ScenarioName } from './scenarios';

// 测试分两档（.agents/notes/implemented/testing/2026-10-29-测试分日常和验收两档.md）：
// 日常档（vitest run）只跑快的；验收档（vitest run --mode accept）再跑大规模模拟和全部随机种子。
export const ACCEPT = import.meta.env.MODE === 'accept';

/**
 * 路网大、逐场景检查一次就要几秒的场景（示例城市、双层道路、样例立交）。"全部场景各跑一遍"的检查在日常档跳过它们，验收档照跑：
 * 日常档留下的场景里路口、变宽点、匝道、双幅快速路各有代表；示例城市本身的合法性另有日常测试
 * （src/core/samples/demoCity.test.ts），快照文件与 demoCity() 一致见 demoCitySnapshot.test.ts；样例立交的合法性另有日常测试 src/core/testing/interchanges.test.ts。
 */
const HEAVY_SCENARIOS: ReadonlySet<ScenarioName> = new Set<ScenarioName>(['demo', 'doubleDeck', 'cloverleafCD', 'turbine', 'directionalY']);

/** 这个场景的逐场景检查是否在本档运行。 */
export function scenarioInTier(name: ScenarioName): boolean {
  return ACCEPT || !HEAVY_SCENARIOS.has(name);
}

/** 逐场景检查在本档要跑的场景（日常档去掉搭建很慢的几个）。 */
export function scenariosInTier(all: readonly ScenarioName[]): ScenarioName[] {
  return all.filter(scenarioInTier);
}

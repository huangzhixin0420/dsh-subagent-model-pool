/**
 * 模型池选择策略。
 *
 * 纯函数，不依赖 cordis 运行时，便于单测。
 * @module dsh-subagent-model-pool/strategy
 */

/** 支持的策略名。新策略只能追加在末尾，避免改变存量枚举的相对顺序。 */
export const STRATEGIES = [
  "least-recently-used",
  "fewest-active",
  "strict-priority",
  "tier-balanced",
];

/**
 * 读候选权重；缺省/非法一律回落 1（与无权重时代的行为一致）。
 * @param {object} candidate - 候选。
 * @returns {number} 大于 0 的权重。
 */
function weightOf(candidate) {
  const weight = candidate?.weight;
  return typeof weight === "number" && Number.isFinite(weight) && weight > 0 ? weight : 1;
}

/**
 * 稳定 tiebreak：按候选在配置数组中的原始下标升序。
 * 并发首次派发时所有候选的空闲度相等，必须靠它避免随机打散。
 * @param {Array<{provider: string, model: string}>} candidates - 过滤后的候选。
 * @returns {Array} 按下标升序排好的副本。
 */
function byConfigOrder(candidates) {
  return [...candidates].sort((a, b) => a.index - b.index);
}

/**
 * 「最久未被使用」：优先选从未被使用过的，其次选最近一次释放最早的那个。
 * 释放时间用「最后一次占用结束的序号」表达；正在占用中的候选已被调用方过滤。
 * @param {Array} candidates - 有空闲名额的候选。
 * @returns {object|undefined} 选中的候选。
 */
function leastRecentlyUsed(candidates) {
  const ordered = byConfigOrder(candidates);
  let best;
  for (const candidate of ordered) {
    if (best === undefined) {
      best = candidate;
      continue;
    }
    const a = candidate.lastReleasedAt;
    const b = best.lastReleasedAt;
    // 从未释放过（undefined）的最优先——它从未被占用。
    if (a === undefined && b !== undefined) {
      best = candidate;
      continue;
    }
    if (a === undefined || b === undefined) continue;
    if (a < b) best = candidate;
  }
  return best;
}

/**
 * 「占用数最少」：优先选 `活跃占用 / 权重` 比值最小的；平手时比较最近释放时间，再平手按下标。
 *
 * 权重解读为「稳态并发占用的期望比例」：weight=8:2 时长期占用约 80%:20%。
 * 全部 weight=1 时退化为纯粹的占用数比较——与无权重时代行为一致。
 * @param {Array} candidates - 有空闲名额的候选。
 * @returns {object|undefined} 选中的候选。
 */
function fewestActive(candidates) {
  const ordered = byConfigOrder(candidates);
  let best;
  for (const candidate of ordered) {
    if (best === undefined) {
      best = candidate;
      continue;
    }
    const a = candidate.active / weightOf(candidate);
    const b = best.active / weightOf(best);
    if (a < b) {
      best = candidate;
      continue;
    }
    if (a > b) continue;
    const ra = candidate.lastReleasedAt;
    const rb = best.lastReleasedAt;
    if (ra === undefined && rb !== undefined) {
      best = candidate;
      continue;
    }
    if (ra === undefined || rb === undefined) continue;
    if (ra < rb) best = candidate;
  }
  return best;
}

/**
 * 「严格主备」：按权重从大到小排（相同按配置序），取第一个有空闲名额的。
 *
 * 权重解读为优先级：高权重候选未满自己的 maxConcurrent 时绝不轮到低权重。
 * 「用完」= 并发占满（瞬时状态），与历史累计派发次数无关；高优先级释放后
 * 新派发即回到它，已落低优先级的存量 run 不迁移（分配锁定由池层保证）。
 * @param {Array} candidates - 有空闲名额的候选。
 * @returns {object|undefined} 选中的候选。
 */
function strictPriority(candidates) {
  const ordered = [...candidates].sort((a, b) => {
    const diff = weightOf(b) - weightOf(a);
    return diff !== 0 ? diff : a.index - b.index;
  });
  return ordered[0];
}

/**
 * 读候选的同级组号；缺省/非法一律回落 0（0 表示独占一组）。
 *
 * 0 是「不与任何人同级」的哨兵值，所以合法取值必须是非负整数；
 * 外部配置若塞进小数或负数，按 0 处理比按「最近整数」猜测更保守。
 * @param {object} candidate - 候选。
 * @returns {number} 非负整数。
 */
function peerGroupOf(candidate) {
  const group = candidate?.peerGroup;
  return typeof group === "number" && Number.isInteger(group) && group >= 0 ? group : 0;
}

/**
 * 读候选的累计指派次数；缺省/非法回落 0。
 *
 * `assigned` 由池层维护，策略只负责比较，不修改它。
 * @param {object} candidate - 候选。
 * @returns {number} 累计指派次数。
 */
function assignedOf(candidate) {
  const assigned = candidate?.assigned;
  return typeof assigned === "number" && Number.isInteger(assigned) && assigned >= 0 ? assigned : 0;
}

/**
 * 「同级均衡」：先按 peerGroup 分组，组间按组权重排优先级，组内按累计指派次数轮转。
 *
 * 算法严格对应设计稿第 2 节：
 * 1. 全量候选按 peerGroup 分组，`peerGroup === 0` 的候选各自独占一组；
 * 2. 组权重 = 组内全体成员 weight 的最大值（**不能**用过滤后的成员算，
 *    否则某成员满额/被拉黑会让层级漂移）；
 * 3. 组间按 (组权重降序, 组内最小 index 升序) 排序；
 * 4. 组内只在「当前可选」的成员里挑 assigned 最小者，并列按 index 升序；
 * 5. 所有组都没有可选成员时返回 undefined。
 *
 * `candidates` 是池层已按「有余量且未被探测拉黑」过滤过的引用子集；
 * `allCandidates` 是全量候选（组权重与组内 min index 由它决定）。
 * 单测或其它调用方只传一个参数时，两者视为同一份。
 * @param {Array} candidates - 已过滤出「当前可选」的候选。
 * @param {Array} [allCandidates] - 全量候选。
 * @returns {object|undefined} 选中的候选。
 */
function tierBalanced(candidates, allCandidates) {
  const all = Array.isArray(allCandidates) ? allCandidates : candidates;
  const available = new Set(candidates);
  const groups = new Map();
  for (const candidate of all) {
    const peerGroup = peerGroupOf(candidate);
    // 0 必须各自独占一组，又不能和正数组撞键：正数用 `tier:<n>`，
    // 0 用配置下标派生 `self:<index>`，天然唯一。
    const key = peerGroup === 0 ? `self:${candidate.index}` : `tier:${peerGroup}`;
    const group = groups.get(key) ?? { weight: 0, minIndex: Infinity, members: [] };
    group.members.push(candidate);
    group.weight = Math.max(group.weight, weightOf(candidate));
    group.minIndex = Math.min(group.minIndex, candidate.index);
    groups.set(key, group);
  }
  const ordered = [...groups.values()].sort(
    (a, b) => b.weight - a.weight || a.minIndex - b.minIndex,
  );
  for (const group of ordered) {
    // 先分组、再在组内按「当前可选」过滤：组权重始终由全量成员决定。
    const members = group.members
      .filter((candidate) => available.has(candidate))
      .sort((a, b) => assignedOf(a) - assignedOf(b) || a.index - b.index);
    if (members.length > 0) return members[0];
  }
  return undefined;
}

/**
 * 按策略从有空闲名额的候选里挑一个。
 * @param {string} strategy - STRATEGIES 中的一项。
 * @param {Array} candidates - 已过滤出有空闲名额的候选；每项含 {index, provider, model, weight, active, lastReleasedAt}。
 * @param {Array} [allCandidates] - 全量候选，仅 tier-balanced 用于确定组权重；
 *   缺省时等价于 candidates（其它策略不看它）。
 * @returns {object|undefined} 选中的候选；无候选时 undefined。
 */
export function selectCandidate(strategy, candidates, allCandidates) {
  if (candidates.length === 0) return undefined;
  if (strategy === "least-recently-used") return leastRecentlyUsed(candidates);
  if (strategy === "strict-priority") return strictPriority(candidates);
  if (strategy === "tier-balanced") return tierBalanced(candidates, allCandidates);
  return fewestActive(candidates);
}

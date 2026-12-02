// 「同级均衡」（tier-balanced）策略与 assigned 计数的单元测试。
//
// 覆盖设计稿第 7 节的 1–8 条，外加子池专有的 discard 回滚与 inherit 迁移。
// 用真实的 ModelPool 跑连续分配：策略纯函数只负责「选谁」，assigned 的
// 增减发生在池层，只有把两层接起来才能验证轮转序列。
import test from "node:test";
import assert from "node:assert/strict";

import { ModelPool } from "../lib/pool.js";
import { selectCandidate } from "../lib/strategy.js";

/** 按顺序分派 n 次，收集 model 序列（不释放，靠并发上限兜底）。 */
function allocateSequence(pool, count) {
  const sequence = [];
  for (let i = 0; i < count; i += 1) {
    const route = pool.allocate(`child-${i}`);
    if (route === undefined) break;
    sequence.push(route.model);
  }
  return sequence;
}

test("ModelPool 构造：peerGroup 缺省为 0，assigned 从 0 开始", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a" },
      { provider: "p", model: "b", peerGroup: 3 },
    ],
    "tier-balanced",
  );
  assert.deepEqual(
    pool.snapshot().map((entry) => [entry.peerGroup, entry.assigned]),
    [[0, 0], [3, 0]],
  );
});

test("tier-balanced：同组两候选轮转，序列是 A B A B", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a", weight: 1, peerGroup: 1, maxConcurrent: 4 },
      { provider: "p", model: "b", weight: 1, peerGroup: 1, maxConcurrent: 4 },
    ],
    "tier-balanced",
  );
  assert.deepEqual(allocateSequence(pool, 4), ["a", "b", "a", "b"]);
  // 累计指派次数是轮转依据：两候选各 2 次，不是 4:0。
  assert.deepEqual(pool.snapshot().map((entry) => entry.assigned), [2, 2]);
});

test("tier-balanced：同组三候选轮转，序列是 A B C A B C", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a", peerGroup: 7, maxConcurrent: 3 },
      { provider: "p", model: "b", peerGroup: 7, maxConcurrent: 3 },
      { provider: "p", model: "c", peerGroup: 7, maxConcurrent: 3 },
    ],
    "tier-balanced",
  );
  assert.deepEqual(allocateSequence(pool, 6), ["a", "b", "c", "a", "b", "c"]);
  assert.deepEqual(pool.snapshot().map((entry) => entry.assigned), [2, 2, 2]);
});

test("tier-balanced：高优先级组满额后降级，低优先级组内部仍轮转", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a1", weight: 5, peerGroup: 1, maxConcurrent: 1 },
      { provider: "p", model: "a2", weight: 5, peerGroup: 1, maxConcurrent: 1 },
      { provider: "p", model: "b1", weight: 1, peerGroup: 2, maxConcurrent: 2 },
      { provider: "p", model: "b2", weight: 1, peerGroup: 2, maxConcurrent: 2 },
    ],
    "tier-balanced",
  );
  // 前两次先填满高优先级组（组内也轮转），之后降级到低优先级组，
  // 低优先级组不是「填满 b1 再 b2」，而是 b1/b2 交替。
  assert.deepEqual(
    allocateSequence(pool, 6),
    ["a1", "a2", "b1", "b2", "b1", "b2"],
  );
});

test("tier-balanced：组权重取组内 weight 最大值，不能按首个成员算", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a", weight: 1, peerGroup: 1, maxConcurrent: 2 },
      { provider: "p", model: "b", weight: 8, peerGroup: 1, maxConcurrent: 2 },
      { provider: "p", model: "c", weight: 5, peerGroup: 2, maxConcurrent: 2 },
    ],
    "tier-balanced",
  );
  // 组 1 的权重是 8（不是首成员 a 的 1），所以组 1 整体压过组 2 的 5：
  // 前四次全落在 a/b 组内部轮转，c 一次都轮不到。
  assert.deepEqual(allocateSequence(pool, 4), ["a", "b", "a", "b"]);
  const c = pool.snapshot().find((entry) => entry.model === "c");
  assert.equal(c.assigned, 0, "组权重更大的组还有余量时不应降级");
});

test("tier-balanced：peerGroup 全 0 时与 strict-priority 序列完全相同", () => {
  // 零行为变化防线：全 0 时每个候选自成一组，组权重=自己的 weight，
  // 组内只有一个成员，assigned 不影响选择。
  const config = [
    { provider: "p", model: "a", weight: 8, maxConcurrent: 1, peerGroup: 0 },
    { provider: "p", model: "b", weight: 3, maxConcurrent: 1, peerGroup: 0 },
    { provider: "p", model: "c", weight: 3, maxConcurrent: 2, peerGroup: 0 },
    { provider: "p", model: "d", weight: 1, maxConcurrent: 3, peerGroup: 0 },
  ];
  const sequenceOf = (strategy) => allocateSequence(new ModelPool(config, strategy), 20);
  assert.deepEqual(sequenceOf("tier-balanced"), sequenceOf("strict-priority"));
  // 顺带把预期序列钉死，避免两条策略「一起错」还能通过。
  assert.deepEqual(sequenceOf("tier-balanced"), ["a", "b", "c", "c", "d", "d", "d"]);
});

test("tier-balanced：assigned 并列时按 index 升序，首次派发不随机打散", () => {
  // 故意把数组顺序打乱，验证 tiebreak 用的是配置下标而不是入参顺序。
  const candidates = [
    { index: 1, provider: "p", model: "b", weight: 1, peerGroup: 1, assigned: 0 },
    { index: 0, provider: "p", model: "a", weight: 1, peerGroup: 1, assigned: 0 },
  ];
  assert.equal(selectCandidate("tier-balanced", candidates).model, "a");
});

test("tier-balanced：全部候选无余量时返回 undefined 且不改动计数", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a", peerGroup: 1, maxConcurrent: 1 },
      { provider: "p", model: "b", peerGroup: 1, maxConcurrent: 1 },
    ],
    "tier-balanced",
  );
  allocateSequence(pool, 2);
  const before = pool.snapshot().map((entry) => entry.assigned);
  assert.equal(pool.allocate("child-full"), undefined);
  assert.deepEqual(pool.snapshot().map((entry) => entry.assigned), before);
  assert.equal(pool.activeCount, 2, "无余量时不能偷偷占名额");
});

test("tier-balanced：组权重并列时按组内最小 index 升序", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a", weight: 5, peerGroup: 1, maxConcurrent: 1 },
      { provider: "p", model: "b", weight: 5, peerGroup: 2, maxConcurrent: 1 },
    ],
    "tier-balanced",
  );
  // 两组权重都是 5，组 1 的 min index 更小 → 先 a；a 满后才 b。
  assert.deepEqual(allocateSequence(pool, 2), ["a", "b"]);
});

test("tier-balanced：探测拉黑的候选继续被排除，解禁后轮转位置不被污染", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a", peerGroup: 1, maxConcurrent: 2 },
      { provider: "p", model: "b", peerGroup: 1, maxConcurrent: 2 },
    ],
    "tier-balanced",
  );
  pool.markRejected("p\u0000a");
  assert.equal(pool.allocate("child-1").model, "b", "拉黑候选不参与选择");
  assert.deepEqual(pool.snapshot().map((entry) => entry.assigned), [0, 1]);
  // 解禁（真实链路由 TTL 到期触发）后，a 的 assigned 仍是 0，应按轮转先被选中。
  pool.markValidated("p\u0000a");
  assert.equal(pool.allocate("child-2").model, "a");
});

// ---- 子池专有 ----

test("discard 回滚 assigned：探测失败不吃掉指派名额", () => {
  const pool = new ModelPool(
    [
      { provider: "p", model: "a", peerGroup: 1, maxConcurrent: 3 },
      { provider: "p", model: "b", peerGroup: 1, maxConcurrent: 3 },
    ],
    "tier-balanced",
  );
  assert.equal(pool.allocate("child-a").model, "a");
  assert.equal(pool.snapshot()[0].assigned, 1, "分配成功先记一次指派");

  pool.discard("child-a", undefined);
  assert.equal(pool.snapshot()[0].assigned, 0, "探测失败要回滚，否则永久欠一次");
  assert.equal(pool.snapshot()[0].active, 0, "占用一并回滚");
  assert.equal(pool.assignmentOf("child-a"), undefined);

  // 名额没被吃掉：下一次仍从组内 index 最小的 a 开始，轮转没有偏。
  assert.equal(pool.allocate("child-b").model, "a");
  assert.equal(pool.snapshot()[0].assigned, 1);
});

test("inherit 迁移 assigned：换池后按 routeKey 延续轮转", () => {
  const config = [
    { provider: "p", model: "a", peerGroup: 1, maxConcurrent: 5 },
    { provider: "p", model: "b", peerGroup: 1, maxConcurrent: 5 },
  ];
  const before = new ModelPool(config, "tier-balanced");
  // a b a → a=2 / b=1。
  assert.deepEqual(allocateSequence(before, 3), ["a", "b", "a"]);
  const expected = Object.fromEntries(
    before.snapshot().map((entry) => [entry.model, entry.assigned]),
  );
  assert.deepEqual(expected, { a: 2, b: 1 });

  // 同序新池：assigned 必须原样迁过来，下一次轮到 b。
  // 若没迁移，a/b 的 assigned 都是 0，会按 index 再次选中 a。
  const sameOrder = new ModelPool(config, "tier-balanced");
  sameOrder.inherit(before);
  assert.deepEqual(
    Object.fromEntries(sameOrder.snapshot().map((entry) => [entry.model, entry.assigned])),
    expected,
  );
  assert.equal(sameOrder.allocate("child-4").model, "b", "迁移后轮转必须接着走");

  // 反序新池：迁移按 routeKey 而不是旧下标，数值仍跟着模型走。
  const reversed = new ModelPool([...config].reverse(), "tier-balanced");
  reversed.inherit(before);
  assert.deepEqual(
    Object.fromEntries(reversed.snapshot().map((entry) => [entry.model, entry.assigned])),
    expected,
  );
});

// 设置页候选模型目录的「事件推送刷新」测试。
//
// 覆盖四件事：订阅哪些事件、连发时的 generation 乱序保护、刷新期间旧目录
// 不闪空、连接换代清缓存但不动草稿；外加订阅不可用时不能把设置页带崩。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../client.js", import.meta.url), "utf8");

/** 最小 SettingsFormModel 桩：记录最近一次 store.set 的 projection。 */
class SettingsFormModelStub {
  constructor() {
    this.shellState = { dirty: false, failed: false };
    this.lastProjection = undefined;
    this.disposed = false;
  }

  actions() {
    return { edit: () => {}, resetField: () => {}, discard: () => {} };
  }

  bind() {
    const self = this;
    return {
      set: (projection) => {
        self.lastProjection = projection;
      },
    };
  }

  shell() {
    return this.shellState;
  }

  field(key) {
    return { key, text: "", overridden: false };
  }

  save() {
    return Promise.resolve();
  }

  dispose() {
    this.disposed = true;
  }
}

/** 取出 factory 导出的 __test 出口（primitives 用最小桩，测试不渲染 DOM）。 */
function loadTestExports() {
  let captured;
  const windowStub = { __ModuleLoader__: { load: (spec) => { captured = spec; } } };
  const runtime = {
    jsx: () => null,
    jsxs: () => null,
    SettingsFormModel: SettingsFormModelStub,
    settingsTextField: (key) => ({ key }),
  };
  new Function("window", "document", source)(windowStub, undefined);
  assert.ok(captured, "模块未被 __ModuleLoader__ 捕获");
  const module = captured.factory(() => runtime);
  return module.__test;
}

/** 造一套最小宿主桩：scope（配置快照）与 ctx（模型目录、事件通道）。 */
function makeHarness(options = {}) {
  const requests = [];
  const listeners = [];

  const scope = {
    getSnapshot: () => ({
      value: { pools: options.pools || [] },
      status: "ready",
      writable: true,
      revision: 1,
    }),
    subscribe: () => () => {},
    mutate: () => Promise.resolve(),
    set: () => Promise.resolve(),
  };

  // 0.3.0 形状：`remote.models` 是独立 cordis 服务（名字带点），经 ctx.get 取；
  // 此时 remote.session 仍在（selectModel 等），但没有 modelCatalog 方法。
  const modelsCalls = [];
  const modelsService = options.models === true
    ? {
      catalog: () => new Promise((resolve, reject) => {
        modelsCalls.push({ resolve, reject });
      }),
    }
    : undefined;
  const ctx = {
    get: (name) => (name === "remote.models" ? modelsService : undefined),
    remote: {
      session: {
        // 每次调用都留一个待决 promise，由测试决定响应顺序。
        modelCatalog: () => new Promise((resolve, reject) => {
          requests.push({ resolve, reject });
        }),
      },
      $on: (event, cb) => {
        if (options.throwOnRemoteOn) {
          throw new Error("client api: forwarded events require interactions=answer");
        }
        const entry = { event, cb, disposed: false };
        listeners.push(entry);
        return () => { entry.disposed = true; };
      },
    },
    on: (event, cb) => {
      if (options.throwOnOn) throw new Error("事件通道不可用");
      const entry = { event, cb, disposed: false };
      listeners.push(entry);
      return () => { entry.disposed = true; };
    },
  };

  /** 触发某条事件的全部监听器（只跑未摘除的）。 */
  function emit(event) {
    for (const entry of listeners.slice()) {
      if (entry.disposed || entry.event !== event) continue;
      entry.cb();
    }
  }

  return { scope, ctx, requests, modelsCalls, listeners, emit };
}

/** 轮转一次事件循环，让已决的 promise 回调先跑完。 */
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** 造一份模型目录响应。 */
function catalog(ids) {
  return {
    ok: true,
    value: {
      groups: [{ id: "c2a", name: "c2a", models: ids.map((id) => ({ id, name: id })) }],
      failures: [],
    },
  };
}

/** 取目录里第一个模型的 id，便于断言。 */
function firstModelId(controller) {
  const group = controller.catalogGroups[0];
  return group && group.models[0] ? group.models[0].id : undefined;
}

const CATALOG_EVENTS = [
  "llm/models-updated",
  "llm/adapters-updated",
  "settings/document-updated",
  "credentials/record-updated",
  "credentials/reference-updated",
];

test("0.3.0：优先走 remote.models.catalog（models/catalog RPC）", async () => {
  const { ModelPoolController } = loadTestExports();
  const h = makeHarness({ models: true });
  const controller = new ModelPoolController(h.scope, h.ctx);
  h.modelsCalls[0].resolve({
    ok: true,
    value: { groups: [{ id: "p", name: "P", models: [{ id: "m-030", name: "M" }] }], failures: [] },
  });
  await flush();
  assert.equal(h.modelsCalls.length, 1, "0.3.0 上应调 remote.models.catalog");
  assert.equal(h.requests.length, 0, "0.3.0 上不应再调 remote.session.modelCatalog");
  assert.equal(controller.catalogStatus, "ready");
  assert.equal(controller.catalogGroups[0].models[0].id, "m-030");
  controller.dispose();
});

test("0.2.2：remote.models 缺失时退回 remote.session.modelCatalog", () => {
  const { ModelPoolController } = loadTestExports();
  const h = makeHarness();
  const controller = new ModelPoolController(h.scope, h.ctx);
  assert.equal(h.modelsCalls.length, 0);
  assert.equal(h.requests.length, 1, "0.2.2 上应走 remote.session.modelCatalog");
  controller.dispose();
});

test("订阅生效：llm/models-updated 触发重新拉取模型目录", () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness();
  new ModelPoolController(harness.scope, harness.ctx);
  // 构造末尾自带一次首屏加载。
  assert.equal(harness.requests.length, 1);
  harness.emit("llm/models-updated");
  assert.equal(harness.requests.length, 2);
});

test("六种事件都能触发目录刷新（参数化）", () => {
  const { ModelPoolController } = loadTestExports();
  for (const event of CATALOG_EVENTS.concat("connection/reset")) {
    const harness = makeHarness();
    const controller = new ModelPoolController(harness.scope, harness.ctx);
    const before = harness.requests.length;
    harness.emit(event);
    assert.equal(harness.requests.length, before + 1, event + " 未触发目录刷新");
    controller.dispose();
  }
});

test("generation 乱序保护：旧响应后到被丢弃，最终状态是新目录", async () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness();
  const controller = new ModelPoolController(harness.scope, harness.ctx);
  harness.emit("llm/models-updated");
  assert.equal(harness.requests.length, 2);

  // 第二次（新）响应先到。
  harness.requests[1].resolve(catalog(["new"]));
  await flush();
  assert.equal(controller.catalogStatus, "ready");
  assert.equal(firstModelId(controller), "new");

  // 第一次（旧）响应后到：必须被丢弃，不能覆盖新目录。
  harness.requests[0].resolve(catalog(["old"]));
  await flush();
  assert.equal(firstModelId(controller), "new");
  assert.equal(controller.catalogStatus, "ready");
});

test("刷新期间保留上一份目录：catalogGroups 不被清空", async () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness();
  const controller = new ModelPoolController(harness.scope, harness.ctx);
  harness.requests[0].resolve(catalog(["旧模型"]));
  await flush();
  assert.equal(controller.catalogStatus, "ready");

  const before = controller.catalogGroups;
  harness.emit("llm/models-updated");
  // 请求还没回来：状态是 loading，但旧目录原样保留（引用都没换）。
  assert.equal(controller.catalogStatus, "loading");
  assert.equal(controller.catalogGroups, before);
  assert.equal(firstModelId(controller), "旧模型");
  // 渲染用的 projection 里也必须带着旧分组，列表不闪空。
  assert.ok(controller.form.lastProjection.groups.length > 0);
});

test("刷新失败保留旧目录，只改状态并保留重试入口", async () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness();
  const controller = new ModelPoolController(harness.scope, harness.ctx);
  harness.requests[0].resolve(catalog(["旧模型"]));
  await flush();
  assert.equal(controller.catalogStatus, "ready");

  // 刷新失败：旧目录不能丢，状态转 error 并记下原因。
  harness.emit("llm/models-updated");
  harness.requests[1].reject(new Error("boom"));
  await flush();
  assert.equal(controller.catalogStatus, "error");
  assert.ok(controller.catalogFailure);
  assert.equal(firstModelId(controller), "旧模型");

  // 「重试」走同一条刷新路径（同样递增 generation 并重新请求）。
  controller.inject().retryCatalog();
  assert.equal(harness.requests.length, 3);
});

test("connection/reset 清空目录缓存但保留草稿", async () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness({
    pools: [{ provider: "c2a", model: "旧模型", maxConcurrent: 2, weight: 1, peerGroup: 0 }],
  });
  const controller = new ModelPoolController(harness.scope, harness.ctx);
  harness.requests[0].resolve(catalog(["旧模型", "新模型"]));
  await flush();
  assert.ok(controller.catalogGroups.length > 0);

  controller.beginDraft();
  const draftBefore = JSON.parse(JSON.stringify(controller.draft));
  assert.equal(controller.draft.length, 1);

  harness.emit("connection/reset");
  // 旧 Host 的目录立即清掉，草稿原样保留。
  assert.equal(controller.catalogGroups.length, 0);
  assert.deepEqual(controller.draft, draftBefore);
  // 同时会重新拉一次目录。
  assert.equal(harness.requests.length, 2);
});

test("订阅抛异常时设置页不崩，仍能加载目录", async () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness({ throwOnRemoteOn: true, throwOnOn: true });
  let controller;
  assert.doesNotThrow(() => {
    controller = new ModelPoolController(harness.scope, harness.ctx);
  });
  assert.ok(controller, "控件必须仍能构造");
  assert.equal(harness.requests.length, 1);
  harness.requests[0].resolve(catalog(["可用"]));
  await flush();
  assert.equal(controller.catalogStatus, "ready");
  assert.equal(firstModelId(controller), "可用");
  // 订阅失败时没有登记任何监听器，手动重试路径仍然可用。
  assert.equal(harness.listeners.length, 0);
  controller.loadCatalog(false);
  assert.equal(harness.requests.length, 2);
});

test("dispose() 后事件不再触发刷新，在飞响应也被丢弃", async () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness();
  const controller = new ModelPoolController(harness.scope, harness.ctx);
  const before = harness.requests.length;
  controller.dispose();
  assert.ok(harness.listeners.every((entry) => entry.disposed), "订阅必须全部摘除");
  harness.emit("llm/models-updated");
  harness.emit("connection/reset");
  assert.equal(harness.requests.length, before);

  // 销毁后在飞的响应不许回写状态。
  harness.requests[0].resolve(catalog(["迟到"]));
  await flush();
  assert.deepEqual(controller.catalogGroups, []);
});

test("首屏 loading 判定用目录本身：已配置候选时仍显示「正在读取模型目录…」", async () => {
  const { ModelPoolController } = loadTestExports();
  const harness = makeHarness({
    pools: [{ provider: "c2a", model: "已配置模型", maxConcurrent: 2, weight: 1, peerGroup: 0 }],
  });
  const controller = new ModelPoolController(harness.scope, harness.ctx);
  // 目录还没回来：已配置候选会先生成 stale 分组，但首屏必须显示加载中。
  assert.equal(controller.catalogStatus, "loading");
  assert.ok(controller.form.lastProjection.groups.length > 0, "已配置候选应产生 stale 分组");
  assert.equal(controller.form.lastProjection.catalogPending, true, "stale 分组不应掩盖加载态");

  // 目录到了：加载态消失，列表正常显示。
  harness.requests[0].resolve(catalog(["目录模型"]));
  await flush();
  assert.equal(controller.form.lastProjection.catalogPending, false);
  assert.equal(controller.catalogStatus, "ready");
});

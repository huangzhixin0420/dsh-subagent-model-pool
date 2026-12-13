// 子代理模型池 —— Web GUI 设置页（客户端半身）。
//
// 手写 ModuleLoader 客户端，与 auto-vision-bridge 同一套契约：
// dsh.client.platform = "web" + exports.apply/inject。
//
// 配置落在 cordis.patch.yml 的 subagent-model-pool.config 里，
// 通过 ctx.configForms.get("subagent-model-pool") 读写同一个 scope。
//
// 模型池是交互式列表：候选来自 llm 的实时模型目录
// （0.2.2 是 ctx.remote.session.modelCatalog，0.3.0 挪到 ctx.remote.models.catalog；
//  客户端在 resolveModelCatalog 里两代兼容），
// 勾选即加入池，每个候选项可单独设 maxConcurrent。数组直接走 scope.mutate 写入，
// 参考内置 dsh-client-ui-settings-subagent 的模型多选卡。
(function () {
  var SETTINGS_NS = "subagent-model-pool";
  // 新策略只追加在末尾，不改动存量项的相对顺序（下拉顺序是存量 UI 行为）。
  var STRATEGIES = ["fewest-active", "least-recently-used", "strict-priority", "tier-balanced"];
  // 后端 Config 的默认策略（index.js 的 strategy.default）。策略字段为空时
  // 下拉要显示真正生效的值，不能拿 STRATEGIES[0] 顶替。
  var DEFAULT_STRATEGY = "fewest-active";
  var DEFAULT_MAX_CONCURRENT = 3;
  // Host 侧「模型输入变化」的转发事件：任一发生都可能改动模型目录。
  // 这五个键都在 dsh-api-remotes 的转发白名单里（src/remote-events.ts），
  // 与内置 dsh-client-ui-model-selection / dsh-client-ui-settings-subagent
  // 订阅的清单一致。
  var CATALOG_EVENTS = [
    "llm/models-updated",
    "llm/adapters-updated",
    "settings/document-updated",
    "credentials/record-updated",
    "credentials/reference-updated"
  ];

  window.__ModuleLoader__.load({
    id: "dsh-subagent-model-pool",
    factory: function (require) {
      var module = { exports: {} };
      var exports = module.exports;
      Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
      var jsxRuntime = require("react/jsx-runtime");
      var react = require("react");
      var useState = react.useState;
      var useEffect = react.useEffect;
      var useMemo = react.useMemo;
      var primitives = require("@deepseek-ai/dsh-client-ui-primitives");
      var jsx = jsxRuntime.jsx;
      var jsxs = jsxRuntime.jsxs;

      var CSS = [
        ".smp-settings{padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}",
        ".smp-header{margin-bottom:12px}",
        ".smp-title{margin:0;font-size:14px;line-height:20px}",
        ".smp-description{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}",
        ".smp-control{display:grid;gap:6px;margin-top:12px}",
        ".smp-label{font-size:13px;line-height:20px}",
        ".smp-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}",
        ".smp-error{margin:4px 0 0;color:var(--dsw-alias-state-error-primary, #d33);font-size:12px;line-height:18px}",
        ".smp-toggle{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px;font-size:13px;line-height:20px}",
        // 候选列表
        ".smp-pool{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg);display:grid;gap:2px;max-height:320px;overflow:auto;padding:6px;margin:0}",
        ".smp-group{border-top:.5px solid var(--dsw-alias-border-l3);display:grid;gap:2px;padding-top:6px;margin-top:4px}",
        ".smp-group:first-child{border-top:0;margin-top:0;padding-top:0}",
        ".smp-provider{color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:500;padding:2px 6px}",
        ".smp-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:8px;border-radius:var(--dsw-radius-md);padding:5px 6px;min-width:0}",
        ".smp-row:hover{background:var(--dsw-alias-interactive-bg-hover)}",
        ".smp-rowMain{min-width:0;display:grid;gap:1px;cursor:pointer}",
        ".smp-model{color:var(--dsw-alias-label-primary);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        ".smp-route{color:var(--dsw-alias-label-tertiary);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
        ".smp-limit{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--dsw-alias-label-tertiary)}",
        ".smp-num{box-sizing:border-box;width:44px;padding:3px 5px;border:1px solid var(--dsw-alias-border-l1);border-radius:5px;background:var(--dsw-alias-background-primary);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;text-align:center}",
        ".smp-num:focus{outline:2px solid var(--dsw-alias-focus);outline-offset:1px}",
        ".smp-empty{color:var(--dsw-alias-label-tertiary);font-size:12px;padding:10px 6px;text-align:center}",
        ".smp-summary{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;margin:0}",
        ".smp-status{margin:8px 0 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}",
        ".smp-strategy{display:grid;gap:6px;margin-top:12px}",
        ".smp-strategyRow{display:flex;align-items:center;gap:10px}",
        ".smp-strategyBtn{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-background-primary);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;cursor:pointer}",
        ".smp-strategyBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
        ".smp-strategyBtn:disabled{opacity:.5;cursor:not-allowed}",
        ".smp-strategyChevron{width:12px;height:12px;color:var(--dsw-alias-label-tertiary)}",
        ".smp-strategyItem{display:grid;gap:1px;min-width:220px}",
        ".smp-strategyName{font-size:13px}",
        ".smp-strategyDesc{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
        ".smp-overridden{color:var(--dsw-alias-state-warning-primary, #b8860b);font-size:11px}",
        ".smp-reset{background:none;border:0;padding:0;color:var(--dsw-alias-brand-primary);font-size:12px;cursor:pointer}"
      ].join("");
      if (typeof document !== "undefined" && typeof document.querySelector === "function"
        && document.querySelector("style[data-subagent-model-pool-css]") === null) {
        var style = document.createElement("style");
        style.setAttribute("data-subagent-model-pool-css", "true");
        style.textContent = CSS;
        document.head.appendChild(style);
      }

      var LABELS = {
        unavailable: "插件当前未运行，暂时无法配置。",
        readOnly: "当前部署的配置为只读。",
        saveFailed: "保存失败，请检查填写内容后重试。",
        save: "保存",
        saving: "保存中…"
      };

      /**
       * 候选路由的身份键；只用于查找，不做解析。
       *
       * 用 JSON 编码而不是 NUL 拼接：后者在 provider/model 自带分隔符时
       * 会碰撞（a + "b\0c" 与 "a\0b" + c 同键）。
       */
      function poolKey(provider, model) {
        return JSON.stringify([provider, model]);
      }

      /** 从 poolKey 还原出 { provider, model }。 */
      function parsePoolKey(key) {
        var parts = JSON.parse(String(key));
        return { provider: parts[0], model: parts[1] };
      }

      /** 把池配置归一成 { provider, model, maxConcurrent } 数组。 */
      function normalizePools(raw) {
        if (!Array.isArray(raw)) return [];
        var out = [];
        for (var i = 0; i < raw.length; i++) {
          var entry = raw[i];
          if (typeof entry !== "object" || entry === null) continue;
          if (typeof entry.provider !== "string" || entry.provider.length === 0) continue;
          if (typeof entry.model !== "string" || entry.model.length === 0) continue;
          var limit = entry.maxConcurrent;
          if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
            limit = DEFAULT_MAX_CONCURRENT;
          }
          var weight = entry.weight;
          // 同级组：0 = 独占一组（默认，老配置零迁移）；正数同值互为同级。
          // 与服务端 schema 的 z.number().min(0).step(1) 保持同一套归一规则。
          var peerGroup = entry.peerGroup;
          out.push({
            provider: entry.provider,
            model: entry.model,
            maxConcurrent: limit,
            weight: typeof weight === "number" && Number.isInteger(weight) && weight >= 1 ? weight : 1,
            peerGroup: typeof peerGroup === "number" && Number.isInteger(peerGroup) && peerGroup >= 0
              ? peerGroup
              : 0
          });
        }
        return out;
      }

      /**
       * 合并「实时模型目录」与「已配置但目录里已消失的路由」。
       *
       * 已下线的候选仍要显示，否则用户既看不到它、也没法删掉它。
       * @param groups - modelCatalog 的 provider 分组。
       * @param pools - 当前池配置。
       * @returns 供渲染的分组，每项带 selected/maxConcurrent。
       */
      function buildGroups(groups, pools) {
        var stored = {};
        for (var i = 0; i < pools.length; i++) stored[poolKey(pools[i].provider, pools[i].model)] = pools[i];
        var seen = {};
        var out = [];
        for (var g = 0; g < groups.length; g++) {
          var group = groups[g];
          var rows = [];
          for (var m = 0; m < group.models.length; m++) {
            var model = group.models[m];
            var key = poolKey(group.id, model.id);
            seen[key] = true;
            rows.push({
              key: key,
              provider: group.id,
              model: model.id,
              name: model.name || model.id,
              selected: stored[key] !== undefined,
              maxConcurrent: stored[key] ? stored[key].maxConcurrent : DEFAULT_MAX_CONCURRENT,
              weight: stored[key] && stored[key].weight ? stored[key].weight : 1,
              // 同级组：已配置则沿用，未配置/未选则 0（独占一组）。
              peerGroup: stored[key] && typeof stored[key].peerGroup === "number"
                ? stored[key].peerGroup
                : 0
            });
          }
          if (rows.length > 0) out.push({ id: group.id, name: group.name || group.id, rows: rows });
        }
        // 目录里已不存在、但配置里还留着的候选，单独列在末尾以便移除。
        var orphans = [];
        for (var p = 0; p < pools.length; p++) {
          var pool = pools[p];
          var poolId = poolKey(pool.provider, pool.model);
          if (seen[poolId]) continue;
          orphans.push({
            key: poolId,
            provider: pool.provider,
            model: pool.model,
            name: pool.model,
            selected: true,
            stale: true,
            maxConcurrent: pool.maxConcurrent,
            weight: pool.weight ? pool.weight : 1,
            peerGroup: typeof pool.peerGroup === "number" ? pool.peerGroup : 0
          });
        }
        if (orphans.length > 0) out.push({ id: "\u0000stale", name: "已不在模型目录中", rows: orphans });
        return out;
      }

      /**
       * 控制器：模型池用本地草稿 + scope.mutate 直接写数组。
       *
       * 不走 SettingsFormModel 的标量 field，因为它的 field 工厂只能表达标量；
       * 数组走 mutate，与内置 subagent 模型多选卡一致。
       */
      function ModelPoolController(scope, ctx) {
        var self = this;
        this.scope = scope;
        this.ctx = ctx;
        this.catalogGroups = [];
        this.catalogStatus = "idle";
        this.catalogFailure = undefined;
        // 目录请求的单调递增代号：连发时用它丢弃旧响应（见 loadCatalog）。
        this.catalogGeneration = 0;
        // 事件订阅的摘除函数：dispose 时逐条摘干净。
        this.catalogDisposers = [];
        this.draft = undefined;      // 草稿池；undefined 表示未改动
        this.saving = false;
        this.failed = false;
        this.form = new primitives.SettingsFormModel(scope, [
          primitives.settingsTextField("strategy")
        ]);
        this.actions = this.form.actions();
        this.store = this.form.bind(function () { return self.projection(); });
        this.unsubscribe = scope.subscribe(function () {
          if (self.catalogStatus === "idle") self.loadCatalog(false);
          self.store.set(self.projection());
        });
        // 先挂事件订阅再拉首次目录：中间这段时间的 Host 变化不会漏掉。
        this.subscribeCatalog();
        if (this.catalogStatus === "idle") this.loadCatalog(false);
      }

      /** 当前生效的池配置（来自 Host）。 */
      ModelPoolController.prototype.currentPools = function () {
        var snapshot = this.scope.getSnapshot();
        return normalizePools(snapshot && snapshot.value ? snapshot.value.pools : undefined);
      };

      /** 渲染用的池：草稿优先。 */
      ModelPoolController.prototype.desiredPools = function () {
        return this.draft === undefined ? this.currentPools() : this.draft;
      };

      ModelPoolController.prototype.isDirty = function () {
        if (this.draft === undefined) return false;
        var current = this.currentPools();
        var desired = this.draft;
        if (current.length !== desired.length) return true;
        for (var i = 0; i < current.length; i++) {
          if (current[i].provider !== desired[i].provider) return true;
          if (current[i].model !== desired[i].model) return true;
          if (current[i].maxConcurrent !== desired[i].maxConcurrent) return true;
          if (current[i].weight !== desired[i].weight) return true;
          if (current[i].peerGroup !== desired[i].peerGroup) return true;
        }
        return false;
      };

      ModelPoolController.prototype.projection = function () {
        var mirrored = this.scope.getSnapshot();
        var raw = mirrored && mirrored.value ? mirrored.value : {};
        var pools = this.desiredPools();
        var shell = this.form.shell();
        var dirty = this.isDirty() || shell.dirty === true;
        return {
          available: mirrored === undefined || mirrored === null ? true : mirrored.status === "ready",
          writable: mirrored === undefined || mirrored === null ? true : mirrored.writable !== false,
          dirty: dirty,
          saving: this.saving,
          failed: this.failed,
          enabled: raw.enabled !== false,
          strategy: this.form.field("strategy"),
          groups: buildGroups(this.catalogGroups, pools),
          catalogStatus: this.catalogStatus,
          catalogFailure: this.catalogFailure,
          // 只在「首屏从未拿到过目录」时显示 loading；刷新期间保留旧列表。
          // 判定用 catalogGroups 而非 groups.length：已配置的候选会先生成
          // stale 分组，用 groups.length 会让首屏误显示旧配置而不是加载中。
          catalogPending: this.catalogStatus === "loading" && this.catalogGroups.length === 0,
          poolCount: pools.length,
          // 汇总面板的文字
          summary: pools.length === 0
            ? "池为空，子代理会直接使用父会话的模型。"
            : "已选 " + pools.length + " 个候选，各自并发上限见右侧。"
        };
      };

      // 读取「实时模型目录」入口的兼容解析。
      //
      // 0.3.0 把模型目录 RPC 从 `session/modelCatalog` 挪到了 `models/catalog`
      // （官方 dsh-client-ui-model-selection@0.3.0-rc.1/src/client/catalog.ts:57 用
      // `ctx.remote.models.catalog()`；0.2.2 版同文件 :56 是
      // `ctx.remote.session.modelCatalog()`）。两者响应信封一致：
      // { ok: true, value: { groups, failures } } / { ok: false, error }。
      //
      // `remote.models` 是 0.3.0 才注册的独立 cordis 服务（名字带点），0.2.2 上不存在，
      // 所以不能写进 inject —— inject 缺服务会让 fiber 永久 PENDING、插件静默不挂载。
      // 这里用 ctx.get 探测（cordis 4.1/4.2 同签名，未注册返回 undefined），再退回旧路径。
      function resolveModelCatalog(scope) {
        var models;
        try {
          models = scope && typeof scope.get === "function" ? scope.get("remote.models") : undefined;
        } catch (error) {
          models = undefined;
        }
        if (models && typeof models.catalog === "function") {
          return { source: "remote.models.catalog", call: function () { return models.catalog(); } };
        }
        var remote;
        try {
          remote = scope && scope.remote;
        } catch (error) {
          remote = undefined;
        }
        if (remote && remote.session && typeof remote.session.modelCatalog === "function") {
          return { source: "remote.session.modelCatalog", call: function () { return remote.session.modelCatalog(); } };
        }
        return null;
      }

      /**
       * 载入/刷新实时模型目录。
       *
       * 事件推送、连接换代与手动「重试」共用这一条路径。每次调用都递增
       * generation：连发时会有多个请求同时在飞，旧响应后到会覆盖新目录，
       * 所以响应回来先比对 generation，不一致直接丢弃（不写任何状态）。
       * @param {boolean} clear - 是否先清空旧目录（仅连接换代用；草稿不受影响）。
       */
      ModelPoolController.prototype.loadCatalog = function (clear) {
        var self = this;
        this.catalogGeneration += 1;
        var generation = this.catalogGeneration;
        // 连接换代后旧 Host 的目录不能再显示；普通刷新保留上一份，列表不闪空。
        if (clear === true) {
          this.catalogGroups = [];
          this.catalogFailure = undefined;
        }
        // ctx.remote 是 cordis 服务代理，未 inject 时读属性会直接抛，必须先兜住；
        // 0.3.0（remote.models.catalog）与 0.2.2（remote.session.modelCatalog）
        // 的分支在 resolveModelCatalog 里统一解析，见其注释。
        var catalog = resolveModelCatalog(this.ctx);
        if (!catalog) {
          this.catalogStatus = "error";
          this.catalogFailure = "当前会话不支持模型目录，无法列出候选。";
          this.store.set(this.projection());
          return;
        }
        this.catalogStatus = "loading";
        this.store.set(this.projection());
        // 只有最新一代的响应才允许写状态，旧响应一律丢弃。
        function settle(write) {
          if (generation !== self.catalogGeneration) return;
          write();
          self.store.set(self.projection());
        }
        var pending;
        try {
          pending = catalog.call();
        } catch (error) {
          pending = Promise.reject(error);
        }
        Promise.resolve(pending).then(function (response) {
          settle(function () {
            if (response && response.ok && response.value) {
              self.catalogGroups = response.value.groups || [];
              self.catalogStatus = "ready";
              self.catalogFailure = (response.value.failures || []).length > 0
                ? "部分 provider 读取失败：" + response.value.failures.map(function (f) { return f.name || f.id; }).join("、")
                : undefined;
            } else {
              // 刷新失败保留旧目录，只写状态与原因，用户可手动重试。
              self.catalogStatus = "error";
              self.catalogFailure = "读取模型目录失败。";
            }
          });
        }, function () {
          settle(function () {
            self.catalogStatus = "error";
            self.catalogFailure = "读取模型目录失败。";
          });
        });
      };

      /**
       * 订阅 Host 侧的模型输入变化事件，全部触发同一次目录刷新。
       *
       * `ctx.remote.$on` 在无转发能力的环境会抛
       * `client api: forwarded events require interactions=answer`，
       * 所以逐条包 try/catch：订阅不可用时退化为「只有手动重试」，
       * 绝不能让设置页构造失败。
       */
      ModelPoolController.prototype.subscribeCatalog = function () {
        var self = this;
        function bindRemote(event) {
          return function () {
            return self.ctx.remote.$on(event, function () { self.loadCatalog(false); });
          };
        }
        for (var i = 0; i < CATALOG_EVENTS.length; i++) {
          this.listenCatalog(bindRemote(CATALOG_EVENTS[i]));
        }
        // 连接换代（Host 重启/重连）：旧目录已失效，清空缓存后重拉。
        this.listenCatalog(function () {
          return self.ctx.on("connection/reset", function () { self.loadCatalog(true); });
        });
      };

      /**
       * 挂一条订阅并把摘除函数收进 catalogDisposers；订阅不可用时静默跳过。
       * @param {function(): function} register - 执行订阅，返回 disposer。
       */
      ModelPoolController.prototype.listenCatalog = function (register) {
        try {
          var off = register();
          if (typeof off === "function") this.catalogDisposers.push(off);
        } catch (error) {
          // 静默降级：手动「重试」仍然可用。
        }
      };

      /** 确保草稿存在（基于当前生效值）。 */
      ModelPoolController.prototype.beginDraft = function () {
        if (this.draft === undefined) {
          this.draft = this.currentPools().map(function (item) {
            return {
              provider: item.provider, model: item.model,
              maxConcurrent: item.maxConcurrent, weight: item.weight,
              peerGroup: item.peerGroup
            };
          });
        }
        return this.draft;
      };

      /** 勾选/取消一个候选。 */
      ModelPoolController.prototype.toggleRow = function (key) {
        if (this.saving) return;
        if (this.scope.getSnapshot().writable === false) return;
        var draft = this.beginDraft();
        for (var i = 0; i < draft.length; i++) {
          if (poolKey(draft[i].provider, draft[i].model) === key) {
            draft.splice(i, 1);
            this.failed = false;
            this.store.set(this.projection());
            return;
          }
        }
        var route = parsePoolKey(key);
        draft.push({
          provider: route.provider, model: route.model,
          maxConcurrent: DEFAULT_MAX_CONCURRENT, weight: 1, peerGroup: 0
        });
        this.failed = false;
        this.store.set(this.projection());
      };

      /** 改某个候选的并发上限。 */
      ModelPoolController.prototype.setLimit = function (key, value) {
        if (this.saving) return;
        var draft = this.beginDraft();
        for (var i = 0; i < draft.length; i++) {
          if (poolKey(draft[i].provider, draft[i].model) !== key) continue;
          var n = Number(value);
          if (!Number.isInteger(n) || n < 1) return;
          draft[i].maxConcurrent = n;
          this.failed = false;
          this.store.set(this.projection());
          return;
        }
      };

      /** 改某个候选的权重（比例或优先级，语义随策略）。 */
      ModelPoolController.prototype.setWeight = function (key, value) {
        if (this.saving) return;
        var draft = this.beginDraft();
        for (var i = 0; i < draft.length; i++) {
          if (poolKey(draft[i].provider, draft[i].model) !== key) continue;
          var n = Number(value);
          if (!Number.isInteger(n) || n < 1) return;
          draft[i].weight = n;
          this.failed = false;
          this.store.set(this.projection());
          return;
        }
      };

      /**
       * 改某个候选的同级组。
       *
       * 合法值是 ≥0 的整数；空输入不落库——否则用户清空输入框会立刻变成 0
       * 并回填「0」，没法把旧值删掉重输。0 与「独占一组」同义。
       */
      ModelPoolController.prototype.setPeerGroup = function (key, value) {
        if (this.saving) return;
        if (String(value).trim() === "") return;
        var draft = this.beginDraft();
        for (var i = 0; i < draft.length; i++) {
          if (poolKey(draft[i].provider, draft[i].model) !== key) continue;
          var n = Number(value);
          if (!Number.isInteger(n) || n < 0) return;
          draft[i].peerGroup = n;
          this.failed = false;
          this.store.set(this.projection());
          return;
        }
      };

      ModelPoolController.prototype.discard = function () {
        if (this.saving) return;
        this.draft = undefined;
        this.failed = false;
        this.actions.discard();
        this.store.set(this.projection());
      };      /**
       * 提交：池数组走 scope.mutate 直接写，策略标量交给 SettingsFormModel 自己 save。
       *
       * actions() 只暴露 edit/resetField/discard，没有读取待提交队列的入口，
       * 所以两者必须分开提交——表单模型管标量，控制器管数组。
       */
      ModelPoolController.prototype.save = function () {
        var self = this;
        var snapshot = this.scope.getSnapshot();
        if (this.saving || !snapshot || snapshot.writable === false) return;

        var poolsDirty = this.isDirty();
        var shell = this.form.shell();
        if (!poolsDirty && shell.dirty !== true) return;

        this.saving = true;
        this.failed = false;
        this.store.set(this.projection());

        // 顺序关键：必须先 form.save()（标量 staged）再 scope.mutate（数组）。
        // SettingsFormModel.save 显式携带创建时捕获的 baseline.revision 提交；
        // 若先 mutate 数组，namespace revision 已递增，form.save 必撞
        // settings/conflict 乐观锁——「同时改策略+权重再保存」必现。
        // form.save 成功后 scope 快照随之刷新，随后的 mutate 用新 revision。
        var formWriting = this.form.shell().dirty === true
          ? Promise.resolve(this.form.save()).then(function () {
            return self.form.shell().failed !== true;
          }, function () {
            return false;
          })
          : Promise.resolve(true);

        var writing = formWriting.then(function (formOk) {
          if (!formOk) return false;
          if (!poolsDirty) return true;
          return Promise.resolve(self.scope.mutate([{
            op: "set",
            path: ["pools"],
            value: self.desiredPools().map(function (item) {
              return {
                provider: item.provider, model: item.model,
                maxConcurrent: item.maxConcurrent, weight: item.weight,
                peerGroup: item.peerGroup
              };
            })
          }])).then(function () { return true; }, function () { return false; });
        });

        writing.then(function (ok) {
          if (!ok) {
            self.saving = false;
            self.failed = true;
            self.store.set(self.projection());
            return undefined;
          }
          if (poolsDirty) self.draft = undefined;
          return true;
        }).then(function (settled) {
          if (settled === undefined) return;
          self.saving = false;
          self.failed = settled === false;
          self.store.set(self.projection());
        }, function () {
          self.saving = false;
          self.failed = true;
          self.store.set(self.projection());
        });
      };

      ModelPoolController.prototype.inject = function () {
        var self = this;
        // actions 提供 edit/resetField/discard；save 由本控制器接管（要连带写数组）。
        return Object.assign({}, this.actions, {
          hooks: { modelPool: this.store },
          setEnabled: function (enabled) { void self.scope.set("enabled", enabled); },
          toggleRow: function (key) { self.toggleRow(key); },
          setLimit: function (key, value) { self.setLimit(key, value); },
          setWeight: function (key, value) { self.setWeight(key, value); },
          setPeerGroup: function (key, value) { self.setPeerGroup(key, value); },
          retryCatalog: function () { self.loadCatalog(false); },
          save: function () { self.save(); },
          discard: function () { self.discard(); }
        });
      };

      ModelPoolController.prototype.dispose = function () {
        // 递增 generation：销毁后在飞的目录响应一律丢弃，不再回写 store。
        this.catalogGeneration += 1;
        var disposers = this.catalogDisposers;
        this.catalogDisposers = [];
        // 逐条兜住：某条订阅摘除失败不该阻断后面的清理。
        for (var i = 0; i < disposers.length; i++) {
          try {
            disposers[i]();
          } catch (error) {
            // 订阅已失效或重复摘除，忽略。
          }
        }
        if (this.unsubscribe) this.unsubscribe();
        this.form.dispose();
      };

      // 存储值是英文枚举（写进 cordis.patch.yml，后端 STRATEGIES 匹配），
      // 界面显示中文；下拉项里保留英文键名便于与 YAML 对照。
      // 注意：LABELS 与 DESC 是两个独立对象，新策略必须两处都加，
      // 漏一处设置页会出现「有名字没说明」或「有说明没名字」的空白。
      var STRATEGY_LABELS = {
        "fewest-active": "占用最少优先",
        "least-recently-used": "最久未用优先",
        "strict-priority": "严格主备",
        "tier-balanced": "同级均衡"
      };
      var STRATEGY_DESC = {
        "fewest-active": "按 占用÷权重 比值最小派发，稳态占用趋近权重比例",
        "least-recently-used": "挑最久未被占用的候选（权重不生效）",
        "strict-priority": "权重即优先级：高者未占满绝不轮到低者",
        "tier-balanced": "同级组相同的候选之间均衡分派，组间仍按优先级"
      };

      /**
       * 按策略决定两个输入框是否可编辑。
       *
       * 语义与主池的 `balanced` 相反：tier-balanced 要用 weight（组间优先级
       * 靠它），但同级组字段只在 tier-balanced 下有意义。用一张判定表返回两个
       * 布尔，避免在渲染处散落「两个独立布尔拼四种组合」——那种写法加策略就漏。
       * 子池没有 `balanced` 策略，保留该分支是为了与主池共用同一套规则。
       * @param {string} strategy - 当前策略值。
       * @returns {{weight: boolean, peerGroup: boolean}} 两列是否可编辑。
       */
      function inputEditability(strategy) {
        return {
          weight: strategy !== "balanced",
          peerGroup: strategy === "tier-balanced"
        };
      }

      /**
       * 分配策略下拉。
       *
       * 只有两个合法值，用下拉而不是文本框：schema 已是 z.string()，文本框
       * 能填进任意脏值（合法性只剩 apply 兜底）。选择即写入表单暂存，与文本
       * 字段共用 staged/save 机制；overridden 时提供恢复默认。
       */
      function StrategyPicker(props) {
        var openState = useState(false);
        var open = openState[0];
        var setOpen = openState[1];
        var field = props.field || {};
        var current = typeof field.text === "string" && field.text !== "" ? field.text : DEFAULT_STRATEGY;
        return jsxs("div", {
          className: "smp-strategy",
          children: [
            jsxs("div", {
              className: "smp-strategyRow",
              children: [
                jsx("span", { className: "smp-label", children: "分配策略" }),
                field.overridden
                  ? jsx("span", { className: "smp-overridden", children: "已覆盖" })
                  : null,
                jsx(primitives.Menu, {
                  open: open,
                  onClose: function () { setOpen(false); },
                  items: STRATEGIES.map(function (id) {
                    return {
                      id: id,
                      label: jsxs("span", {
                        className: "smp-strategyItem",
                        children: [
                          jsx("span", { className: "smp-strategyName", children: STRATEGY_LABELS[id] }),
                          jsxs("span", { className: "smp-strategyDesc", children: [
                            id + " · " + STRATEGY_DESC[id]
                          ] })
                        ]
                      })
                    };
                  }),
                  selectedId: current,
                  onSelect: function (id) {
                    setOpen(false);
                    props.onEdit("strategy", id);
                  },
                  align: "start",
                  portal: true,
                  anchor: jsxs("button", {
                    type: "button",
                    id: "smp-strategy",
                    className: "smp-strategyBtn",
                    "aria-haspopup": "menu",
                    "aria-expanded": open,
                    "data-smp-strategy": current,
                    disabled: props.disabled,
                    onClick: function () { setOpen(function (v) { return !v; }); },
                    children: [
                      jsx("span", { children: STRATEGY_LABELS[current] ?? current }),
                      jsx(primitives.IconChevronDownOutlineRegular, { className: "smp-strategyChevron" })
                    ]
                  })
                }),
                field.overridden
                  ? jsx("button", {
                    type: "button",
                    className: "smp-reset",
                    disabled: props.disabled,
                    onClick: function () { props.onReset("strategy"); },
                    children: "恢复默认"
                  })
                  : null
              ]
            }),
            jsx("p", { className: "smp-hint", children: "fewest-active：挑当前占用数最少的候选；least-recently-used：挑最久未被占用的候选；tier-balanced：同级组内按累计指派次数均衡，组间按权重（组内取成员最大权重）。" })
          ]
        });
      }

      function ModelPoolSettings(props) {
        var state = props.useModelPool(function (snapshot) { return snapshot; });
        var disabled = !state.writable || state.saving;
        // 当前策略以表单暂存值为准（选择即写入暂存），空值回落后端默认策略。
        var currentStrategy = state.strategy && typeof state.strategy.text === "string"
          && state.strategy.text !== "" ? state.strategy.text : DEFAULT_STRATEGY;
        var editable = inputEditability(currentStrategy);
        // 置灰提示按策略分开：tier-balanced 下说明它怎么分，其它策略下说明
        // 这个字段当前不参与分配——避免用户以为填了却没生效。
        var peerGroupHint = currentStrategy === "tier-balanced"
          ? "同级组相同的候选之间均衡分派，组间仍按优先级"
          : "仅同级均衡策略使用同级组";

        var listChildren = [];
        // 刷新期间保留上一份目录（groups 非空就不显示 loading），
        // 只有首屏还没拿到过任何目录时才提示，避免列表闪空。
        if (state.catalogPending === true) {
          listChildren.push(jsx("p", { className: "smp-empty", children: "正在读取模型目录…" }, "loading"));
        } else if (state.groups.length === 0) {
          listChildren.push(jsx("p", {
            className: "smp-empty",
            children: state.catalogStatus === "error" ? "模型目录读取失败。" : "模型目录为空。"
          }, "empty"));
        } else {
          for (var g = 0; g < state.groups.length; g++) {
            var group = state.groups[g];
            var rows = [];
            for (var r = 0; r < group.rows.length; r++) {
              var row = group.rows[r];
              rows.push(jsxs("div", {
                className: "smp-row",
                "data-smp-row": row.key,
                "data-smp-selected": row.selected ? "true" : "false",
                children: [
                  jsx("input", {
                    type: "checkbox",
                    className: "smp-check",
                    checked: row.selected,
                    "aria-label": row.name,
                    disabled: disabled,
                    onChange: function (key) {
                      return function () { props.toggleRow(key); };
                    }(row.key)
                  }),
                  jsxs("div", {
                    className: "smp-rowMain",
                    onClick: disabled ? undefined : function (key) {
                      return function () { props.toggleRow(key); };
                    }(row.key),
                    children: [
                      jsx("span", { className: "smp-model", children: row.name }),
                      jsx("span", {
                        className: "smp-route",
                        children: row.stale ? row.provider + "/" + row.model + "（已下线）" : row.provider + "/" + row.model
                      })
                    ]
                  }),
                  row.selected
                    ? jsxs("label", {
                      className: "smp-limit",
                      title: "权重：占用最少策略下=期望占用占比，同级均衡/严格主备下=优先级（大者优先）；同级组：仅同级均衡策略生效",
                      children: [
                        jsx("span", { children: "权重" }),
                        jsx("input", {
                          className: "smp-num",
                          type: "number",
                          min: 1,
                          step: 1,
                          value: String(row.weight),
                          // balanced 不用 weight；tier-balanced 反而要靠它排组间优先级。
                          disabled: disabled || !editable.weight,
                          "data-smp-weight": row.key,
                          onChange: function (key) {
                            return function (event) { props.setWeight(key, event.currentTarget.value); };
                          }(row.key)
                        }),
                        jsx("span", { title: peerGroupHint, children: "同级组" }),
                        jsx("input", {
                          className: "smp-num",
                          type: "number",
                          min: 0,
                          step: 1,
                          value: String(row.peerGroup),
                          // 同级组只在 tier-balanced 下参与分配，其它策略置灰。
                          disabled: disabled || !editable.peerGroup,
                          title: peerGroupHint,
                          "data-smp-peer-group": row.key,
                          onChange: function (key) {
                            return function (event) { props.setPeerGroup(key, event.currentTarget.value); };
                          }(row.key)
                        }),
                        jsx("span", { children: "并发上限" }),
                        jsx("input", {
                          className: "smp-num",
                          type: "number",
                          min: 1,
                          step: 1,
                          value: String(row.maxConcurrent),
                          disabled: disabled,
                          "data-smp-limit": row.key,
                          onChange: function (key) {
                            return function (event) { props.setLimit(key, event.currentTarget.value); };
                          }(row.key)
                        })
                      ]
                    }, "limit")
                    : null
                ]
              }, row.key));
            }
            listChildren.push(jsxs("div", {
              className: "smp-group",
              children: [
                jsx("span", { className: "smp-provider", children: group.name }),
                rows
              ]
            }, group.id));
          }
        }

        var children = [
          jsxs("label", {
            className: "smp-toggle",
            children: [
              jsx("span", { children: "启用子代理模型池" }),
              jsx(primitives.Switch, {
                checked: state.enabled,
                label: "启用子代理模型池",
                disabled: disabled,
                onChange: props.setEnabled
              })
            ]
          }, "enabled"),
          jsx(StrategyPicker, {
            field: state.strategy,
            disabled: disabled,
            onEdit: props.edit,
            onReset: props.resetField
          }, "strategy"),
          jsxs("div", {
            className: "smp-control",
            children: [
              jsx("span", { className: "smp-label", children: "候选模型" }),
              jsx("p", {
                className: "smp-hint",
                children: "勾选即加入池。权重默认 1：占用最少策略下=期望占用占比，同级均衡/严格主备下=优先级（大者优先）。同级组默认 0（独占一组），仅同级均衡策略生效：同组内按累计指派次数轮转，组间仍按权重。并发上限=可同时被几个子代理占用，默认 " + DEFAULT_MAX_CONCURRENT + "。全部占满时回退父会话路由。"
              }),
              jsx("div", { className: "smp-pool", "data-smp-pool": true, children: listChildren }),
              jsx("p", { className: "smp-summary", children: state.summary }),
              state.catalogFailure
                ? jsxs("p", {
                  className: "smp-error",
                  children: [
                    state.catalogFailure,
                    " ",
                    jsx("button", { type: "button", onClick: props.retryCatalog, children: "重试" })
                  ]
                })
                : null
            ]
          }, "pools")
        ];

        return jsxs("section", {
          className: "smp-settings",
          "data-subagent-model-pool-settings": true,
          children: [
            jsxs("header", {
              className: "smp-header",
              children: [
                jsx("h3", { className: "smp-title", children: "子代理模型池" }),
                jsx("p", {
                  className: "smp-description",
                  children: "在多个候选模型间按并发占用分配子代理；每个子代理派发后模型锁定。"
                })
              ]
            }),
            jsx(primitives.SettingsForm, {
              labels: LABELS,
              state: state,
              onSave: props.save,
              onDiscard: props.discard,
              children: children
            })
          ]
        });
      }

      function registerSettings(ctx) {
        var scope = ctx.configForms.get(SETTINGS_NS);
        var controller = new ModelPoolController(scope, ctx);
        ctx.effect(function () { return function () { controller.dispose(); }; }, "subagent-model-pool: 配置表单");
        ctx.effect(function () {
          return ctx.configForms.whileServed([SETTINGS_NS], function () {
            return ctx.slots.inject("settings.section", function () {
              return ctx.slots.register({
                name: "settings.section",
                id: SETTINGS_NS,
                order: 81,
                label: "子代理模型池",
                inject: function () { return controller.inject(); }
              }, ModelPoolSettings);
            });
          });
        }, "subagent-model-pool: 顶层设置入口");
      }

      // ---- 统计视图 ----
      //
      // 形态：侧栏面板（sidebar.panellist）+ 独立主页面（main 槽 keyed）。
      // 先例是内置的「插件管理」页与「任务」页（dsh-client-ui-plugin-manager /
      // dsh-client-ui-schedule）：两者都是 slots.inject("main") 挂一个 keyed
      // 主页面，再用 slots.inject("sidebar.panellist") 挂侧栏图标。
      //
      // 数据来源：Host 半注册的 Connection 精确 Fetch 路由
      // `/api/subagent-pool.stats`（服务端 index.js 的 STATS_PATH）。
      // 走 Connection 的理由：Host/Origin 围栏与浏览器会话鉴权已经现成，
      // 第三方插件自己开 HTTP 路由等于重写一遍鉴权。

      /** 统计面板的 id（同时是 main 槽的 key 与侧栏条目 id）。 */
      var PANEL_ID = "subagent-model-pool";

      /** 统计快照的取数路由（浏览器相对路径，与内置 deliverables 同款写法）。 */
      var STATS_ROUTE = "api/subagent-pool.stats";

      /** 三种统计口径。 */
      var MODES = ["tokens", "requests", "assignments"];

      /** 路由配色：t0 蓝 / t1 绿 / t2 橙 / t3 紫（与 DSH 内置统计表同族）。 */
      var TONE_COLORS = {
        t0: "var(--smpv-accent)",
        t1: "var(--smpv-ok)",
        t2: "var(--dsw-alias-state-warning-primary,#c77d0a)",
        t3: "#8a63d2",
        // 回退路由（池无候选，子代理退回父路由）：灰色，与池内区分。
        fb: "var(--dsw-alias-label-tertiary,#adb2b8)"
      };

      // 设计系统（照 DSH 前端的变量与断点写，不自造颜色）：
      //   字号阶梯 22 / 13 / 11 / 10 —— 主数字、区块标题、正文、眉题标签
      //   间距节奏 4 / 8 / 12 / 20
      //   层级靠字号与留白建立，不靠边框——边框加多了就碎、就显得业余
      //   任何颜色只用 DSH 别名变量，双主题自动成立
      var STATS_CSS = [
        // 页面自己滚：DSH 的全局面板槽（.pI_x6G_mainPanel → centerCol → frame）
        // 整条链都是 overflow:hidden，document 也不滚——内容超出视口就直接被裁。
                // 三级色阶：用 label-primary 按比例混透明，两个主题自动成立
        // （label-primary 在浅色主题是近黑、深色主题是近白，混出来分别是叠深与叠亮）。
        // interactive-bg-hover 只有 6% 强度，叠在近白的页面底上只差 7/255，等于没画。
        ".smpv-page{display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;overflow-y:auto;overscroll-behavior-y:contain;-webkit-overflow-scrolling:touch;padding:18px 24px 24px;--smpv-tint-1:color-mix(in srgb,var(--dsw-alias-label-primary) 4%,transparent);--smpv-tint-2:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent);--smpv-tint-3:color-mix(in srgb,var(--dsw-alias-label-primary) 13%,transparent);--smpv-ok:#0b7a3b;--smpv-accent:var(--dsw-alias-accent,#2f6bff);--smpv-mono:var(--dsw-font-mono,ui-monospace,Menlo,monospace)}",
        // --dsw-alias-accent 与 --dsw-font-mono 在 DSH 0.2.2-rc.1 里**未定义**
        // （实测取值为空串），所有 var(..., fallback) 一直在吃硬编码兜底。
        // 收成 --smpv-accent / --smpv-mono 集中定义：将来 DSH 补上这两个别名，
        // 这里自动跟着走，不用满文件改。
        // 成功色：DSH 的 --dsw-alias-state-success-primary 在**两套主题里都是**
        // #22c55e，浅色白底只有 2.28:1——AA 要求 4.5，连非文本 3 都不到。
        // 改用主题标记分两套：浅色压深到 5.44:1，深色沿用 DSH 原值（8.00:1）。
        "body[data-ds-dark-theme] .smpv-page{--smpv-ok:#22c55e}",
        // color-mix 要 Chrome 111+ / Safari 16.2+ / Firefox 113+。不支持时自定义
        // 属性非法 → 全部退化成 transparent：切换器选中态、进度条轨道、胶囊底、
        // 槽位方块会一起消失。用固定 rgba 兜底，代价是不再跟随主题的精确明度。
        "@supports not (color:color-mix(in srgb,red,blue)){",
        ".smpv-page{--smpv-tint-1:rgba(0,0,0,.05);--smpv-tint-2:rgba(0,0,0,.09);--smpv-tint-3:rgba(0,0,0,.14)}",
        "body[data-ds-dark-theme] .smpv-page{--smpv-tint-1:rgba(255,255,255,.06);--smpv-tint-2:rgba(255,255,255,.10);--smpv-tint-3:rgba(255,255,255,.16)}",
        "}",
        // 标题区：标题压在左、控件压在右，底部一条极淡分隔线收口。
        // flex:none —— 它是 .smpv-page 的直接 flex 子项（主轴竖直），现在靠
        // min-height:auto 隐式兜底压不动；写死更稳，将来往标题区塞定高/裁切
        // 元素也不会把整行挤没。
        ".smpv-head{display:flex;flex:none;align-items:center;justify-content:space-between;gap:16px;padding-bottom:14px;border-bottom:.5px solid var(--dsw-alias-border-l1)}",
        ".smpv-title{margin:0;font-size:13px;line-height:18px;font-weight:600;letter-spacing:.01em;color:var(--dsw-alias-label-primary)}",
        ".smpv-headLine{display:flex;align-items:baseline;gap:10px;min-width:0}",
        ".smpv-updated{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}",
        ".smpv-actions{display:flex;align-items:center;gap:10px;margin-left:auto}",

        // ===== 分段控件 =====
        // 容器无边框无底色，每个按钮自带完整圆角 pill——容器加圆角再 overflow:hidden
        // 会把选中块的直角裁成半方半圆。
        ".smpv-switch{display:inline-flex;align-items:center;gap:2px;position:relative}",
        // 字重固定 500：选中态只换底色与字色。改字重会改变文字宽度，
        // 切换时按钮「拉长又缩小」（踩过两次）。
        ".smpv-switchBtn{position:relative;border:0;background:0;padding:5px 11px;font-family:inherit;font-size:11px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:color .16s ease,background-color .16s ease;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;border-radius:999px}",
        ".smpv-switchBtn:hover:not(.on){color:var(--dsw-alias-label-primary);background:var(--smpv-tint-2)}",
        // 选中态：DSH 侧栏选中项的语言——淡底 + 主字色。不用反色（浅色主题下会变纯黑块，
        // 在一堆白卡片里视觉重量过重），也不用品牌实心（过于抢眼，和进度条抢注意力）。
        ".smpv-switchBtn.on{background:var(--smpv-tint-3);color:var(--dsw-alias-label-primary);font-weight:500}",
        ".smpv-switchBtn:focus-visible{outline:1px solid var(--smpv-accent);outline-offset:1px}",

        // ===== 刷新按钮 =====
        ".smpv-refresh{display:inline-flex;align-items:center;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:0;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:11px;line-height:16px;font-weight:500;padding:5px 12px;cursor:pointer;transition:background-color .16s ease,color .16s ease,border-color .16s ease}",
        ".smpv-refresh:hover{background:var(--smpv-tint-2);color:var(--dsw-alias-label-primary)}",
        ".smpv-refresh:active{transform:translateY(.5px)}",
        ".smpv-refresh[aria-busy=true]{cursor:progress}",
        ".smpv-refresh:focus-visible{outline:1px solid var(--smpv-accent);outline-offset:1px}",
        // spinner 放在零宽槽位里绝对定位——参与布局会把按钮撑宽 18px。
        ".smpv-refreshSlot{position:relative;width:0;height:12px;flex:none}",
        // 外层淡入淡出、内层旋转：两层分开，transform 不互相打架。
        ".smpv-spinWrap{position:absolute;left:5px;top:0;width:12px;height:12px;opacity:0;transform:scale(.7);transition:opacity .2s ease-out,transform .2s cubic-bezier(.2,.8,.3,1)}",
        ".smpv-spinWrap[data-on=true]{opacity:1;transform:scale(1)}",
        // 匀速 1 秒一圈：线性是唯一没有顿挫感的旋转曲线。
        ".smpv-spinWrap[data-on=false] .smpv-spin{animation:none}",
        ".smpv-spin{display:block;width:12px;height:12px;border-radius:50%;border:1.5px solid transparent;border-top-color:var(--smpv-accent);border-right-color:var(--smpv-accent);animation:smpv-spin 1s linear infinite}",
        "@keyframes smpv-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}",
        "@media (prefers-reduced-motion:reduce){.smpv-spin{animation:smpv-halo 2.4s ease-in-out infinite;border-right-color:transparent}}",
        "@keyframes smpv-pulse{0%,100%{opacity:.35}50%{opacity:1}}",
        "@media (prefers-reduced-motion:reduce){.smpv-spinWrap{transition:none}}",

        // 数据刷新时整块淡入，避免生硬替换。
        ".smpv-body{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;animation:smpv-fade .28s cubic-bezier(.2,.7,.3,1)}",
        "@keyframes smpv-fade{from{opacity:.35}to{opacity:1}}",
        "@media (prefers-reduced-motion:reduce){.smpv-body,.smpv-cards,.smpv-panel{animation:none}}",

        // ===== 指标条 =====
        // 四组指标装进一个整体容器，格间用极淡竖线分隔。
        // 不用「八张等宽小卡片」——那样每个数字权重相同，看不出主次，是最典型的业余感来源。
        // flex:none —— 指标条**永远不许被压缩**。
        // 背景：.smpv-body 是 flex column，里面的三块（指标条 / 双栏 / 会话明细）
        // 默认 flex-shrink:1。会话记录一多，明细表内容变高，flex 分配先把
        // 指标条挤扁——实测 200 条会话时指标条从 104px 被压到 4px，
        // 「509M」这个数字整体被裁在容器外（可见高度 -27px，等于看不见）。
        // 会话明细才是唯一该伸缩的那块，所以给它显式 flex:1 1 0%，
        // 其余全部 flex:none。
        ".smpv-cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:1fr;flex:none;margin:20px 0;border-radius:12px;border:.5px solid var(--dsw-alias-border-l2);overflow:hidden}",
        ".smpv-card{padding:12px 16px;min-width:0;position:relative}",
        // 竖分隔线：用伪元素画，不影响 grid 列宽。
        ".smpv-card+.smpv-card:before{content:'';position:absolute;left:0;top:12px;bottom:12px;border-left:.5px solid var(--dsw-alias-border-l2)}",
        ".smpv-cardK{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:15px;font-weight:500;letter-spacing:.03em;margin-bottom:5px}",
        // 主数字 22px：仪表盘的重点必须一眼看到，15px 撑不起来。
        ".smpv-cardV{font-family:var(--smpv-mono);font-variant-numeric:tabular-nums;font-size:22px;line-height:26px;font-weight:600;letter-spacing:-.01em;color:var(--dsw-alias-label-primary)}",
        // 副文本把细项并进同一格，避免拆成一堆等权重的小卡。
        // 副文本固定两行高：Token 格四项、异常格两项，高度不一致会让指标条底部参差。
        ".smpv-cardSub{margin-top:4px;min-height:30px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:15px}",
        // 空态（还没取到数据，四格都没有副文本）不留这 30px：桌面端靠
        // grid-auto-rows:1fr 仍被拉齐、视觉零变化，手机上省掉一整行空白。
        ".smpv-cardSub:empty{min-height:0}",
        // 两列微网格：四项排成 2×2，比一行塞四项换行更整齐。
        ".smpv-buckets{display:grid;grid-template-columns:auto auto;gap:0 10px;justify-content:start}",
        ".smpv-buckets>span{white-space:nowrap;font-variant-numeric:tabular-nums}",

        // ===== 区块 =====
        // 无边框、无底色，靠眉题 + 留白分区。加框会让每个区块都变成盒子，页面就碎了。
        // flex:none —— 双栏区同样不许被压缩（路由分布的数字比会话表更重要，
        // 不该被表格挤没）。理由同 .smpv-cards。
        ".smpv-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px;flex:none;margin-bottom:20px}",
        ".smpv-panel{min-width:0;animation:smpv-fade .18s ease-out}",
        // 眉题：小、淡、带字距——典型的仪表盘分区标题。
        ".smpv-panelHead{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 10px}",
        ".smpv-panelHead .smpv-panelTitle{margin:0}",
        ".smpv-sortNote{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);white-space:nowrap}",
        ".smpv-attribution{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);white-space:nowrap}",
        ".smpv-panelTitle{font-size:11px;line-height:15px;font-weight:600;letter-spacing:.05em;color:var(--dsw-alias-label-secondary);margin:0 0 10px;display:flex;align-items:center;gap:8px}",
        ".smpv-modeTag{font-weight:500;font-size:11px;line-height:15px;letter-spacing:0;padding:0 6px;border-radius:999px;color:var(--dsw-alias-label-secondary);background:var(--smpv-tint-2)}",

        // ===== 路由分布 =====
        ".smpv-stack{margin:0 0 10px}",
        // 轨道加淡描边：浅色主题下 bg-layer 全是白色，纯填充在白卡片上看不见。
        ".smpv-bar{height:6px;border-radius:999px;background:var(--smpv-tint-2);display:flex;overflow:hidden}",
        ".smpv-barI{display:block;height:100%;flex:0 0 auto;transition:width .3s cubic-bezier(.2,.8,.3,1)}",
        ".smpv-barGap{display:block;width:2px;height:100%;flex:none;background:var(--dsw-alias-bg-base,#fff)}",
        ".smpv-barI.fb{opacity:.6}",
        ".smpv-route{display:grid;grid-template-columns:8px minmax(0,1fr) auto auto;gap:9px;align-items:center;padding:4px 0}",
        ".smpv-dot{width:8px;height:8px;border-radius:2px;display:inline-block;flex:none}",
        ".smpv-routeLabel{font-size:11px;line-height:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}",
        ".smpv-routeLabel b{font-weight:600;font-family:var(--smpv-mono)}",
        ".smpv-routeLabel span{color:var(--dsw-alias-label-tertiary)}",
        ".smpv-routeNums{font-family:var(--smpv-mono);font-variant-numeric:tabular-nums;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);text-align:right;white-space:nowrap}",
        ".smpv-routeNums b{color:var(--dsw-alias-label-primary);font-weight:600}",
        ".smpv-route.fallback .smpv-routeLabel b{font-weight:500;color:var(--dsw-alias-label-secondary)}",
        // 回退标签：小字 pill，和眉题同族。
        ".smpv-fbTag{font-size:11px;line-height:15px;padding:0 5px;border-radius:999px;color:var(--dsw-alias-label-secondary);background:var(--smpv-tint-2);flex:none}",

        // ===== 池占用 =====
        ".smpv-slotRow{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:10px;align-items:center;padding:5px 0}",
        ".smpv-slots{display:flex;gap:3px;align-items:center;flex-wrap:wrap}",
        ".smpv-slot{width:14px;height:14px;border-radius:4px;background:var(--smpv-tint-2);border:.5px solid transparent}",
        // 空闲槽位靠描边表达「存在但空」——浅色主题下纯填充不可见。
        ".smpv-slot.idle{border-color:var(--dsw-alias-border-l2)}",
        ".smpv-slot.busy{background:var(--smpv-accent)}",
        ".smpv-slot.hot{background:var(--dsw-alias-state-warning-primary,#c77d0a)}",
        ".smpv-slot.down{background:var(--dsw-alias-state-error-primary,#d5393a)}",
        // 状态：小圆点 + 文字，比纯色文字更克制。
        ".smpv-state{display:inline-flex;align-items:center;gap:5px;font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);white-space:nowrap}",
        ".smpv-state:before{content:'';width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}",
        ".smpv-state.ok{color:var(--smpv-ok)}",
        ".smpv-state.busy{color:var(--dsw-alias-label-primary)}",
        ".smpv-state.hot{color:var(--dsw-alias-state-warning-primary,#c77d0a)}",
        ".smpv-state.down{color:var(--dsw-alias-state-error-primary,#d5393a)}",
        ".smpv-slotNum{font-family:var(--smpv-mono);font-variant-numeric:tabular-nums;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap}",

        // ===== 会话明细 =====
        // 撑满剩余高度、表头吸顶——否则宽屏下页面下半截全是空白。
        // flex:1 1 0% —— 会话明细是唯一允许伸缩的块：记录变多时它自己滚，
        // 上方的指标条与双栏区保持原尺寸（见 .smpv-cards 的说明）。
        // flex-basis:0 而不是 auto —— auto 会把明细表的内容高度当成基准，
        // 内容一多就把同级的指标条挤扁（就是这条 bug 的根）。
        ".smpv-sessions{display:flex;flex-direction:column;flex:1 1 0%;min-height:180px}",
        ".smpv-tableWrap{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior-y:contain}",
        ".smpv-table{width:100%;border-collapse:collapse;table-layout:fixed;font-variant-numeric:tabular-nums}",
        ".smpv-table thead th{position:sticky;top:0;z-index:1;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-secondary);font-weight:500;font-size:11px;line-height:15px;letter-spacing:.03em;text-align:left;padding:0 10px 6px;border-bottom:.5px solid var(--dsw-alias-border-l1);white-space:nowrap}",
        ".smpv-table thead th.smpv-num{text-align:right}",
        ".smpv-table tbody td{border-bottom:.5px solid var(--dsw-alias-border-l1);padding:7px 10px;font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle}",
        ".smpv-table tbody tr:last-child td{border-bottom:0}",
        ".smpv-table tbody tr:hover td{background:var(--smpv-tint-1)}",
        ".smpv-sessionTitle{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}",
        // 发起会话：降一档字色——它是上下文，不是主角。
        ".smpv-parentTitle .smpv-sessionTitle{font-weight:400;color:var(--dsw-alias-label-tertiary)}",
                // 运行状态点：进行中带脉冲，已完成是空心圈。用伪元素挂在名字前面，
        // 这样不占列宽——8 列已经很挤了。
        ".smpv-run{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%}",
        ".smpv-run:before{content:'';width:5px;height:5px;border-radius:50%;flex:none;box-sizing:border-box}",
        ".smpv-run.running:before{background:var(--smpv-ok);box-shadow:0 0 0 2px color-mix(in srgb, var(--smpv-ok) 22%, transparent)}",
        ".smpv-run.done:before{border:.5px solid var(--dsw-alias-border-l2);background:transparent}",
        "@media (prefers-reduced-motion:no-preference){.smpv-run.running:before{animation:smpv-halo 2.4s ease-in-out infinite}}",
        "@keyframes smpv-halo{0%,100%{box-shadow:0 0 0 2px color-mix(in srgb, var(--smpv-ok) 22%, transparent)}50%{box-shadow:0 0 0 3.5px color-mix(in srgb, var(--smpv-ok) 10%, transparent)}}",
        ".smpv-num{font-family:var(--smpv-mono);text-align:right;font-size:11px;color:var(--dsw-alias-label-secondary);transition:opacity .14s ease-out}",
        // 请求数是这行最有信息量的数字，给它主字色。
        ".smpv-numLead{color:var(--dsw-alias-label-primary);font-weight:500}",
        ".smpv-table .smpv-routeLabel{font-size:11px;color:var(--dsw-alias-label-secondary)}",

        ".smpv-empty{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;padding:16px 0}",
        ".smpv-err{color:var(--dsw-alias-state-error-primary,#d5393a);font-size:11px;line-height:16px;padding:10px 0}",

        // ===== 移动端 H5（767 / 480 断点 + pointer:coarse 触摸设备）=====
        "@media (max-width:767px){", // 用 max-width 而非范围语法：后者 Safari 16.4 以下不支持，整段规则会被丢弃
        // 底部留足安全区内边距：最后一屏内容不能被视口底边或 iPhone 横条盖住。
        ".smpv-page{padding:14px 14px max(24px,calc(env(safe-area-inset-bottom,0px) + 16px))}",
        ".smpv-head{flex-direction:column;align-items:stretch;gap:10px;padding-bottom:12px}",
        ".smpv-actions{justify-content:space-between;gap:8px;margin-left:0}",
        ".smpv-switch{flex:1;display:flex}",
        ".smpv-switchBtn{flex:1;text-align:center}",
        // 指标条改两列：四格横排在手机上每格只有 60px，数字会截断。
        ".smpv-cards{grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:auto;flex:none;margin:16px 0}",
        ".smpv-card{padding:10px 12px}",
        ".smpv-card:nth-child(odd):before{content:none}",
        ".smpv-card:nth-child(n+3){border-top:.5px solid var(--dsw-alias-border-l1)}",
        ".smpv-cardV{font-size:19px;line-height:24px}",
        ".smpv-grid{grid-template-columns:minmax(0,1fr);gap:20px;margin-bottom:16px}",
        // 手机不撑满：内容本来就长，撑满反而看不到底。
        // flex:none 必须显式写 —— 基础规则是 flex:1 1 0%，在手机上会让会话区
        // 高度算成「剩余空间」（0），而 .smpv-tableWrap 又是 overflow:visible，
        // 200 条会话就溢出绘制到安全区上（实测 sessions 高 0、内容 33540px）。
        ".smpv-sessions{flex:none;min-height:0}",
        ".smpv-tableWrap{overflow:visible}",
        // 表格转卡片列表。
        ".smpv-table,.smpv-table tbody,.smpv-table tbody tr,.smpv-table tbody td{display:block;width:auto}",
        ".smpv-table thead{display:none}",
        ".smpv-table tbody tr{border-bottom:.5px solid var(--dsw-alias-border-l1);padding:9px 0}",
        ".smpv-table tbody tr:last-child{border-bottom:0}",
        ".smpv-table tbody td{border:0;padding:0;display:flex;align-items:baseline;justify-content:space-between;gap:10px}",
        ".smpv-table tbody td::before{content:attr(data-label);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;flex:none}",
        ".smpv-table tbody td:first-child{font-weight:600;padding-bottom:5px;font-size:12px;flex-direction:column;align-items:flex-start;gap:1px}",
        ".smpv-table tbody td:first-child::before{content:none}",
        ".smpv-table tbody td:first-child .smpv-sessionTitle{white-space:normal;overflow-wrap:anywhere}",
        // 数值字段两列排布。
        ".smpv-table tbody tr{display:grid;grid-template-columns:1fr 1fr;column-gap:12px}",
        ".smpv-table tbody td:first-child{grid-column:1/-1}",
        ".smpv-table tbody td.smpv-num{flex-direction:row;align-items:baseline;justify-content:space-between;gap:6px}",
        ".smpv-table tbody td.smpv-num::before{order:0}",
        "}",
        "@media (max-width:480px){",
        ".smpv-cardV{font-size:17px;line-height:22px}",
        ".smpv-cardSub{font-size:9px;line-height:13px}",
        ".smpv-refresh{padding:5px 10px}",
        "}",
        // 触摸设备：点击目标 44px。WCAG 2.2 的 24×24 早满足了，44 是人体工学
        // 建议值——32px 时手指按偏的概率明显变高。用 min-height 撑热区，
        // 不靠加大 padding 撑视觉高度，文字位置不变。
        "@media (pointer:coarse){",
        ".smpv-switchBtn{min-height:44px;padding:5px 14px}",
        ".smpv-refresh{min-height:44px;padding:5px 14px}",
        "}"
      ].join("");
      if (typeof document !== "undefined" && typeof document.querySelector === "function"
        && document.querySelector("style[data-subagent-model-pool-stats-css]") === null) {
        var statsStyle = document.createElement("style");
        statsStyle.setAttribute("data-subagent-model-pool-stats-css", "true");
        statsStyle.textContent = STATS_CSS;
        document.head.appendChild(statsStyle);
      }

      /** 一条路由在某口径下的度量值。 */
      function measureOf(route, mode) {
        if (mode === "requests") return route.requests || 0;
        if (mode === "assignments") return route.assignments || 0;
        return route.totalTokens || 0;
      }

      /**
       * 按口径排序路由并算占比。
       *
       * 分两组：池内候选（inPool）与回退路由（不在池里、但被子代理用到——
       * 池无候选时子代理退回父路由）。两组各自算占比，回退单独一行，
       * 免得它混在池内分布里看起来像池的一部分。
       */
      function rankRoutes(routes, mode) {
        var measured = routes.map(function (route) {
          return Object.assign({}, route, { measure: measureOf(route, mode) });
        });
        var sortFn = function (left, right) {
          return right.measure - left.measure
            || left.provider.localeCompare(right.provider)
            || left.model.localeCompare(right.model);
        };
        var inPool = measured.filter(function (route) { return route.inPool === true; }).sort(sortFn);
        var fallback = measured.filter(function (route) {
          return route.inPool !== true && measureOf(route, mode) > 0;
        }).sort(sortFn);
        // 分母必须只有一个：池内 + 回退的合计。
        // 分组各算 100% 会让两段宽度加起来 200%，压缩后回退段（真实 9%）
        // 被画成近一半——条子和数字说的不是一回事。
        var poolTotal = inPool.reduce(function (sum, route) { return sum + route.measure; }, 0);
        var fallbackTotal = fallback.reduce(function (sum, route) { return sum + route.measure; }, 0);
        var grandTotal = poolTotal + fallbackTotal;
        var toneOf = function (index) { return "t" + (index % 4); };
        var ratioOf = function (route) { return grandTotal === 0 ? 0 : route.measure / grandTotal; };
        var poolRanked = inPool.map(function (route, index) {
          return Object.assign({}, route, {
            tone: toneOf(index),
            ratio: ratioOf(route)
          });
        });
        var fallbackRanked = fallback.map(function (route) {
          return Object.assign({}, route, {
            tone: "fb",
            ratio: ratioOf(route),
            isFallback: true
          });
        });
        return poolRanked.concat(fallbackRanked);
      }

      /** 池槽位图：每个并发槽的状态。 */
      function slotStates(route) {
        var capacity = Math.max(0, route.maxConcurrent || 0);
        var active = Math.max(0, route.active || 0);
        var states = [];
        for (var i = 0; i < capacity; i += 1) {
          if (i < active) states.push((route.probeFailures || 0) > 0 ? "hot" : "busy");
          else states.push("idle");
        }
        return states;
      }

      /** 路由健康状态。 */
      /**
       * 一条候选的占用状态。
       *
       * 「健康」和「空闲」是两件事：2/6 的候选探测正常、也没满载，但它
       * 正在被占用，不能叫空闲。四态：探测失败 > 满载 > 占用中 > 空闲。
       * @param {object} route - 路由统计项。
       * @returns {"down"|"hot"|"busy"|"ok"} 状态。
       */
      function routeHealth(route) {
        if ((route.probeFailures || 0) > 0) return "down";
        var capacity = route.maxConcurrent || 0;
        var active = route.active || 0;
        if (capacity > 0 && active >= capacity) return "hot";
        if (active > 0) return "busy";
        return "ok";
      }

      /** 千分位整数。 */
      function formatCount(value) {
        if (typeof value !== "number" || !isFinite(value)) return "—";
        return Math.round(value).toLocaleString("en-US");
      }

      /** 紧凑 token 数：不足一万原样，超过后用 k / M。 */
      function formatTokens(value) {
        if (typeof value !== "number" || !isFinite(value)) return "—";
        if (value < 1000) return String(Math.round(value));
        if (value < 1000000) {
          var k = value / 1000;
          return (k >= 100 ? Math.round(k) : Math.round(k * 10) / 10) + "k";
        }
        var m = value / 1000000;
        return (m >= 100 ? Math.round(m) : Math.round(m * 10) / 10) + "M";
      }

      /** 百分比（一位小数，去掉多余的 .0）。 */
      function formatPercent(ratio) {
        if (typeof ratio !== "number" || !isFinite(ratio)) return "—";
        var percent = Math.round(ratio * 1000) / 10;
        return (Number.isInteger(percent) ? percent : percent.toFixed(1)) + "%";
      }

      /**
       * 会话列表。
       *
       * 账本只记子代理会话（主代理走自己的路由，不归池管），所以这里
       * 全是子代理，没有父子层级可分——平铺即可。
       */
      /**
       * 明细里没覆盖到的请求数。
       *
       * 账本上限 200 条会话，淘汰后的会话不再出现在明细里，但 `totals` 是
       * 进程内累计、只增不减——两者必然对不上。把这个差值显式说出来，
       * 读者才不会以为表格漏了行。
       * @param {object} totals - 快照里的累计值。
       * @param {Array<object>} sessions - 快照里的会话明细。
       * @returns {number} 未归属的请求数（不为负）。
       */
      function unattributedRequests(totals, sessions) {
        var total = (totals === null || totals === undefined ? 0 : totals.requests) || 0;
        var listed = (sessions === null || sessions === undefined ? [] : sessions).reduce(function (sum, s) {
          return sum + ((s === null || s === undefined ? 0 : s.requests) || 0);
        }, 0);
        return Math.max(0, total - listed);
      }

      function groupSessions(sessions) {
        // 按发起会话聚合排序：同一主会话派出的子代理排在一起，
        // 扫一眼就知道哪个主会话最费、派了多少。
        var sorted = sessions.slice().sort(function (left, right) {
          var lp = left.parentSessionId === undefined ? "" : String(left.parentSessionId);
          var rp = right.parentSessionId === undefined ? "" : String(right.parentSessionId);
          if (lp !== rp) return lp < rp ? -1 : 1;
          // 组内按「显示名」排（label 优先），和表格里看到的一致。
          var lt = left.label ?? left.title ?? "";
          var rt = right.label ?? right.title ?? "";
          return String(lt).localeCompare(String(rt));
        });
        return sorted.map(function (session) {
          return { kind: "session", session: session };
        });
      }

      /** 校验 Host 返回的快照，形状不对就当作不可用。 */
      function parseSnapshot(value) {
        if (value === null || typeof value !== "object") return null;
        if (!Array.isArray(value.routes) || !Array.isArray(value.sessions)) return null;
        if (value.totals === null || typeof value.totals !== "object") return null;
        return value;
      }

      /** 读一次统计快照；失败返回 null。 */
      function readStats(signal) {
        return fetch(STATS_ROUTE, { signal: signal, credentials: "same-origin" })
          .then(function (response) {
            if (!response.ok) return null;
            return response.json().then(parseSnapshot);
          })
          .catch(function () { return null; });
      }

      /** 一张合计卡。 */
      /**
       * 指标格。
       *
       * 大数字 + 眉题标签，可选一行副文本（把相关的细项并进同一格，
       * 避免等权重的小卡片铺满一行、看不出主次）。
       */
      function StatCard(props) {
        return jsx("div", {
          className: "smpv-card" + (props.wide ? " wide" : ""),
          children: [
            jsx("div", { className: "smpv-cardK", children: props.label }),
            jsx("div", { className: "smpv-cardV", children: props.value }),
            // 副文本槽位恒定存在（没内容也留空）：只在部分格子有副文本时，
            // 其余格子会矮一截，手机两列布局下上下行高度不齐。
            jsx("div", { className: "smpv-cardSub", children: props.sub ?? null })
          ]
        });
      }

      /** 口径切换按钮组。 */
      function ModeSwitch(props) {
        var labels = { tokens: "按 Token", requests: "按请求", assignments: "按分配" };
        return jsx("div", {
          className: "smpv-switch",
          role: "group",
          "aria-label": "统计口径",
          children: MODES.map(function (mode) {
            var on = props.mode === mode;
            return jsx("button", {
              key: mode,
              type: "button",
              className: "smpv-switchBtn" + (on ? " on" : ""),
              "aria-pressed": on ? "true" : "false",
              "aria-label": "按" + (mode === "tokens" ? " Token 统计" : mode === "requests" ? "请求数统计" : "分配次数统计"),
              title: on ? "当前口径：" + labels[mode] : "切换到" + labels[mode],
              onClick: function () { props.onChange(mode); },
              children: [
                // 选中态靠底色 + 字色区分，不再加圆点——圆点挤在按钮边缘反而显脏。
                labels[mode]
              ]
            });
          })
        });
      }

      /** 一条路由的「模型 · provider」标签。 */
      function RouteLabel(props) {
        return jsx("span", {
          className: "smpv-routeLabel",
          title: props.route.model + " · " + props.route.provider,
          children: [
            jsx("b", { children: props.route.model }),
            jsx("span", { children: " · " + props.route.provider })
          ]
        });
      }

      /** 路由分布面板：一条堆叠条 + 每条路由一行。 */
      function RoutePanel(props) {
        var rows = props.ranked;
        var visible = rows.filter(function (route) { return route.measure > 0; });
        // 池内与回退分开画：堆叠条也分两段，中间留缝，一眼看出哪部分是回退。
        var poolRows = visible.filter(function (route) { return route.isFallback !== true; });
        var fbRows = visible.filter(function (route) { return route.isFallback === true; });
        var modeText = props.mode === "requests" ? "按请求数" : props.mode === "assignments" ? "按分配次数" : "按 Token";
        return jsx("div", {
          className: "smpv-panel",
          children: [
            jsx("h3", {
              className: "smpv-panelTitle",
              children: [
                "路由分布",
                // 标题里回显当前口径，不看按钮也知道正在按什么统计。
                jsx("span", { className: "smpv-modeTag", children: modeText })
              ]
            }),
            rows.length === 0
              ? jsx("div", { className: "smpv-empty", children: "还没有分配记录。" })
              : jsx("div", {
                className: "smpv-stack",
                children: stack2(poolRows, fbRows)
              }),
            rows.length === 0 ? null : rows.map(function (route) {
              return jsx("div", {
                key: route.provider + "/" + route.model,
                className: "smpv-route" + (route.isFallback === true ? " fallback" : ""),
                children: [
                  jsx("span", {
                    className: "smpv-dot",
                    style: { background: TONE_COLORS[route.tone] }
                  }),
                  jsx(RouteLabel, { route: route }),
                  route.isFallback === true
                    ? jsx("span", { className: "smpv-fbTag", children: "回退" })
                    : null,
                  jsx("span", {
                    className: "smpv-routeNums",
                    children: [
                      jsx("b", {
                        children: props.mode === "requests"
                          ? formatCount(route.measure)
                          : formatTokens(route.measure)
                      }),
                      " · " + formatPercent(route.ratio)
                    ]
                  })
                ]
              });
            })
          ]
        });
      }

      /**
       * 堆叠条：池内段 + 回退段（回退段前留 2px 缝）。
       * @param {object[]} poolRows - 池内路由。
       * @param {object[]} fbRows - 回退路由。
       * @returns {object} 堆叠条节点。
       */
      function stack2(poolRows, fbRows) {
        if (poolRows.length === 0 && fbRows.length === 0) {
          return jsx("div", {
            className: "smpv-bar",
            children: jsx("i", { className: "smpv-barI", style: { width: "100%", background: "var(--smpv-tint-2)" } })
          });
        }
        var seg = function (list, cls) {
          return list.map(function (route) {
            return jsx("i", {
              key: route.provider + "/" + route.model,
              className: "smpv-barI" + cls,
              title: route.model + " · " + route.provider + " " + formatPercent(route.ratio),
              style: { width: (route.ratio * 100).toFixed(2) + "%", background: TONE_COLORS[route.tone] }
            });
          });
        };
        var children = seg(poolRows, "");
        if (fbRows.length > 0) {
          children.push(jsx("i", { key: "__fbgap", className: "smpv-barGap" }));
          children = children.concat(seg(fbRows, " fb"));
        }
        return jsx("div", { className: "smpv-bar", children: children });
      }

      /** 池槽位面板：只列池内候选（池外的路由是主代理自己的模型，不归池管）。 */
      /**
       * 按派发优先级排序池内候选。
       *
       * `strict-priority` 的选法是「在有空闲名额的候选里取 weight 最大的」，
       * 所以 weight 不是分配比例，是顺序。列表第一行就是「只要它没满，
       * 只派给它」那一个。同权重按原配置顺序稳定排序。
       * @param {Array<object>} routes - 池内候选。
       * @returns {Array<object>} 排序后的新数组。
       */
      function sortSlotsByPriority(routes) {
        return routes
          .map(function (route, index) { return { route: route, index: index }; })
          .sort(function (a, b) {
            var aw = typeof a.route.weight === "number" ? a.route.weight : 1;
            var bw = typeof b.route.weight === "number" ? b.route.weight : 1;
            return bw - aw || a.index - b.index;
          })
          .map(function (item) { return item.route; });
      }

      function SlotPanel(props) {
        var labels = { ok: "空闲", busy: "占用中", hot: "满载", down: "探测失败" };
        // strict-priority 下 weight 就是派发顺序：权重最高的先派，只有它并发
        // 满了才轮到下一个。所以行顺序必须按 weight 降序，否则看到的第一行
        // 不是「现在会被派到的那一个」。
        var routes = sortSlotsByPriority(
          props.routes.filter(function (route) { return route.inPool === true; })
        );
        return jsx("div", {
          className: "smpv-panel",
          children: [
            jsx("div", {
              className: "smpv-panelHead",
              children: [
                jsx("h3", { className: "smpv-panelTitle", children: "池占用" }),
                // 行序就是派发顺序（strict-priority 按 weight 降序取第一个），
                // 说一次即可，不必每行塞一个看不懂的序号。
                jsx("span", {
                  className: "smpv-sortNote",
                  children: "按派发优先级"
                })
              ]
            }),
            routes.length === 0
              ? jsx("div", { className: "smpv-empty", children: "模型池为空，先在设置里添加候选。" })
              : routes.map(function (route, index) {
                var states = slotStates(route);
                var health = routeHealth(route);
                return jsx("div", {
                  key: route.provider + "/" + route.model,
                  className: "smpv-slotRow",
                  // weight 不占列宽（8 列已经很挤），放 hover：它是配置里的值，
                  // 需要核对时再看，不需要常驻。
                  title: route.model + " · " + route.provider
                    + "　派发优先级 weight " + (route.weight ?? 1)
                    + "　并发 " + (route.active || 0) + "/" + (route.maxConcurrent || 0),
                  children: [
                    jsx(RouteLabel, { route: route }),
                    jsx("span", {
                      className: "smpv-slots",
                      children: states.map(function (state, slotIndex) {
                        return jsx("i", { key: slotIndex, className: "smpv-slot " + state });
                      })
                    }),
                    jsx("span", {
                      className: "smpv-slotNum",
                      children: (route.active || 0) + "/" + (route.maxConcurrent || 0)
                    }),
                    jsx("span", { className: "smpv-state " + health, children: labels[health] })
                  ]
                });
              })
          ]
        });
      }

      /** 会话明细表。 */
      function SessionTable(props) {
        var rows = groupSessions(props.sessions);
        return jsx("div", {
          className: "smpv-panel smpv-sessions",
          children: [
            jsx("div", {
              className: "smpv-panelHead",
              children: [
                jsx("h3", { className: "smpv-panelTitle", children: "子代理会话" }),
                // 明细只有最近 200 条会话，但 totals 是进程内累计——两者必然
                // 对不上。不说明的话读者会以为表格漏了数据。
                props.unattributed > 0
                  ? jsx("span", {
                    className: "smpv-attribution",
                    title: "累计值包含已被淘汰的会话（账本上限 200 条），表格只列还留着的",
                    children: "其中 " + props.unattributed + " 次请求来自已淘汰的会话"
                  })
                  : null
              ]
            }),
            rows.length === 0
              ? jsx("div", { className: "smpv-empty", children: "还没有观测到模型请求。" })
              : jsx("div", {
                className: "smpv-tableWrap",
                children: jsx("table", {
                  className: "smpv-table",
                  // 移动端用 display:block 把表格改成卡片列表，Safari/VoiceOver
                  // 和 Firefox 会因此丢掉隐式 table 角色；显式声明保住语义。
                  role: "table",
                  children: [
                  jsx("thead", {
                    children: jsx("tr", {
                      children: [
                        jsx("th", { style: { width: "27%" }, children: "子代理" }),
                        // 这一列回答「谁派的」——没有它，列表里一堆子代理看不出归属。
                        jsx("th", { style: { width: "21%" }, children: "发起会话" }),
                        jsx("th", { style: { width: "14%" }, children: "路由" }),
                        jsx("th", { className: "smpv-num", style: { width: "7%" }, children: "请求" }),
                        jsx("th", { className: "smpv-num", style: { width: "7%" }, children: "输入" }),
                        jsx("th", { className: "smpv-num", style: { width: "7%" }, children: "输出" }),
                        jsx("th", { className: "smpv-num", style: { width: "9%" }, children: "缓存读" }),
                        jsx("th", { className: "smpv-num", style: { width: "8%" }, children: "缓存写" })
                      ]
                    })
                  }),
                  jsx("tbody", {
                    children: rows.map(function (row) {
                      var session = row.session;
                      var routeText = session.routes.map(function (route) {
                        return route.model + "(" + route.provider + ")";
                      }).join(" ");
                      // 名字优先级：子代理 label（父会话派发时给的 description）
                      // > session.title（子代理只有提示词截断）> sessionId。
                      var rawTitle = session.label !== undefined && session.label !== null && session.label !== ""
                        ? session.label
                        : (session.title !== undefined && session.title !== null
                          ? session.title
                          : session.sessionId);
                      var title = rawTitle;
                      // 有 label 时，title 退成副标题（提示词截断），保留一点上下文。
                      var subTitle = session.label !== undefined && session.label !== null
                        && session.title !== undefined && session.title !== null
                        && session.title !== session.label
                        ? session.title
                        : null;
                      // 父会话标题可能还没到（父会话已创建但还没命名），退回 id 前缀。
                      var parentText = session.parentTitle !== undefined && session.parentTitle !== null
                        ? session.parentTitle
                        : (session.parentSessionId !== undefined
                          ? String(session.parentSessionId).slice(0, 8)
                          : "—");
                      return jsx("tr", {
                        key: row.kind + ":" + session.sessionId,
                        className: row.kind,
                        children: [
                          jsx("td", {
                            title: [rawTitle, subTitle, session.sessionId].filter(Boolean).join(" · "),
                            children: [
                              jsx("span", {
                                className: "smpv-run " + (session.state === "running" ? "running" : "done"),
                                title: session.state === "running" ? "进行中" : "已完成",
                                children: jsx("span", {
                                  className: "smpv-sessionTitle",
                                  children: rawTitle
                                })
                              }),
                              // 提示词截断不再单独占一行：它是残句，读不出信息，
                              // 白占一行高度。完整文本留在 td 的 title 里，hover 可见。
                            ]
                          }),
                          jsx("td", {
                            className: "smpv-parentTitle",
                            title: parentText,
                            "data-label": "发起会话",
                            children: jsx("span", {
                              className: "smpv-sessionTitle",
                              children: parentText
                            })
                          }),
                          jsx("td", {
                            className: "smpv-routeLabel",
                            title: routeText,
                            "data-label": "路由",
                            children: routeText || "—"
                          }),
                          jsx("td", { className: "smpv-num smpv-numLead", "data-label": "请求", children: jsx("span", { className: "smpv-numV", children: formatCount(session.requests) }) }),
                          jsx("td", { className: "smpv-num", "data-label": "输入", children: jsx("span", { className: "smpv-numV", children: formatTokens(session.tokens.inputTokens) }) }),
                          jsx("td", { className: "smpv-num", "data-label": "输出", children: jsx("span", { className: "smpv-numV", children: formatTokens(session.tokens.outputTokens) }) }),
                          jsx("td", { className: "smpv-num", "data-label": "缓存读", children: jsx("span", { className: "smpv-numV", children: formatTokens(session.tokens.cacheReadTokens) }) }),
                          jsx("td", { className: "smpv-num", "data-label": "缓存写", children: jsx("span", { className: "smpv-numV", children: formatTokens(session.tokens.cacheWriteTokens) }) })
                        ]
                      });
                    })
                  })
                ]
                })
              })
          ]
        });
      }

      /** 统计主页面。 */
      function StatsPage(props) {
        var state = props.useStats();
        var snapshot = state.snapshot;
        var mode = state.mode;
        var ranked = useMemo(function () {
          if (snapshot === null) return [];
          return rankRoutes(snapshot.routes, mode);
        }, [snapshot, mode]);
        var tokens = snapshot === null ? null : snapshot.totals.tokens;
        var totals = snapshot === null ? null : snapshot.totals;
        return jsx("div", {
          className: "smpv-page",
          children: [
            jsx("div", {
              className: "smpv-head",
              children: [
                jsx("div", {
                  className: "smpv-headLine",
                  children: [
                    jsx("h1", { className: "smpv-title", children: "子代理模型池 · 统计" }),
                    // 时间锚点：账本是进程序内存累计，不标时间就分不清
                    // 「刚拉的」和「十分钟前的」。
                    jsx("span", {
                      className: "smpv-updated",
                      children: state.updatedAt === null || state.updatedAt === undefined
                        ? "尚未取到数据"
                        : "更新于 " + new Date(state.updatedAt).toLocaleTimeString("zh-CN", {
                          hour: "2-digit", minute: "2-digit", hour12: false,
                        })
                    })
                  ]
                }),
                jsx("div", {
                  className: "smpv-actions",
                  children: [
                    jsx(ModeSwitch, { mode: mode, onChange: state.setMode }),
                    jsx("button", {
                      type: "button",
                      className: "smpv-refresh",
                      // 不禁用按钮：禁用会让文字整体变灰，视觉上很突兀。
                      // 改为加载中忽略重复点击。
                      "aria-busy": state.loading ? "true" : "false",
                      onClick: function () { if (!state.loading) state.reload(); },
                      "aria-label": "刷新统计",
                      children: [
                        jsx("span", {
                          className: "smpv-refreshSlot",
                          children: jsx("span", {
                            className: "smpv-spinWrap",
                            // 常驻挂载，只切 data-on —— 这样加载快时也能淡入淡出，
                            // 而不是瞬间出现又瞬间消失。
                            "data-on": state.loading ? "true" : "false",
                            children: jsx("i", { className: "smpv-spin" })
                          })
                        }),
                        "刷新"
                      ]
                    })
                  ]
                })
              ]
            }),
            state.error ? jsx("div", { className: "smpv-err", children: state.error }) : null,
            jsx("div", {
              className: "smpv-body",
              // key 随数据版本变化：新数据到达时整块淡入，不生硬替换。
              key: state.version,
              children: [
                jsx("div", {
                  className: "smpv-cards",
                  children: [
                    jsx(StatCard, {
                      label: "分配次数",
                      value: formatCount(totals === null ? 0 : totals.assignments)
                    }),
                    jsx(StatCard, {
                      label: "模型请求",
                      value: formatCount(totals === null ? 0 : totals.requests)
                    }),
                    // Token 总量当主指标；四个桶并成一行副文本，
                    // 不再各占一张等权重的卡。
                    jsx(StatCard, {
                      wide: true,
                      label: "Token 总量",
                      value: formatTokens(
                        tokens === null ? 0
                          : tokens.inputTokens + tokens.outputTokens +
                            tokens.cacheReadTokens + tokens.cacheWriteTokens,
                      ),
                      sub: tokens === null
                        ? null
                        : jsx("span", {
                          className: "smpv-buckets",
                          children: [
                            jsx("span", { children: "入 " + formatTokens(tokens.inputTokens) }),
                            jsx("span", { children: "出 " + formatTokens(tokens.outputTokens) }),
                            jsx("span", { children: "缓存读 " + formatTokens(tokens.cacheReadTokens) }),
                            jsx("span", { children: "缓存写 " + formatTokens(tokens.cacheWriteTokens) })
                          ]
                        })
                    }),
                    jsx(StatCard, {
                      label: "异常",
                      value: formatCount(
                        totals === null ? 0 : totals.fallbacks + totals.probeFailures,
                      ),
                      sub: totals === null
                        ? null
                        : jsx("span", {
                          className: "smpv-buckets",
                          children: [
                            jsx("span", { children: "回退 " + formatCount(totals.fallbacks) }),
                            jsx("span", { children: "探测失败 " + formatCount(totals.probeFailures) })
                          ]
                        })
                    })
                  ]
                }),
                jsx("div", {
                  className: "smpv-grid",
                  children: [
                    // key 含口径：切换口径时整块重挂载，触发淡入动画。
                    jsx(RoutePanel, { key: "route-" + mode, ranked: ranked, mode: mode }),
                    jsx(SlotPanel, { routes: snapshot === null ? [] : snapshot.routes })
                  ]
                }),
                jsx(SessionTable, {
                  sessions: snapshot === null ? [] : snapshot.sessions,
                  // 明细请求数之和 vs 累计请求数：差值就是被 200 条上限
                  // 淘汰掉的会话贡献的。
                  unattributed: snapshot === null ? 0 : unattributedRequests(snapshot.totals, snapshot.sessions)
                })
              ]
            })
          ]
        });
      }

      /** 侧栏面板图标。 */
      function PoolIcon(props) {
        return jsx(primitives.IconGaugeOutlineRegular, { size: props.size });
      }

      /**
       * 统计页的状态源：极简 store（getSnapshot/subscribe）+ 一次 fetch。
       */
      function createStatsSource() {
        var listeners = [];
        var snapshot = null;
        var error = null;
        var loading = false;
        var controller = null;
        // 数据版本号：每次新快照到达递增。渲染层用它当 key，让整块淡入。
        var version = 0;
        // 最后一次拿到数据的时间。页面必须写明数据有多旧——累计值是进程序
        // 内存，不标时间的话看到的分不清是刚拉的还是十分钟前的。
        var updatedAt = null;
        var notify = function () {
          listeners.forEach(function (listener) { listener(); });
        };
        var load = function () {
          if (controller !== null) controller.abort();
          controller = new AbortController();
          loading = true;
          error = null;
          notify();
          readStats(controller.signal).then(function (value) {
            if (controller === null || controller.signal.aborted) return;
            loading = false;
            if (value === null) {
              error = "读取统计失败：宿主接口不可用。";
            } else {
              snapshot = value;
              updatedAt = Date.now();
              version += 1;
            }
            notify();
          });
        };
        return {
          getSnapshot: function () {
            return {
              snapshot: snapshot, error: error, loading: loading,
              version: version, updatedAt: updatedAt
            };
          },
          subscribe: function (listener) {
            listeners.push(listener);
            return function () {
              var index = listeners.indexOf(listener);
              if (index >= 0) listeners.splice(index, 1);
            };
          },
          load: load
        };
      }

      /**
       * 统计页的 useStats 钩子：订阅 store，返回当前快照与操作。
       *
       * 通过 slot 的 inject 面直接下发一个函数（不是 hooks 源）：渲染器只把
       * `hooks` 里的源绑成选择器钩子，普通 props 会被原样透传给组件
       * （dsh-client-ui-renderer/lib/client.js:443-459）。这里要的是一个
       * 带 React hooks 的函数，只能当普通 prop 传。
       */
      function createStatsHook(source) {
        return function useStats() {
          var state = useState(function () { return source.getSnapshot(); });
          var setState = state[1];
          useEffect(function () {
            var listener = function () { setState(source.getSnapshot()); };
            return source.subscribe(listener);
          }, []);
          // 每次进入面板都重新拉一次：面板切换会卸载重建组件，所以这个
          // mount key 就是「用户又进来了」。不刷新的话看到的是上次的旧数据
          // （账本是进程序内累计，离开期间一直在变）。
          useEffect(function () {
            source.load();
          }, []);
          // 30 秒自动刷新：这个页面是盯「现在谁在跑」，不是看历史报表。
          // 面板卸载时清掉，不在后台空转。
          useEffect(function () {
            var timer = setInterval(function () { source.load(); }, 30000);
            return function () { clearInterval(timer); };
          }, []);
          var modeState = useState("tokens");
          return {
            snapshot: state[0].snapshot,
            error: state[0].error,
            loading: state[0].loading,
            version: state[0].version,
            updatedAt: state[0].updatedAt,
            mode: modeState[0],
            setMode: modeState[1],
            reload: function () { source.load(); }
          };
        };
      }

      function registerStats(ctx) {
        var source = createStatsSource();
        // 不在这里预加载：面板组件挂载时才拉（见 useStats 的 mount effect），
        // 免得用户根本没打开统计页也白发一次请求。
        var useStats = createStatsHook(source);
        ctx.effect(function () {
          return ctx.slots.inject("main", function () {
            return ctx.slots.register({
              name: "main",
              key: PANEL_ID,
              label: "模型池统计",
              inject: function () { return { useStats: useStats }; }
            }, StatsPage);
          });
        }, "subagent-model-pool: 统计主页面");
        ctx.effect(function () {
          return ctx.slots.inject("sidebar.panellist", function () {
            return ctx.slots.register({
              name: "sidebar.panellist",
              id: PANEL_ID,
              order: 30,
              label: "模型池统计"
            }, PoolIcon);
          });
        }, "subagent-model-pool: 统计侧栏入口");
      }

      function apply(ctx) {
        registerSettings(ctx);
        registerStats(ctx);
      }

      exports.apply = apply;
      // remote / remote.session 是 0.2.2 读模型目录（ctx.remote.session.modelCatalog）的前置：
      // 不声明会抛 cannot get property "remote" without inject，整个条目 boot 失败。
      // 0.3.0 的 `remote.models` 是另一个服务（名字带点的独立服务），**故意不写进 inject**：
      // 0.2.2 上它不存在，写进去会让 fiber 永久 PENDING、插件静默不挂载。
      // 它在 loadCatalog 里经 ctx.get("remote.models") 探测，见 resolveModelCatalog。
      exports.inject = ["slots", "remote", "remote.session", "configForms"];
      // 无 DOM 依赖的测试出口。
      exports.__test = {
        SETTINGS_NS: SETTINGS_NS,
        STRATEGIES: STRATEGIES,
        STRATEGY_LABELS: STRATEGY_LABELS,
        STRATEGY_DESC: STRATEGY_DESC,
        DEFAULT_STRATEGY: DEFAULT_STRATEGY,
        DEFAULT_MAX_CONCURRENT: DEFAULT_MAX_CONCURRENT,
        PANEL_ID: PANEL_ID,
        STATS_ROUTE: STATS_ROUTE,
        MODES: MODES,
        CATALOG_EVENTS: CATALOG_EVENTS,
        ModelPoolController: ModelPoolController,
        normalizePools: normalizePools,
        buildGroups: buildGroups,
        inputEditability: inputEditability,
        poolKey: poolKey,
        measureOf: measureOf,
        rankRoutes: rankRoutes,
        unattributedRequests: unattributedRequests,
        sortSlotsByPriority: sortSlotsByPriority,
        slotStates: slotStates,
        routeHealth: routeHealth,
        formatCount: formatCount,
        formatTokens: formatTokens,
        formatPercent: formatPercent,
        groupSessions: groupSessions,
        parseSnapshot: parseSnapshot
      };
      return module.exports;
    }
  });
})();

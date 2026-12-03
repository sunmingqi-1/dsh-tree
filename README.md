<p align="center">
  <img src="icon.svg" width="72" height="72" alt="Study Tree" />
</p>

<h1 align="center">Study Tree</h1>

<p align="center">
  <strong>给 DeepSeek Harness 装上分支知识图谱与交互式代码调用图（Codemap）。</strong>
</p>

<p align="center">
  简体中文 · <a href="README.en.md">English</a> · <a href="https://github.com/sunmingqi-1/dsh-tree/releases">Releases</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/DSH-0.2.2--rc.5-1d2230?style=flat-square" alt="DSH 0.2.2-rc.5" />
  <img src="https://img.shields.io/badge/Storage-Single%20Session%20JSONL-253b83?style=flat-square" alt="Single Session JSONL" />
  <img src="https://img.shields.io/badge/Canvas-Knowledge%20Map%20%2B%20Codemap-2f9e7f?style=flat-square" alt="Knowledge Map + Codemap" />
</p>

<p align="center">
  <img src="docs/assets/study-tree-demo.gif" alt="DSH 实录：从回答中划词追问，回到主线继续，再添加 Markdown 和代码卡片" />
</p>

<p align="center">
  <sub>在 DSH 0.2.2-rc.5 中录制，模型回复使用示例数据。</sub>
</p>

---

## 为什么学习与读源码需要画布

传统的线性对话会把主线问题、中途插问、笔记和代码跳转揉成一条长滚动条——问着问着就忘了起点，看源码时在十几个函数之间反复横跳，很快失去全局视角。

**Study Tree** 将 DeepSeek Harness 的原生会话升级为两层无缝衔接的无限画布：

- **分支学习树（Knowledge Map）**：从任意回答或划词选区开出独立分支，理解后再回到主线继续；默认紧凑概念卡鸟瞰全局，双击即可就地展开全文。
- **代码调用图（Codemap）**：在学习树的任意节点一键派生调用图子画布，以「**函数极简骨架代码 + 行级精准连线 + 具象入参/返回值样例**」呈现真实代码调用链，支持对任意单个函数或单行代码进行手动编辑与 AI 定点钻取。

---

## 核心特性

### 1. 分支学习树（Knowledge Map）

| 能力 | 说明 |
| :--- | :--- |
| **双视图 & 语义缩放** | 支持「概览 / 全文」切换；默认紧凑卡片适合全局鸟瞰，双击节点原地展开完整对话，缩小时自动聚焦标题。 |
| **方向明确的分支结构** | 直接追问与工具栏资料卡**向下**延伸主线，划词追问与选区资料卡**向右**展开旁路，分支层级一目了然。 |
| **四类原生卡片** | **问答卡**（支持卡内「笔记」编辑与自动保存）、**Markdown 资料卡**、**代码卡片**、**Codemap 调用图入口卡**共存于同一棵树。 |
| **折叠与可撤销删除** | 任意节点支持收起/展开子树；选中分支删除后可通过提示栏一键「撤销」恢复。 |
| **路径导出** | 选中路径支持导出原文、笔记或组合 Markdown（调用图同步导出 Mermaid 流程图与具体入参/返回值表格）。 |

### 2. 交互式代码调用图（Codemap）

读复杂仓库时，最重要的不是几百行实现细节，而是「**从起点到终点的调用骨架**」和「**每个函数实际流过的具体数据**」。

```text
┌─ ● assembleHost()                         ENTRY ┐
│  HostBootstrap · host.ts:42                     │
├─────────────────────────────────────────────────┤
│ 1 │ const cfg = loadProfile(profile)        → ●─┼──→ loadProfile()
│ 2 │ for (const layer of cfg.layers) {           │
│ 3 │   if (layer.disabled) continue              │
│ 4 │   mountPlugin(ctx, layer)               → ●─┼──→ mountPlugin()
│ 5 │ }                                           │
│ 6 │ return ctx.start()                      → ●─┼──→ ctx.start()
└───┴─────────────────────────────────────────────┘
```

- **极简骨架代码（非扁平步骤列表）**：AI 核对工作区真实源码后，为每个函数提炼 3–10 行骨架代码，去掉日志与样板噪音，用 2 空格缩进真实保留 `if / else`、`for / while`、`try / catch`、`await` 等控制流。
- **行级出线与三向联动**：发生下游调用的代码行从行尾精准拉出连线，箭头直指目标函数顶栏；悬停代码行、悬停连线或选中目标函数时，上下游调用行与链路实时联动高亮。
- **具象调用样例**：右侧面板展示并支持编辑每个参数的**具体运行时样例值**与返回值样例，并可一键触发 **「AI 补全样例」**。
- **定点修改，不必推倒重来**：支持直接编辑骨架代码（自动保留行 ID 与既有连线）、拖线重连、调整卡片尺寸、将任意函数折叠为黑盒，或对单行调用 / 单个函数发起 **AI 钻取** 与 **AI 局部补丁**。

---

## 一个 Session 文件保存整棵树

Study Tree 是标准 DeepSeek Harness 插件，不引入外部数据库：

- 一棵学习树对应一个原生 DSH Session，所有问答、笔记版本、Markdown/代码资料卡、Codemap 调用图及父子关系都追加写入同一份 Session JSONL 日志。
- 重新打开会话时按父节点关系还原整棵树；从任意历史节点继续提问，模型仅沿该节点的祖先路径读取上下文，其余分支互不干扰。

---

## 快速安装

当前适配 **DSH Desktop `0.2.2-rc.5`**。

### 安装打包好的插件

取得已构建的 `dsh-study-tree-0.9.0-rc.1.tgz` 后，先退出 DSH，通过 CLI 安装并重启：

```powershell
dsh plugin --profile desktop add (Resolve-Path './dsh-study-tree-0.9.0-rc.1.tgz').Path
```

打开新会话首页，点击 **「以学习画布开始」** 即可（直接复用 DSH 中已配置的模型与认证）。

### 插件市场索引

在 DSH 中进入 **「插件 → 实验性插件 → 自定义插件索引」**，启用后于 **「发现 → 添加索引源」** 添加提供本插件的索引并搜索「学习树」安装。项目尚未发布公开索引与正式安装包，可关注 [Releases](https://github.com/sunmingqi-1/dsh-tree/releases)。

---

## 本地开发与构建

```powershell
# 安装依赖
npm install

# 构建客户端与宿主运行时补丁
npm run build

# 运行全部测试
npm test
```

如需在独立 Web 配置中调试当前仓库（不影响日常 Desktop 配置）：

```powershell
dsh --profile web-dev --from-default-profile web
dsh plugin --profile web-dev add "link:$(Resolve-Path '.')"
dsh --profile web-dev --port 3099
```

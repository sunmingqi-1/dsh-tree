import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyCodemap,
  parseCodemap,
  serializeCodemap,
  applyCodemapPatch,
  removeCodemapNode,
  extractCodemapFromMarkdown,
  visibleCodemapGraph,
  relatedChain,
  layoutCodemap,
  codemapToMarkdown,
  syncBodyFromText,
} from '../src/codemap.js'

const sample = {
  version: 2,
  title: 'DSH Host 装配链路',
  focus: 'dsh web 启动',
  direction: 'LR',
  nodes: [
    {
      id: 'fnA',
      role: 'entry',
      title: '启动 Web Host',
      symbol: 'startWeb()',
      owner: 'cli/web',
      file: 'apps/cli/src/web.ts',
      line: 12,
      params: [{ name: 'profile', value: '"web"' }, { name: 'port', value: '3099' }],
      returns: 'Context { sessions, webserver }',
      steps: [
        { id: 's1', label: 'composePatches()' },
        { id: 's2', label: 'loader.start()' },
      ],
    },
    {
      id: 'fnB',
      role: 'call',
      title: '合并 Bundle 补丁',
      symbol: 'composePatches()',
      owner: 'PatchComposer',
      file: 'packages/boot/src/patch.ts',
      line: 45,
      params: [{ name: 'bundles', value: '["dsh-base", "dsh-web-app"]' }],
      returns: 'PatchTree { entries: 42 }',
      steps: [{ id: 's1', label: 'resolveBundleManifest()' }],
    },
    {
      id: 'fnC',
      role: 'call',
      title: '挂载 Cordis 插件',
      symbol: 'loader.start()',
      owner: 'CordisLoader',
      file: 'packages/boot/src/loader.ts',
      line: 88,
      params: [{ name: 'tree', value: 'PatchTree { entries: 42 }' }],
      returns: 'Promise<void>',
      steps: [{ id: 's1', label: 'mountPlugin()' }],
    },
  ],
  edges: [
    { id: 'e1', source: 'fnA', sourceStep: 's1', target: 'fnB', kind: 'call' },
    { id: 'e2', source: 'fnA', sourceStep: 's2', target: 'fnC', kind: 'call' },
  ],
}

test('serializeCodemap 与 parseCodemap 保留函数步骤、所属类、具体参数值与 sourceStep', () => {
  const roundtrip = parseCodemap(serializeCodemap(sample))
  assert.deepEqual(roundtrip, sample)
  assert.equal(parseCodemap('not json', '默认图').title, '默认图')
  assert.equal(emptyCodemap().direction, 'LR')
})

test('applyCodemapPatch 定点更新函数与步骤，并保留手动位置和折叠态', () => {
  const positioned = applyCodemapPatch(sample, {
    upsertNodes: [{ id: 'fnB', position: { x: 360, y: 40 }, collapsed: true }],
  })
  const updated = applyCodemapPatch(positioned, {
    upsertNodes: [{ id: 'fnB', returns: 'PatchTree { entries: 48 }' }],
  })
  const node = updated.nodes.find(n => n.id === 'fnB')
  assert.equal(node.returns, 'PatchTree { entries: 48 }')
  assert.deepEqual(node.position, { x: 360, y: 40 })
  assert.equal(node.collapsed, true)
})

test('removeCodemapNode 支持删除中间节点时保留上游 sourceStep 并重连', () => {
  const withChild = applyCodemapPatch(sample, {
    upsertNodes: [{ id: 'fnD', role: 'state', title: '注册会话', symbol: 'SessionStore' }],
    upsertEdges: [{ id: 'e3', source: 'fnC', sourceStep: 's1', target: 'fnD', kind: 'event' }],
  })
  const reconnected = removeCodemapNode(withChild, 'fnC', true)
  const bridged = reconnected.edges.find(e => e.source === 'fnA' && e.target === 'fnD')
  assert.ok(bridged)
  assert.equal(bridged.sourceStep, 's2')
})

test('visibleCodemapGraph 折叠函数为黑盒并统计隐藏下游数', () => {
  const folded = applyCodemapPatch(sample, { upsertNodes: [{ id: 'fnA', collapsed: true }] })
  const view = visibleCodemapGraph(folded)
  assert.deepEqual(view.nodes.map(n => n.id), ['fnA'])
  assert.equal(view.hiddenCounts.get('fnA'), 2)
})

test('relatedChain 计算上下游调用链路', () => {
  const chain = relatedChain(sample, 'fnB')
  assert.deepEqual([...chain.upstream], ['fnA'])
  assert.deepEqual([...chain.edges], ['e1'])
})

test('layoutCodemap 按步骤顺序在右侧垂直排列被调用函数（fnB 在 fnC 上方）', () => {
  const lr = layoutCodemap(sample, 'LR')
  assert.ok(lr.fnB.x > lr.fnA.x)
  assert.equal(lr.fnB.x, lr.fnC.x)
  assert.ok(lr.fnB.y < lr.fnC.y)
})

test('extractCodemapFromMarkdown 提取 codemap 与 codemap-patch 块', () => {
  const found = extractCodemapFromMarkdown('说明\n```codemap-patch\n{"upsertNodes":[{"id":"x","symbol":"foo()"}]}\n```')
  assert.equal(found?.kind, 'patch')
  assert.equal(found?.data.upsertNodes[0].symbol, 'foo()')
})

test('codemapToMarkdown 导出 Mermaid 与含具体参数值的表格', () => {
  const md = codemapToMarkdown(sample)
  assert.match(md, /flowchart LR/)
  assert.match(md, /profile="web"/)
  assert.match(md, /PatchTree \{ entries: 42 \}/)
})

test('skeleton body 保留缩进控制流、sourceLine 绑定与编辑时行 ID 稳定', () => {
  const parsed = parseCodemap(JSON.stringify({
    title: '骨架测试',
    nodes: [
      {
        id: 'fnA',
        symbol: 'assemble()',
        body: [
          { id: 'l1', code: 'const cfg = loadProfile(profile)' },
          { id: 'l2', code: 'for (const layer of cfg.layers) {' },
          { id: 'l3', code: '  mountPlugin(ctx, layer)' },
          { id: 'l4', code: '}' },
        ],
      },
      { id: 'fnB', symbol: 'mountPlugin()' },
    ],
    edges: [{ id: 'e1', source: 'fnA', sourceLine: 'l3', target: 'fnB' }],
  }))
  assert.equal(parsed.nodes[0].body[2].code, '  mountPlugin(ctx, layer)')
  assert.equal(parsed.edges[0].sourceStep, 'l3')

  const synced = syncBodyFromText(
    parsed.nodes[0].body,
    'const cfg = loadProfile(profile)\nfor (const layer of cfg.layers) {\n  if (layer.disabled) continue\n  mountPlugin(ctx, layer)\n}'
  )
  assert.equal(synced.find(l => l.code.includes('mountPlugin'))?.id, 'l3')
  assert.equal(synced.length, 5)
})

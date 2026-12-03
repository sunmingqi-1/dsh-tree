import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyCodemap,
  CODEMAP_NODE_WIDTH,
  estimateNodeHeight,
  newCodemapNodePosition,
  parseCodemap,
  serializeCodemap,
  applyCodemapPatch,
  applyCodemapReply,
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

test('循环分量和普通入口可以并存，折叠只隐藏该入口的下游', () => {
  const doc = applyCodemapPatch(sample, {
    upsertNodes: [{ id: 'leaf' }, { id: 'a', role: 'entry' }, { id: 'b' }],
    upsertEdges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }, { source: 'b', target: 'leaf' }],
  })
  assert.equal(visibleCodemapGraph(doc).nodes.length, doc.nodes.length)
  const folded = applyCodemapPatch(doc, { upsertNodes: [{ id: 'a', collapsed: true }] })
  assert.deepEqual(visibleCodemapGraph(folded).nodes.map(n => n.id), ['fnA', 'fnB', 'fnC', 'a'])
  const positions = layoutCodemap(doc)
  assert.ok(positions.leaf.x > positions.b.x)
})

test('共享下游在另一分支可见时，折叠调用方的边仍需隐藏', () => {
  const doc = applyCodemapPatch(sample, {
    upsertNodes: [{ id: 'fnB', collapsed: true }],
    upsertEdges: [{ id: 'shared', source: 'fnB', target: 'fnC' }],
  })
  assert.equal(visibleCodemapGraph(doc).edges.some(e => e.id === 'shared'), false)
})

test('省略节点后保留同一函数不同代码行上的调用', () => {
  const doc = applyCodemapPatch(sample, { upsertEdges: [
    { source: 'fnA', sourceStep: 's2', target: 'fnB' }, { source: 'fnB', target: 'fnC' },
  ] })
  const edges = removeCodemapNode(doc, 'fnB', true).edges
  assert.deepEqual(edges.map(e => e.sourceStep).sort(), ['s1', 's2'])
  assert.ok(edges.some(e => e.id === 'e2'))
})

test('AI 局部补丁可以只改边标签，删除调用行后解除绑定', () => {
  const doc = applyCodemapPatch(sample, {
    upsertNodes: [{ id: 'fnA', steps: [{ id: 's2', label: 'loader.start()' }] }],
    upsertEdges: [{ id: 'e1', label: 'changed' }],
  })
  assert.equal(doc.edges[0].label, 'changed')
  assert.equal(doc.edges[0].sourceStep, undefined)
  assert.equal(doc.edges[0].target, 'fnB')
})


test('局部 AI 请求拒绝整图回复，生成请求拒绝空图和错误格式', () => {
  const block = (kind, obj) => '```' + kind + '\n' + JSON.stringify(obj) + '\n```'
  assert.throws(() => applyCodemapReply(sample, block('codemap', sample), 'patch'), /补丁/)
  assert.throws(() => applyCodemapReply(emptyCodemap(), block('codemap', {}), 'generate'), /节点/)
  assert.throws(() => applyCodemapReply(sample, block('codemap', sample), 'generate'), /已有/)
  const changed = applyCodemapReply(sample, block('codemap-patch', { upsertNodes: [{ id: 'fnA', note: 'done' }] }), 'drilldown')
  assert.equal(changed.nodes[0].note, 'done')
  assert.ok(changed.nodes.every(n => n.position))
})

test('手动添加多个函数会避开已有节点，并保留原节点的位置', () => {
  for (const direction of ['LR', 'TB']) {
    const doc = { ...emptyCodemap(), direction }
    const first = { id: 'a', body: Array.from({ length: 20 }, (_, i) => ({ id: 'l' + i, code: 'work()' })) }
    first.position = newCodemapNodePosition(doc, first)
    doc.nodes.push(first)
    for (const id of ['b', 'c']) {
      const node = { id }
      node.position = newCodemapNodePosition(doc, node, first.id)
      for (const other of doc.nodes) assert.ok(
        Math.abs(node.position.x - other.position.x) >= CODEMAP_NODE_WIDTH ||
        node.position.y >= other.position.y + estimateNodeHeight(other) ||
        other.position.y >= node.position.y + estimateNodeHeight(node))
      doc.nodes.push(node)
    }
    assert.deepEqual(first.position, { x: 40, y: 40 })
  }
})

test('骨架长行在编辑、保存和重新打开后保留末尾文本', () => {
  const code = '  return ' + 'argument + '.repeat(40) + 'lastArgument'
  const body = syncBodyFromText([{ id: 'stable', code: 'old' }], code)
  assert.deepEqual(body, [{ id: 'stable', code }])
  const doc = applyCodemapPatch(emptyCodemap(), { upsertNodes: [{ id: 'a', body }] })
  assert.deepEqual(parseCodemap(serializeCodemap(doc)).nodes[0].body, body)
})

test('横向与纵向排版按实际卡片高度留出间隔', () => {
  const heights = new Map([['fnA', 640], ['fnB', 520], ['fnC', 320]])
  const lr = layoutCodemap(sample, 'LR', heights)
  assert.equal(lr.fnC.y - lr.fnB.y, 520 + 48)
  const tb = layoutCodemap(sample, 'TB', heights)
  assert.equal(tb.fnB.y - tb.fnA.y, 640 + 72)
})

test('AI 钻取在已拖动的调用方旁放置新函数，避开已有卡片', () => {
  const base = { ...emptyCodemap(), nodes: [
    { id: 'caller', position: { x: 1000, y: 800 } },
    { id: 'sibling', position: { x: 1000 + CODEMAP_NODE_WIDTH + 96, y: 800 } },
  ] }
  const data = { upsertNodes: [{ id: 'new' }], upsertEdges: [{ source: 'caller', target: 'new' }] }
  const next = applyCodemapReply(base, JSON.stringify(data), 'drilldown')
  const [caller, sibling, child] = next.nodes
  assert.deepEqual(caller.position, base.nodes[0].position)
  assert.deepEqual(sibling.position, base.nodes[1].position)
  assert.equal(child.position.x, sibling.position.x)
  assert.ok(child.position.y >= sibling.position.y + estimateNodeHeight(sibling) + 48)
})

test('调高后保存高度，样例补全只写入目标函数的输入输出', () => {
  const value = { flags: [false, null, 0], path: 'long-path/'.repeat(40) }
  const base = applyCodemapPatch(sample, { upsertNodes: [{ id: 'fnA', height: 320 }] })
  const reply = JSON.stringify({
    removeNodeIds: ['fnB'],
    upsertNodes: [{ id: 'fnA', height: 112, body: [], params: [{ name: 'options', value }], returnName: 'result', returns: [value] }],
  })
  const result = parseCodemap(serializeCodemap(applyCodemapReply(base, reply, 'examples', 'fnA')))
  const node = result.nodes.find(n => n.id === 'fnA')
  assert.equal(estimateNodeHeight(node), 320)
  assert.deepEqual(node.body, base.nodes.find(n => n.id === 'fnA').body)
  assert.deepEqual(JSON.parse(node.params[0].value), value)
  assert.equal(node.returnName, 'result')
  assert.deepEqual(JSON.parse(node.returns), [value])
  assert.deepEqual(result.nodes.find(n => n.id === 'fnB'), base.nodes.find(n => n.id === 'fnB'))
  assert.throws(() => applyCodemapReply(base, reply, 'examples', 'missing'), /目标函数/)
})

test('未调高的卡片大小一致；JSON 假值仍是可读的样例', () => {
  const nodes = parseCodemap(JSON.stringify({ nodes: [
    { id: 'long', body: Array(30).fill('continue'), params: [{ name: 'active', value: false }], returns: null },
    { id: 'short', body: ['return 0'], returns: 0 },
  ] })).nodes
  assert.equal(estimateNodeHeight(nodes[0]), estimateNodeHeight(nodes[1]))
  assert.equal(nodes[0].params[0].value, 'false')
  assert.equal(nodes[0].returns, 'null')
  assert.equal(nodes[1].returns, '0')
})

test('手调宽度保存后，横排、纵排和新增函数都保留卡间距', () => {
  const doc = parseCodemap(serializeCodemap(applyCodemapPatch(sample, {
    upsertNodes: [{ id: 'fnA', width: 470 }, { id: 'fnB', width: 560 }],
  })))
  const lr = layoutCodemap(doc, 'LR')
  assert.equal(lr.fnB.x - lr.fnA.x, 470 + 96)
  const tb = layoutCodemap(doc, 'TB')
  assert.equal(tb.fnC.x - tb.fnB.x, 560 + 48)
  const placed = { ...doc, direction: 'LR', nodes: doc.nodes.map(n => ({ ...n, position: lr[n.id] })) }
  const child = newCodemapNodePosition(placed, { id: 'child' }, 'fnB')
  assert.equal(child.x, lr.fnB.x + 560 + 96)
})

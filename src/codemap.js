export const CODEMAP_ROLES = Object.freeze({
  entry: { label: '入口', short: 'ENTRY' },
  call: { label: '函数', short: 'FN' },
  state: { label: '状态', short: 'STATE' },
  boundary: { label: '边界', short: 'IO' },
})

export const CODEMAP_EDGE_KINDS = Object.freeze({
  call: { label: '直接调用', dashed: false },
  async: { label: '异步调用', dashed: true },
  event: { label: '事件 / 注入', dashed: true },
  data: { label: '数据依赖', dashed: true },
})

export const CODEMAP_NODE_WIDTH = 276

const VALID_ROLES = new Set(Object.keys(CODEMAP_ROLES))
const VALID_EDGE_KINDS = new Set(Object.keys(CODEMAP_EDGE_KINDS))

export function emptyCodemap(title = '代码调用图', focus = '') {
  return {
    version: 2,
    title: String(title || '代码调用图').trim().slice(0, 120) || '代码调用图',
    focus: String(focus || '').trim().slice(0, 400),
    direction: 'LR',
    nodes: [],
    edges: [],
  }
}

function normalizeSteps(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const steps = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (typeof item === 'string' && item.trim()) {
      const id = 's' + (i + 1)
      if (!seen.has(id)) {
        seen.add(id)
        steps.push({ id, label: item.trim().slice(0, 100) })
      }
      continue
    }
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : 's' + (i + 1)
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 100) : ''
    if (!label || seen.has(id)) continue
    seen.add(id)
    steps.push({
      id,
      label,
      ...(typeof item.detail === 'string' && item.detail.trim() ? { detail: item.detail.trim().slice(0, 200) } : {}),
    })
  }
  return steps
}

function normalizeBody(raw, legacySteps) {
  const seen = new Set()
  const lines = []
  if (typeof raw === 'string') {
    const parts = raw.replace(/\r\n/g, '\n').split('\n')
    for (let i = 0; i < parts.length; i++) {
      const code = parts[i].replace(/\t/g, '  ').slice(0, 160)
      if (!code.trim()) continue
      const id = 'l' + (lines.length + 1)
      seen.add(id)
      lines.push({ id, code })
    }
    return lines
  }
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i]
      if (typeof item === 'string') {
        const code = item.replace(/\t/g, '  ').slice(0, 160)
        if (!code.trim()) continue
        const id = 'l' + (lines.length + 1)
        if (!seen.has(id)) {
          seen.add(id)
          lines.push({ id, code })
        }
        continue
      }
      if (!item || typeof item !== 'object') continue
      const rawCode = typeof item.code === 'string' ? item.code : (typeof item.label === 'string' ? item.label : '')
      const code = rawCode.replace(/\t/g, '  ').slice(0, 160)
      if (!code.trim()) continue
      const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : 'l' + (lines.length + 1)
      if (seen.has(id)) continue
      seen.add(id)
      lines.push({ id, code })
    }
    if (lines.length) return lines
  }
  if (Array.isArray(legacySteps) && legacySteps.length) {
    return legacySteps.map(s => ({ id: s.id, code: s.label }))
  }
  return []
}

/** Preserve stable line IDs when a user edits skeleton code in a textarea. */
export function syncBodyFromText(existingBody, text) {
  const prev = Array.isArray(existingBody) ? existingBody : []
  const rawLines = String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(l => l.replace(/\t/g, '  ').slice(0, 160))
    .filter(l => l.trim().length > 0)
  const usedPrev = new Set()
  const assigned = new Array(rawLines.length).fill(null)

  // Pass 1: exact trimmed code match preserves IDs across insertions/deletions.
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim()
    const matchIdx = prev.findIndex((p, idx) => !usedPrev.has(idx) && p.code.trim() === trimmed)
    if (matchIdx >= 0) {
      usedPrev.add(matchIdx)
      assigned[i] = prev[matchIdx].id
    }
  }
  // Pass 2: in-place edits at the same index keep their original ID.
  for (let i = 0; i < rawLines.length; i++) {
    if (assigned[i]) continue
    if (i < prev.length && !usedPrev.has(i)) {
      usedPrev.add(i)
      assigned[i] = prev[i].id
    }
  }
  // Pass 3: allocate fresh IDs for brand-new lines.
  const usedIds = new Set(assigned.filter(Boolean))
  let nextNum = 1
  return rawLines.map((code, i) => {
    let id = assigned[i]
    if (!id) {
      while (usedIds.has('l' + nextNum)) nextNum++
      id = 'l' + nextNum++
      usedIds.add(id)
    }
    return { id, code }
  })
}

export function nodeLines(node) {
  if (node?.body?.length) return node.body
  if (node?.steps?.length) return node.steps.map(s => ({ id: s.id, code: s.label }))
  return []
}

function normalizeParams(raw, legacyInput) {
  if (Array.isArray(raw)) {
    const list = []
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : ''
      const value = typeof item.value === 'string' ? item.value.trim().slice(0, 220) : ''
      if (name || value) list.push({ name: name || 'arg', value })
    }
    if (list.length) return list
  }
  if (typeof legacyInput === 'string' && legacyInput.trim()) {
    return [{ name: 'in', value: legacyInput.trim().slice(0, 220) }]
  }
  return []
}

function normalizeNode(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) return null
  const id = raw.id.trim()
  const role = VALID_ROLES.has(raw.role) ? raw.role : 'call'
  const symbol = typeof raw.symbol === 'string' && raw.symbol.trim() ? raw.symbol.trim().slice(0, 100) : ''
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 100) : (symbol || id)
  const owner = typeof raw.owner === 'string' && raw.owner.trim() ? raw.owner.trim().slice(0, 80) : ''
  const line = Number.isInteger(raw.line) && raw.line > 0 ? raw.line : undefined
  const pos = raw.position && Number.isFinite(raw.position.x) && Number.isFinite(raw.position.y)
    ? { x: Math.round(raw.position.x), y: Math.round(raw.position.y) } : undefined
  const params = normalizeParams(raw.params, raw.input)
  const returns = typeof raw.returns === 'string' && raw.returns.trim()
    ? raw.returns.trim().slice(0, 240)
    : (typeof raw.output === 'string' && raw.output.trim() ? raw.output.trim().slice(0, 240) : '')
  const steps = normalizeSteps(raw.steps)
  const body = raw.body !== undefined ? normalizeBody(raw.body) : []
  return {
    id,
    role,
    title,
    ...(symbol ? { symbol } : {}),
    ...(owner ? { owner } : {}),
    ...(typeof raw.file === 'string' && raw.file.trim() ? { file: raw.file.trim().slice(0, 260) } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(params.length ? { params } : {}),
    ...(returns ? { returns } : {}),
    ...(body.length ? { body } : {}),
    ...(steps.length ? { steps } : {}),
    ...(typeof raw.note === 'string' && raw.note.trim() ? { note: raw.note.trim().slice(0, 600) } : {}),
    ...(raw.collapsed === true ? { collapsed: true } : {}),
    ...(raw.bodyCollapsed === true ? { bodyCollapsed: true } : {}),
    ...(pos ? { position: pos } : {}),
  }
}

function normalizeEdge(raw, nodeMap) {
  if (!raw || typeof raw !== 'object') return null
  const source = typeof raw.source === 'string' ? raw.source.trim() : ''
  const target = typeof raw.target === 'string' ? raw.target.trim() : ''
  if (!source || !target || source === target) return null
  if (nodeMap && (!nodeMap.has(source) || !nodeMap.has(target))) return null
  const rawAnchor = typeof raw.sourceLine === 'string' && raw.sourceLine.trim()
    ? raw.sourceLine.trim()
    : (typeof raw.sourceStep === 'string' && raw.sourceStep.trim() ? raw.sourceStep.trim() : undefined)
  const sourceStep = rawAnchor
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `${source}${sourceStep ? ':' + sourceStep : ''}->${target}`
  const kind = VALID_EDGE_KINDS.has(raw.kind) ? raw.kind : 'call'
  return {
    id,
    source,
    target,
    kind,
    ...(sourceStep ? { sourceStep } : {}),
    ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim().slice(0, 48) } : {}),
  }
}

export function normalizeCodemap(raw, fallbackTitle = '代码调用图') {
  if (!raw || typeof raw !== 'object') return emptyCodemap(fallbackTitle)
  const nodes = []
  const nodeMap = new Map()
  for (const item of Array.isArray(raw.nodes) ? raw.nodes : []) {
    const node = normalizeNode(item)
    if (!node || nodeMap.has(node.id)) continue
    nodeMap.set(node.id, node)
    nodes.push(node)
  }
  const edges = []
  const seenEdges = new Set()
  for (const item of Array.isArray(raw.edges) ? raw.edges : []) {
    const edge = normalizeEdge(item, nodeMap)
    if (!edge || seenEdges.has(edge.id)) continue
    seenEdges.add(edge.id)
    edges.push(edge)
  }
  return {
    version: 2,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : fallbackTitle,
    focus: typeof raw.focus === 'string' ? raw.focus.trim().slice(0, 400) : '',
    direction: raw.direction === 'TB' ? 'TB' : 'LR',
    nodes,
    edges,
  }
}

export function parseCodemap(text, fallbackTitle = '代码调用图') {
  if (!text || typeof text !== 'string') return emptyCodemap(fallbackTitle)
  try {
    return normalizeCodemap(JSON.parse(text), fallbackTitle)
  } catch {
    return emptyCodemap(fallbackTitle)
  }
}

export function serializeCodemap(doc) {
  return JSON.stringify(normalizeCodemap(doc, doc?.title))
}

export function applyCodemapPatch(doc, patch) {
  const base = normalizeCodemap(doc)
  if (!patch || typeof patch !== 'object') return base
  const removedNodes = new Set(Array.isArray(patch.removeNodeIds) ? patch.removeNodeIds.filter(id => typeof id === 'string') : [])
  const removedEdges = new Set(Array.isArray(patch.removeEdgeIds) ? patch.removeEdgeIds.filter(id => typeof id === 'string') : [])
  const nodeMap = new Map()
  for (const node of base.nodes) {
    if (!removedNodes.has(node.id)) nodeMap.set(node.id, node)
  }
  for (const incoming of Array.isArray(patch.upsertNodes) ? patch.upsertNodes : []) {
    if (!incoming || typeof incoming !== 'object' || typeof incoming.id !== 'string' || !incoming.id.trim()) continue
    const id = incoming.id.trim()
    const existing = nodeMap.get(id)
    const merged = existing
      ? {
          ...existing,
          ...incoming,
          position: incoming.position ?? existing.position,
          collapsed: incoming.collapsed ?? existing.collapsed,
          bodyCollapsed: incoming.bodyCollapsed ?? existing.bodyCollapsed,
        }
      : incoming
    const normalized = normalizeNode(merged)
    if (normalized) nodeMap.set(normalized.id, normalized)
  }
  const edgeMap = new Map()
  for (const edge of base.edges) {
    if (removedEdges.has(edge.id) || !nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue
    edgeMap.set(edge.id, edge)
  }
  for (const incoming of Array.isArray(patch.upsertEdges) ? patch.upsertEdges : []) {
    const normalized = normalizeEdge(incoming, nodeMap)
    if (normalized) edgeMap.set(normalized.id, normalized)
  }
  return {
    version: 2,
    title: typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 120) : base.title,
    focus: typeof patch.focus === 'string' ? patch.focus.trim().slice(0, 400) : base.focus,
    direction: patch.direction === 'LR' || patch.direction === 'TB' ? patch.direction : base.direction,
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()],
  }
}

export function removeCodemapNode(doc, nodeId, reconnect = false) {
  const base = normalizeCodemap(doc)
  const incoming = base.edges.filter(e => e.target === nodeId)
  const outgoing = base.edges.filter(e => e.source === nodeId)
  const upsertEdges = []
  if (reconnect) {
    for (const parent of incoming) {
      for (const child of outgoing) {
        if (parent.source !== child.target) {
          upsertEdges.push({
            id: `${parent.source}->${child.target}`,
            source: parent.source,
            sourceStep: parent.sourceStep,
            target: child.target,
            kind: child.kind || parent.kind || 'call',
            label: child.label || parent.label,
          })
        }
      }
    }
  }
  return applyCodemapPatch(base, { removeNodeIds: [nodeId], upsertEdges })
}

export function extractCodemapFromMarkdown(text) {
  if (!text || typeof text !== 'string') return null
  const pattern = /```(codemap-patch|codemap)\s*\r?\n([\s\S]*?)```/gi
  let match
  let last = null
  while ((match = pattern.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[2].trim())
      if (parsed && typeof parsed === 'object') {
        last = { kind: match[1].toLowerCase() === 'codemap-patch' ? 'patch' : 'full', data: parsed }
      }
    } catch {
      // Ignore malformed blocks and keep scanning for a valid one.
    }
  }
  return last
}

export function visibleCodemapGraph(doc) {
  const outgoing = new Map()
  const incoming = new Map()
  for (const node of doc.nodes) {
    outgoing.set(node.id, [])
    incoming.set(node.id, [])
  }
  for (const edge of doc.edges) {
    outgoing.get(edge.source)?.push(edge.target)
    incoming.get(edge.target)?.push(edge.source)
  }
  const byId = new Map(doc.nodes.map(n => [n.id, n]))
  const roots = doc.nodes.filter(n => incoming.get(n.id).length === 0)
  const startNodes = roots.length ? roots : doc.nodes.slice(0, 1)
  const visible = new Set()
  const queue = startNodes.map(n => n.id)
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (visible.has(id)) continue
    visible.add(id)
    if (byId.get(id)?.collapsed) continue
    for (const next of outgoing.get(id) || []) {
      if (!visible.has(next)) queue.push(next)
    }
  }
  for (const node of doc.nodes) {
    if (visible.has(node.id)) continue
    if (incoming.get(node.id).length === 0) visible.add(node.id)
  }
  const hiddenCounts = new Map()
  for (const node of doc.nodes) {
    if (!node.collapsed || !visible.has(node.id)) continue
    const seen = new Set()
    const pending = [...(outgoing.get(node.id) || [])]
    while (pending.length) {
      const id = pending.pop()
      if (seen.has(id) || visible.has(id)) continue
      seen.add(id)
      for (const next of outgoing.get(id) || []) pending.push(next)
    }
    if (seen.size) hiddenCounts.set(node.id, seen.size)
  }
  return {
    nodes: doc.nodes.filter(n => visible.has(n.id)),
    edges: doc.edges.filter(e => visible.has(e.source) && visible.has(e.target)),
    hiddenCounts,
  }
}

export function relatedChain(doc, activeId) {
  const upstream = new Set()
  const downstream = new Set()
  const edges = new Set()
  if (!activeId) return { upstream, downstream, edges }
  const outEdges = new Map()
  const inEdges = new Map()
  for (const edge of doc.edges) {
    if (!outEdges.has(edge.source)) outEdges.set(edge.source, [])
    outEdges.get(edge.source).push(edge)
    if (!inEdges.has(edge.target)) inEdges.set(edge.target, [])
    inEdges.get(edge.target).push(edge)
  }
  const walkUp = [activeId]
  const seenUp = new Set([activeId])
  while (walkUp.length) {
    const id = walkUp.pop()
    for (const edge of inEdges.get(id) || []) {
      edges.add(edge.id)
      if (!seenUp.has(edge.source)) {
        seenUp.add(edge.source)
        upstream.add(edge.source)
        walkUp.push(edge.source)
      }
    }
  }
  const walkDown = [activeId]
  const seenDown = new Set([activeId])
  while (walkDown.length) {
    const id = walkDown.pop()
    for (const edge of outEdges.get(id) || []) {
      edges.add(edge.id)
      if (!seenDown.has(edge.target)) {
        seenDown.add(edge.target)
        downstream.add(edge.target)
        walkDown.push(edge.target)
      }
    }
  }
  return { upstream, downstream, edges }
}

export function estimateNodeHeight(node) {
  const lines = node.bodyCollapsed ? 0 : nodeLines(node).length
  const hasIo = (node.params?.length > 0 ? 1 : 0) + (node.returns ? 1 : 0)
  const collapsedBar = node.bodyCollapsed && nodeLines(node).length > 0 ? 28 : 0
  return 58 + (lines > 0 ? lines * 22 + 16 : collapsedBar) + (hasIo > 0 ? hasIo * 19 + 14 : 0)
}

/** Deterministic layered DAG layout that respects each function card's skeleton code height. */
export function layoutCodemap(doc, direction = doc.direction || 'LR') {
  const nodes = doc.nodes || []
  const edges = doc.edges || []
  if (!nodes.length) return {}
  const byId = new Map(nodes.map(n => [n.id, n]))
  const outgoing = new Map(nodes.map(n => [n.id, []]))
  const incoming = new Map(nodes.map(n => [n.id, []]))
  // Sort outgoing by skeleton line order so children stack top-to-bottom matching the call order!
  const lineIndex = (node, lineId) => {
    const lines = nodeLines(node)
    if (!lineId || !lines.length) return 999
    const idx = lines.findIndex(l => l.id === lineId)
    return idx >= 0 ? idx : 999
  }
  const sortedEdges = [...edges].sort((a, b) =>
    lineIndex(byId.get(a.source), a.sourceStep) - lineIndex(byId.get(b.source), b.sourceStep))
  for (const edge of sortedEdges) {
    if (outgoing.has(edge.source) && incoming.has(edge.target)) {
      outgoing.get(edge.source).push(edge.target)
      incoming.get(edge.target).push({ source: edge.source, stepOrder: lineIndex(byId.get(edge.source), edge.sourceStep) })
    }
  }
  const layer = new Map()
  const roots = nodes.filter(n => incoming.get(n.id).length === 0)
  const queue = (roots.length ? roots : [nodes[0]]).map(n => n.id)
  for (const id of queue) layer.set(id, 0)
  const maxDepth = nodes.length
  let head = 0
  while (head < queue.length) {
    const id = queue[head++]
    const nextLayer = (layer.get(id) ?? 0) + 1
    if (nextLayer >= maxDepth) continue
    for (const target of outgoing.get(id) || []) {
      if ((layer.get(target) ?? -1) < nextLayer) {
        layer.set(target, nextLayer)
        queue.push(target)
      }
    }
  }
  for (const node of nodes) if (!layer.has(node.id)) layer.set(node.id, 0)
  const groups = new Map()
  for (const node of nodes) {
    const depth = layer.get(node.id)
    if (!groups.has(depth)) groups.set(depth, [])
    groups.get(depth).push(node.id)
  }
  const depths = [...groups.keys()].sort((a, b) => a - b)
  const order = new Map()
  for (const depth of depths) {
    const list = groups.get(depth)
    if (depth > 0) {
      list.sort((a, b) => {
        const score = (id) => {
          const parents = (incoming.get(id) || []).filter(p => order.has(p.source))
          if (!parents.length) return Infinity
          return parents.reduce((sum, p) => sum + order.get(p.source) * 100 + p.stepOrder, 0) / parents.length
        }
        return score(a) - score(b)
      })
    }
    list.forEach((id, idx) => order.set(id, idx))
  }

  const horizontal = direction !== 'TB'
  const gapX = 96
  const gapY = 36
  const positions = {}
  if (horizontal) {
    const colHeights = depths.map(d => {
      const list = groups.get(d)
      return list.reduce((sum, id) => sum + estimateNodeHeight(byId.get(id)), 0) + Math.max(0, list.length - 1) * gapY
    })
    const maxHeight = Math.max(...colHeights, 0)
    depths.forEach((depth, colIdx) => {
      const list = groups.get(depth)
      let y = Math.round((maxHeight - colHeights[colIdx]) / 2)
      const x = depth * (CODEMAP_NODE_WIDTH + gapX)
      for (const id of list) {
        positions[id] = { x, y }
        y += estimateNodeHeight(byId.get(id)) + gapY
      }
    })
  } else {
    let y = 0
    const maxWidth = Math.max(...depths.map(d => {
      const n = groups.get(d).length
      return n * CODEMAP_NODE_WIDTH + Math.max(0, n - 1) * 48
    }), 0)
    for (const depth of depths) {
      const list = groups.get(depth)
      const span = list.length * CODEMAP_NODE_WIDTH + Math.max(0, list.length - 1) * 48
      let x = Math.round((maxWidth - span) / 2)
      let rowH = 0
      for (const id of list) {
        positions[id] = { x, y }
        x += CODEMAP_NODE_WIDTH + 48
        rowH = Math.max(rowH, estimateNodeHeight(byId.get(id)))
      }
      y += rowH + 72
    }
  }
  return positions
}

export function codemapToMarkdown(doc) {
  const map = normalizeCodemap(doc)
  if (!map.nodes.length) return `### ${map.title}\n\n（空的代码调用图）`
  const safeId = (id, idx) => 'n' + idx + '_' + id.replace(/[^a-zA-Z0-9_]/g, '_')
  const idMap = new Map(map.nodes.map((n, i) => [n.id, safeId(n.id, i)]))
  const lines = [`flowchart ${map.direction}`]
  for (const node of map.nodes) {
    const label = [node.symbol || node.title, node.owner].filter(Boolean).join(' · ').replace(/"/g, "'")
    lines.push(`  ${idMap.get(node.id)}["${label}"]`)
  }
  for (const edge of map.edges) {
    const arrow = edge.kind && edge.kind !== 'call' ? '-.->' : '-->'
    const label = edge.label ? `|${edge.label.replace(/\|/g, '/')}|` : ''
    lines.push(`  ${idMap.get(edge.source)} ${arrow}${label} ${idMap.get(edge.target)}`)
  }
  const rows = map.nodes.map(n => {
    const fn = `**${n.symbol || n.title}**` + (n.owner ? ` (${n.owner})` : '')
    const loc = n.file ? `\`${n.file}${n.line ? ':' + n.line : ''}\`` : '-'
    const ins = n.params?.map(p => `${p.name}=${p.value}`).join(', ') || '-'
    const out = n.returns || '-'
    return `| ${fn} | ${loc} | ${ins} | ${out} |`
  })
  return [
    '```mermaid\n' + lines.join('\n') + '\n```',
    '| 函数 | 位置 | 输入参数（含具体值） | 输出（含具体值） |\n| --- | --- | --- | --- |\n' + rows.join('\n'),
  ].join('\n\n')
}

export function buildCodemapGeneratePrompt(topic, existingDoc) {
  const hasExisting = existingDoc?.nodes?.length > 0
  return [
    `请基于当前工作区的真实源码，为以下主题构建一份**函数骨架代码与调用关系图（Codemap）**：`,
    `主题 / 起点：${topic}`,
    '',
    '要求：',
    '1. 先用文件阅读/搜索工具核对真实代码，不要编造文件名或函数名。',
    '2. **每个节点代表一个关键函数/方法**，控制在 5–12 个核心函数，聚焦全局调用链路，忽略无关细节。',
    '3. 每个函数节点必须包含：',
    '   - `symbol`：精确函数/方法名（如 `startWeb()`）',
    '   - `owner`：所属类或模块名（如 `CordisLoader` / `cli/web`）',
    '   - `title`：极简一句职责说明（6–14 字）',
    '   - `file`、`line`：真实相对路径与行号',
    '   - `params`：输入参数数组 `[{"name":"参数名","value":"一个真实的运行时具体样例值"}]`（**必须给出具体值**，例如 `"desktop"`、`["@deepseek-ai/dsh-base"]`、`{ port: 3080 }`，不要只写类型名！）',
    '   - `returns`：返回值的**具体样例值**（如 `HostContext { sessions, agents }`）',
    '   - `body`：提炼后的**极简骨架代码**（3–10 行，数组 `[{"id":"l1","code":"..."}]`）。去掉日志、防御性判空与无关样板，**用 2 空格缩进真实保留 `if / else / for / while / try / await / return` 控制流与关键调用行**。',
    '4. 边（`edges`）表示调用关系，**务必用 `sourceLine` 指定从调用方函数 `body` 的哪一行（如 `"l3"`）连出**，这样连线会直接从该行代码右侧指向下游函数！',
    '5. 在回复末尾**必须**输出标准 ```codemap JSON 代码块（仅合法 JSON，无注释）：',
    '```codemap',
    '{"title":"简短标题","focus":"起点","direction":"LR","nodes":[{"id":"fnA","role":"entry","symbol":"runProfile()","owner":"cli/boot","title":"启动并装配宿主","file":"apps/cli/src/boot.ts","line":24,"params":[{"name":"profile","value":"\\"desktop\\""},{"name":"port","value":"3080"}],"returns":"Context { sessions, webserver }","body":[{"id":"l1","code":"const cfg = loadProfile(profile)"},{"id":"l2","code":"for (const layer of cfg.layers) {"},{"id":"l3","code":"  if (layer.disabled) continue"},{"id":"l4","code":"  mountPlugin(ctx, layer)"},{"id":"l5","code":"}"},{"id":"l6","code":"return ctx.start()"}]}],"edges":[{"id":"e1","source":"fnA","sourceLine":"l1","target":"fnB","kind":"call"},{"id":"e2","source":"fnA","sourceLine":"l4","target":"fnC","kind":"call"}]}',
    '```',
    ...(hasExisting ? ['', '当前已有调用图供参考：', '```json', serializeCodemap(existingDoc), '```'] : []),
  ].join('\n')
}

export function buildCodemapDrilldownPrompt(doc, nodeId, lineId = '', instruction = '') {
  const target = doc.nodes.find(n => n.id === nodeId)
  if (!target) return ''
  const line = lineId ? nodeLines(target).find(l => l.id === lineId) : null
  const loc = target.file ? `${target.file}${target.line ? ':' + target.line : ''}` : '当前仓库'
  return [
    `请对调用图中的${line ? `代码行 \`${line.code.trim()}\`` : `函数 \`${target.symbol || target.title}\``}进行**向下钻取**，不要改动其他无关节点：`,
    `- 调用方节点 ID：\`${target.id}\`（\`${target.symbol || target.title}\` @ \`${loc}\`）`,
    ...(line ? [`- 钻取代码行 ID：\`${line.id}\`（\`${line.code.trim()}\`）`] : []),
    ...(instruction.trim() ? [`- 额外要求：${instruction.trim()}`] : []),
    '',
    '请读取真实源码，补充被调用的 1–4 个关键函数节点（带 `symbol`、`owner`、`file`、`line`、带具体样例值的 `params`/`returns` 和提炼后的极简骨架代码 `body`），并用 `sourceLine` 连上边，仅输出 ```codemap-patch JSON 块：',
    '```codemap-patch',
    '{"upsertNodes":[{"id":"...","role":"call","symbol":"...","owner":"...","title":"...","file":"...","line":1,"params":[{"name":"...","value":"..."}],"returns":"...","body":[{"id":"l1","code":"..."}]}],"upsertEdges":[{"id":"...","source":"' + target.id + '",' + (line ? `"sourceLine":"${line.id}",` : '') + '"target":"...","kind":"call"}]}',
    '```',
    '',
    '当前完整调用图：',
    '```json',
    serializeCodemap(doc),
    '```',
  ].join('\n')
}

export function buildCodemapPatchPrompt(doc, nodeId, instruction) {
  const target = nodeId ? doc.nodes.find(n => n.id === nodeId) : null
  return [
    `请根据以下要求对调用图进行**定点局部修改**（不要推倒重画未涉及的节点）：`,
    ...(target ? [`- 聚焦函数：\`${target.id}\`（\`${target.symbol || target.title}\`）`] : []),
    `- 修改要求：${instruction.trim()}`,
    '',
    '请核对真实源码，所有新增/修改的函数都要提供 `params` / `returns` 的**具体样例值**和极简骨架代码 `body`（用 `sourceLine` 绑定连线），仅输出 ```codemap-patch JSON 代码块：',
    '```codemap-patch',
    '{"upsertNodes":[],"removeNodeIds":[],"upsertEdges":[],"removeEdgeIds":[]}',
    '```',
    '',
    '当前完整调用图：',
    '```json',
    serializeCodemap(doc),
    '```',
  ].join('\n')
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  Handle,
  Position,
  Panel,
  MarkerType,
  type Connection,
  type ReactFlowInstance,
} from '@xyflow/react'
import {
  ArrowLeft,
  ArrowDownUp,
  ArrowLeftRight,
  Plus,
  Minus,
  Network,
  Scan,
  Trash2,
  GitBranch,
  CornerDownRight,
  SlidersHorizontal,
  X,
  FileCode2,
  Send,
  Layers,
  Loader2,
  Workflow,
  ChevronUp,
  Code2,
} from 'lucide-react'
import {
  CODEMAP_ROLES,
  CODEMAP_EDGE_KINDS,
  CODEMAP_NODE_WIDTH,
  nodeLines,
  syncBodyFromText,
  parseCodemap,
  serializeCodemap,
  applyCodemapPatch,
  removeCodemapNode,
  extractCodemapFromMarkdown,
  visibleCodemapGraph,
  relatedChain,
  layoutCodemap,
  buildCodemapGeneratePrompt,
  buildCodemapDrilldownPrompt,
  buildCodemapPatchPrompt,
} from '../codemap.js'
import { CanvasBackground } from './CanvasBackground'
import { bindRightPan } from './rightPan'
import { nearestTurn, type Material } from './tree'
import type { Study } from './study'

function shortFile(file?: string, line?: number) {
  if (!file) return ''
  const parts = file.replace(/\\/g, '/').split('/')
  const tail = parts.at(-1) || file
  return line ? `${tail}:${line}` : tail
}

function formatParamsPreview(params?: { name: string; value: string }[]) {
  if (!params?.length) return ''
  return params.map(p => (p.value ? `${p.name}=${p.value}` : p.name)).join(', ')
}

function splitFnName(name: string) {
  const m = /^(.*?)(\(\s*\))$/.exec(name.trim())
  return m ? { base: m[1], parens: m[2] } : { base: name, parens: '' }
}

const KW_SET = new Set([
  'if', 'else', 'for', 'while', 'do', 'of', 'in', 'switch', 'case', 'default',
  'try', 'catch', 'finally', 'return', 'await', 'async', 'continue', 'break',
  'throw', 'yield', 'const', 'let', 'var', 'new', 'function', 'def', 'fn',
  'match', 'loop', 'elif', 'with', 'as', 'from', 'defer', 'go', 'select',
])
const LIT_SET = new Set(['true', 'false', 'null', 'undefined', 'None', 'True', 'False', 'nil'])
const TOKEN_RE = /(\/\/.*$|#(?=\s).*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b(?=\s*\()|\b[A-Za-z_$][\w$]*\b)/g

function isStructuralOnly(code: string) {
  const t = code.trim()
  return !t || /^[{}()[\];,]+$/.test(t) || /^(else|try|finally|do)\s*\{?$/.test(t) || /^\}\s*(else|catch|finally)\b/.test(t)
}

function renderSkeletonTokens(text: string) {
  const out: React.ReactNode[] = []
  let last = 0
  TOKEN_RE.lastIndex = 0
  let m: RegExpExecArray | null
  let key = 0
  while ((m = TOKEN_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    let cls = ''
    if (tok.startsWith('//') || tok.startsWith('#')) cls = 'cm-tok-cmt'
    else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) cls = 'cm-tok-str'
    else if (/^\d/.test(tok) || LIT_SET.has(tok)) cls = 'cm-tok-lit'
    else if (KW_SET.has(tok)) cls = 'cm-tok-kw'
    else if (text.slice(m.index + tok.length).trimStart().startsWith('(')) cls = 'cm-tok-fn'
    out.push(cls ? <span key={key++} className={cls}>{tok}</span> : tok)
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function splitIndent(code: string) {
  const m = /^(\s*)(.*)$/.exec(code)
  const lead = m ? m[1].replace(/\t/g, '  ') : ''
  const rest = m ? m[2] : code
  const depth = Math.min(4, Math.floor(lead.length / 2))
  return { depth, rest }
}

const CodemapNodeCard = React.memo(function CodemapNodeCard({ data }: any) {
  const {
    node,
    direction,
    selected,
    relation,
    hiddenCount,
    hasChildren,
    linkedSteps,
    activeSteps,
    onToggleCollapse,
    onToggleBodyCollapse,
    onOpenFile,
    onDrillStep,
    onHoverStep,
  } = data
  const horizontal = direction !== 'TB'
  const loc = shortFile(node.file, node.line)
  const fnName = node.symbol || node.title
  const { base: fnBase, parens: fnParens } = splitFnName(fnName)
  const params: { name: string; value: string }[] = node.params || []
  const lines: { id: string; code: string }[] = nodeLines(node)
  const roleShort = node.role !== 'call' ? CODEMAP_ROLES[node.role as keyof typeof CODEMAP_ROLES]?.short : ''
  const linkedCount = linkedSteps.size

  return (
    <div
      className={
        'cm-node ' +
        `cm-role-${node.role} ` +
        (selected ? 'selected ' : '') +
        (relation ? `cm-rel-${relation} ` : '') +
        (node.collapsed ? 'collapsed ' : '') +
        (node.bodyCollapsed ? 'body-collapsed' : '')
      }
    >
      <Handle
        id="in"
        type="target"
        position={horizontal ? Position.Left : Position.Top}
        className="cm-handle cm-handle-in"
        data-dir={horizontal ? 'lr' : 'tb'}
      />

      <div className="cm-fn-head cm-grip">
        <div className="cm-fn-title-row">
          <span className="cm-role-dot" aria-hidden />
          <code className="cm-fn-name" title={fnName}>
            <span>{fnBase}</span>
            {fnParens && <span className="cm-fn-parens">{fnParens}</span>}
          </code>
          <div className="cm-fn-head-right">
            {roleShort && <span className="cm-role-pill">{roleShort}</span>}
            {lines.length > 0 && (
              <button
                type="button"
                className={'cm-head-icon-btn nodrag nopan ' + (node.bodyCollapsed ? 'active' : '')}
                title={node.bodyCollapsed ? '展开骨架代码' : '收起代码体为黑盒'}
                aria-expanded={!node.bodyCollapsed}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleBodyCollapse(node.id)
                }}
              >
                {node.bodyCollapsed ? <Code2 size={11} aria-hidden /> : <ChevronUp size={11} aria-hidden />}
              </button>
            )}
            {hasChildren && (
              <button
                type="button"
                className={'cm-fold-btn nodrag nopan ' + (node.collapsed ? 'folded' : '')}
                title={node.collapsed ? `展开已隐藏的 ${hiddenCount || 0} 个下游函数` : '收起下游函数'}
                aria-expanded={!node.collapsed}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleCollapse(node.id)
                }}
              >
                {node.collapsed ? (
                  <>
                    <Plus size={10} strokeWidth={2.3} aria-hidden />
                    <span>{hiddenCount || 0}</span>
                  </>
                ) : (
                  <Minus size={10} strokeWidth={2.3} aria-hidden />
                )}
              </button>
            )}
          </div>
        </div>
        {(node.owner || loc) && (
          <div className="cm-fn-sub">
            {node.owner && <span className="cm-fn-owner" title={node.owner}>{node.owner}</span>}
            {node.owner && loc && <span className="cm-fn-dot" aria-hidden>·</span>}
            {loc && (
              <button
                type="button"
                className="cm-file-link nodrag nopan"
                title={node.file + (node.line ? ':' + node.line : '')}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenFile(node.file, node.line)
                }}
              >
                <FileCode2 size={10} aria-hidden />
                <span>{loc}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {(params.length > 0 || node.returns) && (
        <div className="cm-node-io cm-grip">
          {params.length > 0 && (
            <div className="cm-io-row" title={'入参：' + formatParamsPreview(params)}>
              <span className="cm-io-key cm-io-in">IN</span>
              <span className="cm-io-val">
                {params.map((p, idx) => (
                  <React.Fragment key={idx}>
                    {idx > 0 && <span className="cm-io-sep">, </span>}
                    <span className="cm-io-pname">{p.name}</span>
                    {p.value && (
                      <>
                        <span className="cm-io-eq">=</span>
                        <span className="cm-io-pval">{p.value}</span>
                      </>
                    )}
                  </React.Fragment>
                ))}
              </span>
            </div>
          )}
          {node.returns && (
            <div className="cm-io-row" title={'返回：' + node.returns}>
              <span className="cm-io-key cm-io-out">OUT</span>
              <span className="cm-io-val">
                <span className="cm-io-pval">{node.returns}</span>
              </span>
            </div>
          )}
        </div>
      )}

      {lines.length > 0 && node.bodyCollapsed && (
        <button
          type="button"
          className="cm-code-collapsed nodrag nopan"
          onClick={(e) => {
            e.stopPropagation()
            onToggleBodyCollapse(node.id)
          }}
        >
          <Code2 size={11} aria-hidden />
          <span>{lines.length} 行骨架{linkedCount > 0 ? ` · ${linkedCount} 处调用` : ''}</span>
        </button>
      )}

      {lines.length > 0 && !node.bodyCollapsed && (
        <div className="cm-code">
          {lines.map((line, index) => {
            const linkedTargets: string[] | undefined = linkedSteps.get(line.id)
            const linked = Boolean(linkedTargets && linkedTargets.length > 0)
            const isActive = activeSteps.has(line.id)
            const structural = !linked && isStructuralOnly(line.code)
            const { depth, rest } = splitIndent(line.code)
            return (
              <div
                key={line.id}
                className={
                  'cm-code-line ' +
                  (linked ? 'linked ' : '') +
                  (isActive ? 'active ' : '') +
                  (structural ? 'structural' : '')
                }
                title={
                  line.code.trim() +
                  (linkedTargets?.length ? `\n→ 调用：${linkedTargets.join(', ')}` : '')
                }
                onMouseEnter={() => { if (!structural) onHoverStep(node.id, line.id) }}
                onMouseLeave={() => onHoverStep(null, null)}
              >
                <span className="cm-code-ln" aria-hidden>{index + 1}</span>
                <span className="cm-code-text">
                  {depth > 0 && (
                    <span className="cm-indents" aria-hidden>
                      {Array.from({ length: depth }).map((_, i) => (
                        <span key={i} className="cm-indent-guide" />
                      ))}
                    </span>
                  )}
                  <span className="cm-code-tokens">{renderSkeletonTokens(rest)}</span>
                </span>
                {linked ? (
                  <span className="cm-code-call-mark" aria-hidden>→</span>
                ) : !structural ? (
                  <button
                    type="button"
                    className="cm-step-drill nodrag nopan"
                    title={`AI 钻取该行调用：${line.code.trim()}`}
                    aria-label={`钻取 ${line.code.trim()}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onDrillStep(node.id, line.id, line.code.trim())
                    }}
                  >
                    <CornerDownRight size={10} aria-hidden />
                  </button>
                ) : null}
                {!structural && (
                  <Handle
                    id={line.id}
                    type="source"
                    position={Position.Right}
                    className={'cm-handle cm-step-handle ' + (linked ? 'linked ' : '') + (isActive ? 'active' : '')}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}

      <Handle
        id="default-out"
        type="source"
        position={horizontal ? Position.Right : Position.Bottom}
        className={'cm-handle cm-handle-default ' + (node.bodyCollapsed && linkedCount > 0 ? 'linked' : '')}
      />
    </div>
  )
})

const nodeTypes = { codemapNode: CodemapNodeCard }

interface PendingJob {
  turnId: string
  kind: 'generate' | 'drilldown' | 'patch'
  label: string
}

export function CodemapView({
  study,
  material,
  treeTitle,
  onBack,
  onOpenFile,
}: {
  study: Study
  material: Material
  treeTitle: string
  onBack: () => void
  onOpenFile?: (file: string, line?: number) => void
}) {
  const draft = study.materialDrafts.read(material)
  const doc = useMemo(() => parseCodemap(draft.content, draft.question), [draft.content, draft.question])
  const [, bump] = useState(0)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [hoveredStep, setHoveredStep] = useState<{ nodeId: string; stepId: string } | null>(null)
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)
  const [showAiBar, setShowAiBar] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  const [nodePatchPrompt, setNodePatchPrompt] = useState('')
  const [pendingJob, setPendingJob] = useState<PendingJob | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const flowRef = useRef<ReactFlowInstance | null>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const parentTurn = useMemo(() => nearestTurn(study.nodes, material), [study.nodes, material])

  useEffect(() => {
    if (!aiPrompt && !doc.nodes.length) {
      setAiPrompt(doc.focus || parentTurn?.question || '')
    }
  }, [doc.focus, doc.nodes.length, parentTurn?.question])

  const commitDoc = useCallback((nextDoc: any, immediate = false) => {
    const content = serializeCodemap(nextDoc)
    study.materialDrafts.edit(material, { content })
    if (immediate) study.materialDrafts.commit(material)
    bump(v => v + 1)
  }, [study, material])

  useEffect(() => {
    if (!pendingJob) return
    const turn = study.nodes.find(n => n.id === pendingJob.turnId && !n.kind)
    if (!turn) return
    if (turn.status === 'failed' || turn.status === 'stopped') {
      setError(turn.error || 'AI 生成未完成，请在右侧对话区查看详情')
      setPendingJob(null)
      return
    }
    if (turn.status !== 'complete') return
    const text = study.answers.get(turn.id) || study.finalAnswers.get(turn.id) || ''
    if (!text) return
    const extracted = extractCodemapFromMarkdown(text)
    if (!extracted) {
      setError('模型回复中未找到标准的 ```codemap 代码块，可重试或查看右侧对话')
      setPendingJob(null)
      return
    }
    if (extracted.kind === 'full') {
      const next = parseCodemap(JSON.stringify(extracted.data), doc.title)
      const placed = layoutCodemap(next, next.direction)
      const withPos = {
        ...next,
        nodes: next.nodes.map(n => ({ ...n, position: placed[n.id] })),
      }
      commitDoc(withPos, true)
      setNotice(`已生成 ${withPos.nodes.length} 个函数节点`)
    } else {
      const patched = applyCodemapPatch(doc, extracted.data)
      const freshLayout = layoutCodemap(patched, patched.direction)
      const withPos = {
        ...patched,
        nodes: patched.nodes.map(n => n.position ? n : { ...n, position: freshLayout[n.id] }),
      }
      commitDoc(withPos, true)
      setNotice('已定点更新调用图')
    }
    setPendingJob(null)
    setShowAiBar(false)
    setNodePatchPrompt('')
    requestAnimationFrame(() => requestAnimationFrame(() => {
      flowRef.current?.fitView({ padding: 0.16, maxZoom: 1, duration: 220 })
    }))
  }, [pendingJob, study.nodes, study.answers, study.finalAnswers, doc, commitDoc])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2600)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const tag = (document.activeElement as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (selectedNodeId || selectedEdgeId) {
        setSelectedNodeId(null)
        setSelectedEdgeId(null)
        return
      }
      if (showAiBar) {
        setShowAiBar(false)
        return
      }
      onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedNodeId, selectedEdgeId, showAiBar, onBack])

  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    return bindRightPan(surface, {
      getViewport: () => flowRef.current?.getViewport(),
      move: (view) => { void flowRef.current?.setViewport(view) },
    })
  }, [])

  const runAiRequest = useCallback(async (prompt: string, kind: PendingJob['kind'], label: string) => {
    if (!prompt.trim() || pendingJob) return
    if (!parentTurn || parentTurn.endSeq == null) {
      setError('请等待来源问答结束后再使用 AI 生成调用图')
      return
    }
    setError('')
    try {
      const submitted = await study.submit(parentTurn, prompt, null)
      if (submitted?.id) {
        setPendingJob({ turnId: submitted.id, kind, label })
      }
    } catch (err: any) {
      setError(err.message || '提交请求失败')
    }
  }, [pendingJob, parentTurn, study])

  const handleDrillStep = useCallback((nodeId: string, stepId: string, stepLabel: string) => {
    const prompt = buildCodemapDrilldownPrompt(doc, nodeId, stepId)
    if (prompt) void runAiRequest(prompt, 'drilldown', `正在钻取 ${stepLabel}…`)
  }, [doc, runAiRequest])

  const handleOpenFile = useCallback((file: string, line?: number) => {
    if (onOpenFile) {
      onOpenFile(file, line)
      return
    }
    void navigator.clipboard?.writeText(line ? `${file}:${line}` : file)
    setNotice(`已复制路径：${shortFile(file, line)}`)
  }, [onOpenFile])

  const handleToggleCollapse = useCallback((id: string) => {
    const target = doc.nodes.find(n => n.id === id)
    if (!target) return
    commitDoc(applyCodemapPatch(doc, { upsertNodes: [{ id, collapsed: !target.collapsed }] }), true)
  }, [doc, commitDoc])

  const handleToggleBodyCollapse = useCallback((id: string) => {
    const target = doc.nodes.find(n => n.id === id)
    if (!target) return
    commitDoc(applyCodemapPatch(doc, { upsertNodes: [{ id, bodyCollapsed: !target.bodyCollapsed }] }), true)
  }, [doc, commitDoc])

  const handleAutoLayout = useCallback((nextDirection?: 'TB' | 'LR') => {
    const dir = nextDirection ?? doc.direction
    const placed = layoutCodemap(doc, dir)
    const next = {
      ...doc,
      direction: dir,
      nodes: doc.nodes.map(n => ({ ...n, position: placed[n.id] })),
    }
    commitDoc(next, true)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      flowRef.current?.fitView({ padding: 0.16, maxZoom: 1, duration: 220 })
    }))
  }, [doc, commitDoc])

  const handleHoverStep = useCallback((nodeId: string | null, stepId: string | null) => {
    setHoveredStep(nodeId && stepId ? { nodeId, stepId } : null)
  }, [])

  const handleAddNode = useCallback(() => {
    const id = 'fn_' + Math.random().toString(36).slice(2, 7)
    const parent = selectedNodeId ? doc.nodes.find(n => n.id === selectedNodeId) : null
    const isFirst = doc.nodes.length === 0
    const newSymbol = isFirst ? 'entryFunction()' : 'helperFn()'
    const basePos = parent?.position
      ? doc.direction === 'TB'
        ? { x: parent.position.x, y: parent.position.y + 220 }
        : { x: parent.position.x + CODEMAP_NODE_WIDTH + 96, y: parent.position.y }
      : { x: 40, y: 40 }

    const upsertNodes: any[] = [{
      id,
      role: isFirst ? 'entry' : 'call',
      symbol: newSymbol,
      title: isFirst ? '入口函数' : '子函数',
      body: isFirst
        ? [
            { id: 'l1', code: 'const cfg = loadConfig()' },
            { id: 'l2', code: 'for (const item of cfg.items) {' },
            { id: 'l3', code: '  processItem(item)' },
            { id: 'l4', code: '}' },
            { id: 'l5', code: 'return cfg' },
          ]
        : [{ id: 'l1', code: 'return result' }],
      position: basePos,
    }]

    let sourceStep: string | undefined
    if (parent) {
      const parentLines = nodeLines(parent)
      const usedLines = new Set(doc.edges.filter(e => e.source === parent.id && e.sourceStep).map(e => e.sourceStep))
      const freeLine = parentLines.find(l => !usedLines.has(l.id) && !isStructuralOnly(l.code))
      if (freeLine) {
        sourceStep = freeLine.id
      } else {
        sourceStep = 'l' + (parentLines.length + 1) + '_' + Math.random().toString(36).slice(2, 4)
        upsertNodes.unshift({
          id: parent.id,
          body: [...parentLines, { id: sourceStep, code: newSymbol }],
        })
      }
    }

    const next = applyCodemapPatch(doc, {
      upsertNodes,
      upsertEdges: parent
        ? [{ id: `${parent.id}${sourceStep ? ':' + sourceStep : ''}->${id}`, source: parent.id, sourceStep, target: id, kind: 'call' }]
        : [],
    })
    commitDoc(next, true)
    setSelectedEdgeId(null)
    setSelectedNodeId(id)
  }, [doc, selectedNodeId, commitDoc])

  const visible = useMemo(() => visibleCodemapGraph(doc), [doc])
  const chain = useMemo(() => relatedChain(visible, selectedNodeId), [visible, selectedNodeId])
  const fallbackLayout = useMemo(() => layoutCodemap(visible, doc.direction), [visible, doc.direction])
  const hasChildrenSet = useMemo(() => {
    const set = new Set<string>()
    for (const edge of doc.edges) set.add(edge.source)
    return set
  }, [doc.edges])
  const visibleNodeMap = useMemo(() => new Map(visible.nodes.map(n => [n.id, n])), [visible.nodes])
  const linkedStepsByNode = useMemo(() => {
    const map = new Map<string, Map<string, string[]>>()
    for (const edge of visible.edges) {
      if (!edge.sourceStep) continue
      if (!map.has(edge.source)) map.set(edge.source, new Map())
      const stepMap = map.get(edge.source)!
      if (!stepMap.has(edge.sourceStep)) stepMap.set(edge.sourceStep, [])
      const targetNode = visibleNodeMap.get(edge.target)
      stepMap.get(edge.sourceStep)!.push(targetNode?.symbol || targetNode?.title || edge.target)
    }
    return map
  }, [visible.edges, visibleNodeMap])

  const hoverFocus = useMemo(() => {
    const edgeIds = new Set<string>()
    const targetNodeIds = new Set<string>()
    const sourceStepKeys = new Set<string>()
    if (hoveredStep) {
      sourceStepKeys.add(`${hoveredStep.nodeId}::${hoveredStep.stepId}`)
      for (const edge of visible.edges) {
        if (edge.source === hoveredStep.nodeId && edge.sourceStep === hoveredStep.stepId) {
          edgeIds.add(edge.id)
          targetNodeIds.add(edge.target)
        }
      }
    }
    if (hoveredEdgeId) {
      const edge = visible.edges.find(e => e.id === hoveredEdgeId)
      if (edge) {
        edgeIds.add(edge.id)
        targetNodeIds.add(edge.target)
        if (edge.sourceStep) sourceStepKeys.add(`${edge.source}::${edge.sourceStep}`)
      }
    }
    return { edgeIds, targetNodeIds, sourceStepKeys }
  }, [hoveredStep, hoveredEdgeId, visible.edges])

  const activeStepsByNode = useMemo(() => {
    const map = new Map<string, Set<string>>()
    const add = (nodeId: string, stepId?: string) => {
      if (!stepId) return
      if (!map.has(nodeId)) map.set(nodeId, new Set())
      map.get(nodeId)!.add(stepId)
    }
    for (const key of hoverFocus.sourceStepKeys) {
      const [nodeId, stepId] = key.split('::')
      add(nodeId, stepId)
    }
    if (selectedEdgeId) {
      const edge = visible.edges.find(e => e.id === selectedEdgeId)
      if (edge?.sourceStep) add(edge.source, edge.sourceStep)
    }
    if (selectedNodeId) {
      for (const edge of visible.edges) {
        if (edge.target === selectedNodeId && edge.sourceStep) add(edge.source, edge.sourceStep)
      }
    }
    return map
  }, [hoverFocus.sourceStepKeys, selectedEdgeId, selectedNodeId, visible.edges])

  const rfNodes = useMemo(() => visible.nodes.map(node => {
    let relation = ''
    if (hoverFocus.targetNodeIds.has(node.id)) {
      relation = 'hover-target'
    } else if (selectedNodeId) {
      if (node.id === selectedNodeId) relation = 'active'
      else if (chain.upstream.has(node.id)) relation = 'upstream'
      else if (chain.downstream.has(node.id)) relation = 'downstream'
      else relation = 'dim'
    }
    return {
      id: node.id,
      type: 'codemapNode',
      position: node.position ?? fallbackLayout[node.id] ?? { x: 0, y: 0 },
      dragHandle: '.cm-grip',
      selected: node.id === selectedNodeId,
      style: { width: CODEMAP_NODE_WIDTH },
      data: {
        node,
        direction: doc.direction,
        selected: node.id === selectedNodeId,
        relation,
        hiddenCount: visible.hiddenCounts.get(node.id) || 0,
        hasChildren: hasChildrenSet.has(node.id),
        linkedSteps: linkedStepsByNode.get(node.id) || new Map(),
        activeSteps: activeStepsByNode.get(node.id) || new Set(),
        onToggleCollapse: handleToggleCollapse,
        onToggleBodyCollapse: handleToggleBodyCollapse,
        onOpenFile: handleOpenFile,
        onDrillStep: handleDrillStep,
        onHoverStep: handleHoverStep,
      },
    }
  }), [
    visible,
    fallbackLayout,
    doc.direction,
    selectedNodeId,
    chain,
    hoverFocus.targetNodeIds,
    hasChildrenSet,
    linkedStepsByNode,
    activeStepsByNode,
    handleToggleCollapse,
    handleToggleBodyCollapse,
    handleOpenFile,
    handleDrillStep,
    handleHoverStep,
  ])

  const rfEdges = useMemo(() => {
    const hasHover = hoverFocus.edgeIds.size > 0
    return visible.edges.map(edge => {
      const onChain = selectedNodeId ? chain.edges.has(edge.id) : false
      const isSelected = edge.id === selectedEdgeId
      const isHovered = hoverFocus.edgeIds.has(edge.id)
      const dashed = CODEMAP_EDGE_KINDS[edge.kind]?.dashed
      const active = isHovered || isSelected || onChain
      const sourceNode = visibleNodeMap.get(edge.source)
      const sourceLines = sourceNode ? nodeLines(sourceNode) : []
      const lineIdx = edge.sourceStep && sourceLines.length
        ? sourceLines.findIndex(l => l.id === edge.sourceStep)
        : -1
      const validLine = !sourceNode?.bodyCollapsed && lineIdx >= 0
      const lineOffset = validLine ? 22 + (lineIdx % 6) * 11 : 26
      const dimmed = (hasHover && !isHovered) || (!hasHover && selectedNodeId && !active)
      const edgeLabel = edge.label || (validLine && sourceLines.length > 1 ? `L${lineIdx + 1}` : undefined)
      return {
        id: edge.id,
        source: edge.source,
        sourceHandle: validLine ? edge.sourceStep : 'default-out',
        target: edge.target,
        targetHandle: 'in',
        type: 'smoothstep',
        label: edgeLabel,
        animated: isHovered,
        zIndex: isHovered ? 4 : active ? 2 : 0,
        pathOptions: { borderRadius: 12, offset: lineOffset },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 12,
          height: 12,
          color: active ? 'var(--st-edge-active)' : 'var(--st-edge)',
        },
        style: {
          stroke: active ? 'var(--st-edge-active)' : 'var(--st-edge)',
          strokeWidth: isHovered ? 2.1 : active ? 1.75 : 1.3,
          strokeDasharray: dashed ? '5 4' : undefined,
          opacity: dimmed ? 0.24 : 1,
          transition: 'opacity 140ms ease, stroke-width 140ms ease',
        },
        labelStyle: {
          fill: active ? 'var(--st-path)' : 'var(--st-muted)',
          fontSize: 10,
          fontWeight: active ? 620 : 520,
          fontFamily: "var(--cm-mono, 'Cascadia Code', Consolas, monospace)",
        },
        labelBgStyle: {
          fill: 'var(--st-bg)',
          fillOpacity: 0.96,
          stroke: active ? 'var(--st-path)' : 'var(--st-line)',
          strokeWidth: 0.75,
        },
        labelBgPadding: [5, 2] as [number, number],
        labelBgBorderRadius: 99,
      }
    })
  }, [visible, visibleNodeMap, selectedNodeId, selectedEdgeId, chain, hoverFocus.edgeIds])

  const selectedNode = useMemo(() => doc.nodes.find(n => n.id === selectedNodeId) || null, [doc.nodes, selectedNodeId])
  const selectedEdge = useMemo(() => doc.edges.find(e => e.id === selectedEdgeId) || null, [doc.edges, selectedEdgeId])
  const [bodyDraft, setBodyDraft] = useState('')

  useEffect(() => {
    setBodyDraft(selectedNode ? nodeLines(selectedNode).map(l => l.code).join('\n') : '')
  }, [selectedNode?.id])

  const onConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target || connection.source === connection.target) return
    const sourceStep = connection.sourceHandle && connection.sourceHandle !== 'default-out' ? connection.sourceHandle : undefined
    const id = `${connection.source}${sourceStep ? ':' + sourceStep : ''}->${connection.target}`
    commitDoc(applyCodemapPatch(doc, {
      upsertEdges: [{ id, source: connection.source, sourceStep, target: connection.target, kind: 'call' }],
    }), true)
    setSelectedNodeId(null)
    setSelectedEdgeId(id)
  }, [doc, commitDoc])

  const onNodeDragStop = useCallback((_: any, rfNode: any) => {
    commitDoc(applyCodemapPatch(doc, {
      upsertNodes: [{ id: rfNode.id, position: { x: rfNode.position.x, y: rfNode.position.y } }],
    }), true)
  }, [doc, commitDoc])

  const updateSelectedNode = (patch: Record<string, any>) => {
    if (!selectedNode) return
    commitDoc(applyCodemapPatch(doc, { upsertNodes: [{ id: selectedNode.id, ...patch }] }))
  }

  const updateSelectedEdge = (patch: Record<string, any>) => {
    if (!selectedEdge) return
    commitDoc(applyCodemapPatch(doc, { upsertEdges: [{ ...selectedEdge, ...patch }] }))
  }

  const nodeIncomingCount = selectedNode ? doc.edges.filter(e => e.target === selectedNode.id).length : 0
  const nodeOutgoingCount = selectedNode ? doc.edges.filter(e => e.source === selectedNode.id).length : 0

  return (
    <div className="cm-view" ref={surfaceRef}>
      <header className="cm-bar">
        <button type="button" className="cm-back" onClick={onBack} title="返回学习树 (Esc)">
          <ArrowLeft size={15} aria-hidden />
          <span>{treeTitle || '学习树'}</span>
        </button>
        <span className="cm-crumb-sep" aria-hidden>/</span>
        <Workflow size={15} className="cm-crumb-icon" aria-hidden />
        <input
          className="cm-title-input"
          value={doc.title}
          aria-label="调用图标题"
          onChange={(e) => commitDoc({ ...doc, title: e.target.value })}
          onBlur={() => study.materialDrafts.commit(material)}
        />
        <span className="cm-stats">
          {doc.nodes.length} 函数 · {doc.edges.length} 调用
        </span>
        <div className="cm-bar-actions">
          <button
            type="button"
            className="cm-bar-btn"
            onClick={() => handleAutoLayout(doc.direction === 'TB' ? 'LR' : 'TB')}
            title={doc.direction === 'TB' ? '切换为横向调用链 (LR)' : '切换为纵向调用链 (TB)'}
          >
            {doc.direction === 'TB' ? <ArrowDownUp size={14} aria-hidden /> : <ArrowLeftRight size={14} aria-hidden />}
            <span>{doc.direction === 'TB' ? '纵向' : '横向'}</span>
          </button>
          <button type="button" className="cm-bar-btn" onClick={() => handleAutoLayout()} title="重新自动排版">
            <Network size={14} aria-hidden />
            <span>排版</span>
          </button>
          <button type="button" className="cm-bar-btn" onClick={handleAddNode} title="手动添加函数节点">
            <Plus size={14} aria-hidden />
            <span>函数</span>
          </button>
          <button
            type="button"
            className={'cm-bar-btn cm-bar-primary ' + (showAiBar ? 'active' : '')}
            onClick={() => setShowAiBar(v => !v)}
            disabled={!!pendingJob}
          >
            {pendingJob ? <Loader2 size={14} className="cm-spin" aria-hidden /> : <GitBranch size={14} aria-hidden />}
            <span>{pendingJob ? pendingJob.label : doc.nodes.length ? 'AI 调整' : 'AI 生成'}</span>
          </button>
        </div>
      </header>

      {(showAiBar || (doc.nodes.length === 0 && !pendingJob)) && (
        <form
          className="cm-ai-bar"
          onSubmit={(e) => {
            e.preventDefault()
            if (!aiPrompt.trim()) return
            if (doc.nodes.length === 0) {
              void runAiRequest(buildCodemapGeneratePrompt(aiPrompt.trim()), 'generate', '正在生成调用图…')
            } else {
              void runAiRequest(buildCodemapPatchPrompt(doc, null, aiPrompt.trim()), 'patch', '正在定点更新…')
            }
          }}
        >
          <input
            autoFocus={showAiBar}
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder={
              doc.nodes.length === 0
                ? '输入入口函数或问题，例如：DSH Host 是怎么通过 Cordis 装配并启动的？'
                : '输入对调用图的调整要求，例如：补充 session-projection 的挂载函数'
            }
          />
          <button type="submit" disabled={!aiPrompt.trim() || !!pendingJob}>
            <Send size={13} aria-hidden />
            <span>{doc.nodes.length === 0 ? '生成调用图' : '应用修改'}</span>
          </button>
          {doc.nodes.length > 0 && (
            <button type="button" className="cm-ai-close" aria-label="关闭" onClick={() => setShowAiBar(false)}>
              <X size={14} />
            </button>
          )}
        </form>
      )}

      {pendingJob && (
        <div className="cm-banner cm-banner-busy" role="status">
          <Loader2 size={14} className="cm-spin" aria-hidden />
          <span>{pendingJob.label}（Agent 正在核对工作区源码，完成后自动更新此图）</span>
        </div>
      )}
      {notice && !pendingJob && (
        <div className="cm-banner" role="status">{notice}</div>
      )}
      {error && (
        <div className="cm-banner cm-banner-error" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setError('')}><X size={13} /></button>
        </div>
      )}

      <div className="cm-stage">
        {doc.nodes.length === 0 && !pendingJob ? (
          <div className="cm-empty">
            <Layers size={28} strokeWidth={1.5} aria-hidden />
            <h3>从入口函数或问题开始构建调用图</h3>
            <p>
              每个节点代表一个关键函数，内部展示提炼后的极简骨架代码（保留 if / for / while 控制流），
              直接从对应调用行拉出连线指向下游函数，并附带具体运行时输入/输出样例值。
            </p>
            <button type="button" className="cm-empty-manual" onClick={handleAddNode}>
              <Plus size={14} aria-hidden />
              先手动创建第一个函数
            </button>
          </div>
        ) : (
          <ReactFlow
            proOptions={{ hideAttribution: true }}
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={nodeTypes}
            onInit={(instance) => {
              flowRef.current = instance
              requestAnimationFrame(() => instance.fitView({ padding: 0.16, maxZoom: 1 }))
            }}
            onNodeClick={(_, node) => {
              setSelectedEdgeId(null)
              setSelectedNodeId(node.id)
            }}
            onEdgeClick={(_, edge) => {
              setSelectedNodeId(null)
              setSelectedEdgeId(edge.id)
            }}
            onEdgeMouseEnter={(_, edge) => setHoveredEdgeId(edge.id)}
            onEdgeMouseLeave={() => setHoveredEdgeId(null)}
            onPaneClick={() => {
              setSelectedNodeId(null)
              setSelectedEdgeId(null)
            }}
            onConnect={onConnect}
            onNodeDragStop={onNodeDragStop}
            panOnDrag={[]}
            panActivationKeyCode={null}
            minZoom={0.25}
            maxZoom={1.6}
            deleteKeyCode={null}
          >
            <CanvasBackground />
            <Panel position="bottom-left" className="cm-hint-panel">
              <span>点击函数编辑骨架代码与入参/返回值 · 悬停代码行可钻取或拖出连线 · 右键平移</span>
              <button
                type="button"
                aria-label="适配全图"
                title="适配全图"
                onClick={() => flowRef.current?.fitView({ padding: 0.16, maxZoom: 1, duration: 180 })}
              >
                <Scan size={14} />
              </button>
            </Panel>
          </ReactFlow>
        )}

        {(selectedNode || selectedEdge) && (
          <aside className="cm-inspector" aria-label="函数与调用关系编辑器">
            {selectedNode ? (
              <>
                <header className="cm-inspector-head">
                  <SlidersHorizontal size={14} aria-hidden />
                  <strong>{selectedNode.symbol || selectedNode.title}</strong>
                  <button type="button" aria-label="关闭面板" onClick={() => setSelectedNodeId(null)}>
                    <X size={14} />
                  </button>
                </header>

                <div className="cm-inspector-ai">
                  <button
                    type="button"
                    className="cm-drill-btn"
                    disabled={!!pendingJob}
                    onClick={() =>
                      void runAiRequest(
                        buildCodemapDrilldownPrompt(doc, selectedNode.id),
                        'drilldown',
                        `正在钻取 ${selectedNode.symbol || selectedNode.title}…`,
                      )
                    }
                  >
                    <CornerDownRight size={13} aria-hidden />
                    <span>AI 向下钻取内部调用</span>
                  </button>
                  <form
                    className="cm-node-patch-form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (!nodePatchPrompt.trim()) return
                      void runAiRequest(
                        buildCodemapPatchPrompt(doc, selectedNode.id, nodePatchPrompt.trim()),
                        'patch',
                        `正在定点修正 ${selectedNode.symbol || selectedNode.title}…`,
                      )
                    }}
                  >
                    <input
                      value={nodePatchPrompt}
                      onChange={(e) => setNodePatchPrompt(e.target.value)}
                      placeholder="对着此函数提修改意见，如：补充真实参数值…"
                    />
                    <button type="submit" disabled={!nodePatchPrompt.trim() || !!pendingJob} aria-label="发送定点修改">
                      <Send size={12} />
                    </button>
                  </form>
                </div>

                <div className="cm-inspector-fields">
                  <div className="cm-field-row">
                    <label style={{ flex: 1 }}>
                      <span>函数名</span>
                      <input
                        className="cm-mono"
                        value={selectedNode.symbol || ''}
                        placeholder="composePatches()"
                        onChange={(e) => updateSelectedNode({ symbol: e.target.value })}
                      />
                    </label>
                    <label style={{ width: 100 }}>
                      <span>所属类 / 模块</span>
                      <input
                        className="cm-mono"
                        value={selectedNode.owner || ''}
                        placeholder="Loader"
                        onChange={(e) => updateSelectedNode({ owner: e.target.value })}
                      />
                    </label>
                  </div>

                  <label>
                    <span>一句话职责</span>
                    <input
                      value={selectedNode.title}
                      onChange={(e) => updateSelectedNode({ title: e.target.value })}
                    />
                  </label>

                  <div className="cm-field-row">
                    <label style={{ flex: 1 }}>
                      <span>文件路径</span>
                      <input
                        className="cm-mono"
                        value={selectedNode.file || ''}
                        placeholder="packages/..."
                        onChange={(e) => updateSelectedNode({ file: e.target.value })}
                      />
                    </label>
                    <label style={{ width: 64 }}>
                      <span>行号</span>
                      <input
                        className="cm-mono"
                        type="number"
                        min={1}
                        value={selectedNode.line ?? ''}
                        onChange={(e) => {
                          const val = parseInt(e.target.value, 10)
                          updateSelectedNode({ line: Number.isFinite(val) && val > 0 ? val : undefined })
                        }}
                      />
                    </label>
                  </div>

                  <div className="cm-list-section">
                    <div className="cm-list-head">
                      <span>输入参数（参数名 = 具体值）</span>
                      <button
                        type="button"
                        onClick={() => updateSelectedNode({
                          params: [...(selectedNode.params || []), { name: 'arg', value: '' }],
                        })}
                      >
                        <Plus size={11} />添加
                      </button>
                    </div>
                    {(selectedNode.params || []).map((param, idx) => (
                      <div key={idx} className="cm-param-edit">
                        <input
                          className="cm-mono cm-param-name"
                          value={param.name}
                          placeholder="参数名"
                          onChange={(e) => {
                            const next = [...(selectedNode.params || [])]
                            next[idx] = { ...next[idx], name: e.target.value }
                            updateSelectedNode({ params: next })
                          }}
                        />
                        <span className="cm-eq">=</span>
                        <input
                          className="cm-mono cm-param-val"
                          value={param.value}
                          placeholder="具体样例值"
                          onChange={(e) => {
                            const next = [...(selectedNode.params || [])]
                            next[idx] = { ...next[idx], value: e.target.value }
                            updateSelectedNode({ params: next })
                          }}
                        />
                        <button
                          type="button"
                          aria-label="删除参数"
                          onClick={() => updateSelectedNode({
                            params: (selectedNode.params || []).filter((_, i) => i !== idx),
                          })}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>

                  <label>
                    <span>返回值（具体样例值）</span>
                    <input
                      className="cm-mono"
                      value={selectedNode.returns || ''}
                      placeholder='例如 Context { sessions, agents }'
                      onChange={(e) => updateSelectedNode({ returns: e.target.value })}
                    />
                  </label>

                  <div className="cm-list-section">
                    <div className="cm-list-head">
                      <span>骨架代码（缩进表示 if / for / while 控制流）</span>
                    </div>
                    <textarea
                      className="cm-mono cm-body-editor"
                      rows={Math.max(4, Math.min(12, bodyDraft.split('\n').length + 1))}
                      spellCheck={false}
                      value={bodyDraft}
                      placeholder={'const cfg = loadProfile(profile)\nfor (const layer of cfg.layers) {\n  mountPlugin(ctx, layer)\n}\nreturn ctx.start()'}
                      onChange={(e) => {
                        const text = e.target.value
                        setBodyDraft(text)
                        updateSelectedNode({ body: syncBodyFromText(nodeLines(selectedNode), text), steps: [] })
                      }}
                      onBlur={() => study.materialDrafts.commit(material)}
                    />
                  </div>

                  <label>
                    <span>角色</span>
                    <div className="cm-role-pills">
                      {(Object.keys(CODEMAP_ROLES) as Array<keyof typeof CODEMAP_ROLES>).map(role => (
                        <button
                          key={role}
                          type="button"
                          aria-pressed={selectedNode.role === role}
                          onClick={() => updateSelectedNode({ role })}
                        >
                          {CODEMAP_ROLES[role].label}
                        </button>
                      ))}
                    </div>
                  </label>

                  <label>
                    <span>备注</span>
                    <textarea
                      rows={2}
                      value={selectedNode.note || ''}
                      placeholder="记录关键设计意图…"
                      onChange={(e) => updateSelectedNode({ note: e.target.value })}
                    />
                  </label>
                </div>

                <footer className="cm-inspector-foot">
                  {nodeIncomingCount > 0 && nodeOutgoingCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        commitDoc(removeCodemapNode(doc, selectedNode.id, true), true)
                        setSelectedNodeId(null)
                      }}
                    >
                      省略并重连
                    </button>
                  )}
                  <button
                    type="button"
                    className="cm-danger"
                    onClick={() => {
                      commitDoc(removeCodemapNode(doc, selectedNode.id, false), true)
                      setSelectedNodeId(null)
                    }}
                  >
                    <Trash2 size={13} aria-hidden />
                    删除
                  </button>
                </footer>
              </>
            ) : selectedEdge ? (
              <>
                <header className="cm-inspector-head">
                  <SlidersHorizontal size={14} aria-hidden />
                  <strong>调用关系编辑</strong>
                  <button type="button" aria-label="关闭面板" onClick={() => setSelectedEdgeId(null)}>
                    <X size={14} />
                  </button>
                </header>
                <div className="cm-inspector-fields">
                  {(() => {
                    const srcNode = doc.nodes.find(n => n.id === selectedEdge.source)
                    const srcLines = srcNode ? nodeLines(srcNode) : []
                    if (!srcLines.length) return null
                    return (
                      <label>
                        <span>触发代码行（{srcNode?.symbol || srcNode?.title}）</span>
                        <select
                          className="cm-mono cm-select"
                          value={selectedEdge.sourceStep || ''}
                          onChange={(e) => updateSelectedEdge({ sourceStep: e.target.value || undefined })}
                        >
                          <option value="">（绑定到函数整体）</option>
                          {srcLines.map((line, idx) => (
                            <option key={line.id} value={line.id}>
                              L{idx + 1}: {line.code.trim()}
                            </option>
                          ))}
                        </select>
                      </label>
                    )
                  })()}
                  <label>
                    <span>关系标签</span>
                    <input
                      value={selectedEdge.label || ''}
                      placeholder="例如 传入 config / 异步回调"
                      onChange={(e) => updateSelectedEdge({ label: e.target.value })}
                    />
                  </label>
                  <label>
                    <span>关系类型</span>
                    <div className="cm-role-pills">
                      {(Object.keys(CODEMAP_EDGE_KINDS) as Array<keyof typeof CODEMAP_EDGE_KINDS>).map(kind => (
                        <button
                          key={kind}
                          type="button"
                          aria-pressed={selectedEdge.kind === kind}
                          onClick={() => updateSelectedEdge({ kind })}
                        >
                          {CODEMAP_EDGE_KINDS[kind].label}
                        </button>
                      ))}
                    </div>
                  </label>
                </div>
                <footer className="cm-inspector-foot">
                  <button
                    type="button"
                    className="cm-danger"
                    onClick={() => {
                      commitDoc(applyCodemapPatch(doc, { removeEdgeIds: [selectedEdge.id] }), true)
                      setSelectedEdgeId(null)
                    }}
                  >
                    <Trash2 size={13} aria-hidden />
                    删除连线
                  </button>
                </footer>
              </>
            ) : null}
          </aside>
        )}
      </div>
    </div>
  )
}

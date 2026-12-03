import { createPortal } from 'react-dom'
import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  GitBranch,
  BookOpen,
  SquarePen,
  Eye,
  Trash2,
  PanelRightOpen,
  PanelRightClose,
  Plus,
  Ellipsis,
  GripHorizontal,
  RotateCcw,
  Maximize2,
  Minimize2,
  CircleDot,
  Code2,
  FileText,
  Workflow,
  AlertCircle,
  X,
} from 'lucide-react'
import {
  ReactFlow,
  Handle,
  Position,
  NodeResizer,
  useStore,
  type ReactFlowInstance,
  type Viewport,
} from '@xyflow/react'
import { isQuoteBranch, nearestTurn, pathTo, type Anchor, type CanvasNode, type Material, type Turn } from './tree'
import { markdownCardTitle, materialLabel } from '../material.js'
import { ExportDialog } from './ExportDialog'
import { exportMarkdown, type ExportScope } from './exportMarkdown'
import { MarkdownBody, MaterialCard, MaterialHistory, NotePreview } from './MaterialCard'
import { nodeMarks } from '../nodeMarks.js'
import { NodeMarkPicker } from './NodeMarkPicker'
import { SourceEditor } from './SourceEditor'
import { directionOf, indexBranches, setBranchFolds, setIndividualFolds, useBranchFolds, visibleBranches } from './branchFolds'
import { BranchOutlet } from './BranchOutlet'
import { BranchInlet } from './BranchInlet'
import { locate, selectionAt } from './selection'
import { NativeBoundary } from './NativeFrame'
import { CanvasBackground } from './CanvasBackground'
import { arrange, extendDown, moveBranches, sizeOf, LAYOUT_VERSION, type Positions, type Sizes } from './layout'
import { adaptLayout, type Rects } from './adaptive'
import { useAdaptiveNodes } from './useAdaptiveNodes'
import { NativeComposerSeat } from './NativeComposer'
import { CanvasTools } from './CanvasTools'
import { CanvasMiniMap } from './CanvasMiniMap'
import { ViewportAnswer } from './ViewportAnswer'
import { rasterPolicy, visibleHeaderRaster } from './raster'
import { bindRightPan } from './rightPan'
import { NativeTurnSeat } from './NativeTurn'
import { useNodePending, NativeInteractionSeat, RunningStatus } from './NativeInteraction'
import { COMPACT_CARD_SIZE, DEFAULT_CARD_SIZE, MIN_CARD_SIZE } from './cardSize'
import { CodemapView } from './CodemapView'
import { emptyCodemap, parseCodemap, serializeCodemap } from '../codemap.js'

const MAP_LAYOUT_VERSION = 4

const UI = createContext<any>(null)
const Interaction = createContext<any>(null)

function DeleteCardButton({ node }) {
  const ui = useContext(UI)
  if (!node.kind && !node.logged) return null
  const counts = ui.counts.get(node.id)
  const descendants = (counts?.card || 0) + (counts?.quote || 0)
  const label = !node.parentId ? '删除整棵学习树' : descendants ? '删除此分支' : '删除卡片'
  return <button type="button" className="st-delete-trigger" aria-label={label} title={label}
    onClick={() => ui.requestDelete({ node, count: descendants + 1, label })}><Trash2 size={14} aria-hidden />删除</button>
}

function DeleteConfirmation({ action, onCancel, onConfirm }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = React.useId()
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className="st-delete-dialog" aria-labelledby={title} onCancel={onCancel}>
    <strong id={title}>{action.label}？</strong>
    <p>将删除「{action.node.title || action.node.question}」{action.count > 1 ? '及其 ' + (action.count - 1) + ' 个后代节点' : ''}。</p>
    <footer><button autoFocus onClick={onCancel}>取消</button><button onClick={onConfirm}>确认删除</button></footer>
  </dialog>
}
const states = {
  preparing: '正在创建会话',
  sending: '等待回答',
  failed: '生成失败',
  stopped: '已停止',
  complete: '正在读取回答…',
}
const Body = React.memo(function Body({ n, text }: { n: Turn; text: string }) {
  return (
    <div className="st-md nodrag nopan nowheel" data-answer={n.id}>
      <MarkdownBody text={text} />
    </div>
  )
})
const Answer = React.memo(function Answer({ study, n }) {
  const source = study.answerSource(n.id)
  const text = useSyncExternalStore(source.subscribe, source.getSnapshot)
  return <>
    <NativeTurnSeat study={study} node={n}><Body n={n} text={text || n.error || study.issues.get(n.id) ||
      (study.answers.has(n.id) && n.status === 'complete' ? '本轮没有文本回复' : states[n.status])} /></NativeTurnSeat>
    {n.promptRecorded && n.status === 'failed' && n.endSeq != null && <RetryAnswer key={n.endSeq} study={study} node={n} />}
  </>
})
function RetryAnswer({ study, node }) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const retry = async event => {
    event.stopPropagation()
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      await study.call('retryTurn', { request: { sessionId: node.sessionId, id: node.id, endSeq: node.endSeq } })
    } catch (error) {
      setError(error.message)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  return <div className="st-retry-answer nodrag nopan">
    <button type="button" onClick={retry} disabled={busy}><RotateCcw size={14} aria-hidden />{busy ? '正在重试…' : '重试'}</button>
    {error && <span role="alert">{error}</span>}
  </div>
}
function Composer({ id }) {
  const ui = useContext(UI)
  const node: CanvasNode = ui.byId.get(id)
  const origin = nearestTurn(ui.study.nodes, node)
  const pending = useNodePending(ui.study, node.kind ? null : node)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current, card = element?.closest<HTMLElement>('.st-card')
    if (!element || !card) return
    const observer = new ResizeObserver(() => card.style.setProperty('--st-composer-space', element.offsetHeight + 10 + 'px'))
    observer.observe(element)
    return () => { observer.disconnect(); card.style.removeProperty('--st-composer-space') }
  }, [])
  return <div ref={ref} className="st-card-composer">{pending
    ? <NativeInteractionSeat study={ui.study} node={node} />
    : !node.kind && node.endSeq == null ? <RunningStatus study={ui.study} node={node} />
    : node.kind && origin?.endSeq == null ? <span className="st-material-context">来源问答结束后可以提问</span>
    : <NativeComposerSeat study={ui.study} parent={node} />}</div>
}
function CardStatus({ study, node }) {
  const pending = useNodePending(study, node)
  if (pending) return <span className="st-generating">{pending.kind === 'approval' ? '等待审批' : '等待回答'}</span>
  return node.status === 'sending' || node.status === 'preparing' ? <span className="st-generating">生成中</span> : null
}
function CardNoteView({ study, node, editing }) {
  const [, refresh] = useReducer(value => value + 1, 0)
  const source = study.answerSource(node.id)
  const original = useSyncExternalStore(source.subscribe, () => study.finalAnswers.get(node.id))
  const drafts = study.noteDrafts
  const note = drafts.read(study.noteFor(node))
  if (!note.revision && original === undefined)
    return <span role="status">{study.issues.get(node.id) || '正在读取回答…'}</span>
  if (editing) return <div data-note-source>
    <SourceEditor node={{ ...note, kind: 'markdown' }} wrap autoFocus={false} maxLength={Infinity}
      onChange={content => { drafts.edit(note, { content }); refresh() }} onCommit={() => drafts.commit(note)} />
  </div>
  return <div className="st-note-preview st-native-controls" data-note-source data-answer={node.id}><NotePreview text={note.content} /></div>
}

function compactSnippet(node: CanvasNode, title: string) {
  if (node.kind === 'codemap') {
    const cm = parseCodemap(node.content, title)
    const entry = cm.nodes[0]?.symbol || cm.nodes[0]?.title || cm.focus || '点击进入调用图画布'
    return {
      kind: 'code' as const,
      lang: cm.nodes.length ? `${cm.nodes.length} 节点 · ${cm.edges.length} 边` : '空白',
      text: entry,
    }
  }
  if (node.kind === 'code') {
    const first = node.content.split(/\r?\n/).map(line => line.trim()).find(Boolean)
    return { kind: 'code' as const, lang: node.language || 'code', text: first || '空白代码片段' }
  }
  if (node.kind === 'markdown') {
    const lines = node.content.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    const body = lines.find(line => line.replace(/^(?:#{1,6}|>|[-*+])\s+/, '') !== title) || lines[0] || '空白笔记'
    return { kind: 'text' as const, text: body.replace(/^(?:#{1,6}|>|[-*+])\s+/, '') }
  }
  if (node.status === 'failed' && node.error) return { kind: 'error' as const, text: node.error }
  const q = node.question.trim().replace(/\s+/g, ' ')
  if (q && q !== title.trim()) return { kind: 'text' as const, text: q }
  return null
}

function Card({ data, resizing: nodeResizing }) {
  const ui = useContext(UI),
    n: CanvasNode = data.turn
  const interaction = useContext(Interaction)
  const active = n.id === ui.active
  const expanded = !!data.expanded
  const pending = useNodePending(ui.study, n.kind ? null : n)
  const noteMode = !n.kind && n.logged && n.endSeq != null && ui.prefs.noteViews?.[n.id]
  const [editingNote, setEditingNote] = useState(false)
  const mark = n.mark && nodeMarks[n.mark]
  const customSize = expanded && ui.prefs.dimensions[n.id]
  const card = useRef<HTMLElement>(null)
  const header = useRef<HTMLElement>(null)
  const focusMaterial = n.kind && ui.newMaterialId === n.id
  useEffect(() => {
    if (pending && !expanded) ui.setCardExpanded(n.id, true)
  }, [pending, expanded, n.id])
  useLayoutEffect(() => {
    if (focusMaterial) ui.clearMaterialFocus(n.id)
  }, [focusMaterial, n.id])
  useEffect(() => {
    if (!expanded) return
    const body = card.current?.querySelector<HTMLElement>('.st-body')
    if (!body || n.kind || n.endSeq !== null) return
    let pinned = true, frame = 0
    const scroll = () => { pinned = body.scrollHeight - body.clientHeight - body.scrollTop < 40 }
    const observer = new MutationObserver(() => {
      if (!pinned || frame) return
      frame = requestAnimationFrame(() => { frame = 0; if (pinned) body.scrollTop = body.scrollHeight })
    })
    body.addEventListener('scroll', scroll)
    observer.observe(body, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); body.removeEventListener('scroll', scroll); cancelAnimationFrame(frame) }
  }, [expanded, n.id, !n.kind && n.endSeq])
  useLayoutEffect(() => {
    if (!card.current) return
    const observer = new ResizeObserver(([entry]) => {
      const size = entry.borderBoxSize?.[0]
      card.current?.style.setProperty('--st-card-height', (size?.blockSize || card.current.offsetHeight) + 'px')
      ui.measure(n.id, {
        width: size?.inlineSize || card.current.offsetWidth,
        height: size?.blockSize || card.current.offsetHeight,
      })
    })
    observer.observe(card.current)
    return () => observer.disconnect()
  }, [n.id, ui.measure])
  useLayoutEffect(() => {
    if (!header.current || !card.current) return
    const unwatch = interaction.headerRaster.observe(header.current)
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize[0].blockSize
      card.current?.style.setProperty('--st-head-space', height + 'px')
    })
    observer.observe(header.current)
    return () => { observer.disconnect(); unwatch() }
  }, [interaction.headerRaster, expanded])

  const title = ui.study.titleFor(n)
  const hasNote = !n.kind && ui.study.notes.has(n.id)
  const isGenerating = !n.kind && (n.status === 'sending' || n.status === 'preparing')
  const isFailed = !n.kind && n.status === 'failed'
  const snippet = !expanded && !n.anchor ? compactSnippet(n, title) : null
  const TypeIcon = n.kind === 'code' ? Code2 : n.kind === 'codemap' ? Workflow : n.kind === 'markdown' ? FileText : !n.parentId ? CircleDot : GitBranch
  const typeLabel = n.kind === 'code' ? '代码' : n.kind === 'codemap' ? '调用图' : n.kind === 'markdown' ? 'Markdown'
    : !n.parentId ? '起点' : isQuoteBranch(n) ? '引用' : '追问'

  return (
    <article
      ref={card}
      data-material-kind={n.kind}
      data-card-mode={expanded ? 'expanded' : 'compact'}
      aria-label={n.kind ? n.question : title}
      data-mark={mark ? n.mark : undefined}
      style={mark ? { '--st-mark': mark.color } as React.CSSProperties : undefined}
      className={
        'st-card ' +
        (expanded ? 'expanded ' : 'compact ') +
        (!n.parentId ? 'st-root ' : '') +
        (active ? 'active ' : '') +
        (customSize || nodeResizing ? 'sized ' : '') +
        (ui.pathIds.has(n.id) ? 'onpath' : '')
      }
      onClick={(event) => {
        if (event.target.closest('[data-answer]') && !window.getSelection()?.isCollapsed) return
        ui.pick(n)
      }}
      onDoubleClick={(event) => {
        if (event.target.closest('button, a, input, textarea')) return
        if (n.kind === 'codemap') {
          event.stopPropagation()
          ui.pick(n)
          ui.openCodemap(n.id)
          return
        }
        if (expanded) return
        event.stopPropagation()
        ui.pick(n)
        ui.setCardExpanded(n.id, true)
      }}
    >
      {active && ui.showCardTools && <div className="st-card-tools nodrag nopan" role="toolbar" aria-label="卡片操作" onClick={event => event.stopPropagation()}>
        {n.kind === 'codemap' ? (
          <button type="button" onClick={() => ui.openCodemap(n.id)} title="进入调用图画布">
            <Workflow size={14} aria-hidden />打开调用图
          </button>
        ) : (
          <button type="button" onClick={() => ui.setCardExpanded(n.id, !expanded)}
            title={expanded ? '收起为概览卡' : '展开阅读全文'}>
            {expanded ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />}
            {expanded ? '收起' : '展开'}
          </button>
        )}
        {!n.kind && n.logged && n.endSeq != null && (
          <button type="button" onClick={() => ui.createCodemap(n)} title="为此问答创建代码调用图">
            <Workflow size={14} aria-hidden />调用图
          </button>
        )}
        <NodeMarkPicker mark={n.mark} onChange={value => ui.setMark(n, value)} />
        <DeleteCardButton node={n} />
        {expanded && noteMode && <button type="button" onClick={() => setEditingNote(!editingNote)}>
          {editingNote ? <Eye size={14} aria-hidden /> : <SquarePen size={14} aria-hidden />}{editingNote ? '预览' : '编辑'}
        </button>}
      </div>}
      {expanded && <NodeResizer
        isVisible={active}
        minWidth={MIN_CARD_SIZE.width}
        minHeight={MIN_CARD_SIZE.height}
        onResizeStart={() => interaction.begin(n.id, 'resize')}
        onResizeEnd={(_, size) => interaction.finish(n.id, size)}
      />}
      <Handle id="incoming" type="target" position={isQuoteBranch(n) ? Position.Left : Position.Top} />
      {n.parentId && <BranchInlet turn={n} onClick={() => ui.toggleBranch(ui.byId.get(n.parentId), n, true)} />}

      {!expanded ? (
        <div className="st-compact-shell st-grip">
          <div className="st-compact-meta">
            <span className="st-compact-type">
              <TypeIcon size={12} aria-hidden />
              <span>{typeLabel}</span>
            </span>
            <span className="st-compact-badges">
              {isGenerating && <span className="st-compact-status generating" title="正在生成"><i />生成中</span>}
              {!isGenerating && isFailed && <span className="st-compact-status failed" title="生成失败"><AlertCircle size={12} aria-hidden />失败</span>}
              {hasNote && <span className="st-compact-note-dot" title="已有笔记"><SquarePen size={11} aria-hidden /></span>}
              <button
                type="button"
                className="st-compact-expand nodrag nopan"
                aria-label={n.kind === 'codemap' ? '打开调用图' : '展开卡片'}
                title={n.kind === 'codemap' ? '进入调用图画布 (双击)' : '展开卡片 (双击)'}
                onClick={(e) => {
                  e.stopPropagation()
                  ui.pick(n)
                  if (n.kind === 'codemap') ui.openCodemap(n.id)
                  else ui.setCardExpanded(n.id, true)
                }}
              >
                {n.kind === 'codemap' ? <Workflow size={12} aria-hidden /> : <Maximize2 size={12} aria-hidden />}
              </button>
            </span>
          </div>
          <h3 className="st-compact-title" title={title}>{title}</h3>
          {n.anchor ? (
            <button
              type="button"
              className="st-compact-quote nodrag nopan"
              title={'定位引用原文：' + n.anchor.text}
              onClick={(e) => { e.stopPropagation(); void ui.back(n) }}
            >
              <span>↖</span>
              <span>{n.anchor.text}</span>
            </button>
          ) : snippet ? (
            <p className={'st-compact-sub ' + snippet.kind}>
              {snippet.kind === 'code' && <code className="st-compact-lang">{snippet.lang}</code>}
              <span>{snippet.text}</span>
            </p>
          ) : null}
        </div>
      ) : <>
        {n.kind ? <ViewportAnswer defer={data.largeTree && !active}>
          <MaterialCard study={ui.study} material={n} autoFocus={focusMaterial} nodeActions={<>
            {n.anchor && <button type="button" title={n.anchor.text} aria-label={'定位引用原文：' + n.anchor.text}
              onClick={() => void ui.back(n)}>↖</button>}
            <button type="button" title="收起为概览卡" aria-label="收起为概览卡"
              onClick={() => ui.setCardExpanded(n.id, false)}><Minimize2 size={14} aria-hidden /></button>
            <GripHorizontal className="st-drag-hint" size={14} aria-hidden />
          </>} />
        </ViewportAnswer> : <header className="st-card-head" ref={header}>
          <div className="st-grip">
            <div className="st-head-meta">
              <div className="st-head-type">
                <i aria-hidden="true" />
                <span className="st-kind">{n.parentId ? (isQuoteBranch(n) ? '引用追问' : '追问') : '学习起点'}</span>
              </div>
              {(n.anchor || n.material) && (
                <button className="st-quote nodrag nopan" title={n.anchor?.text} aria-label={n.anchor ? '定位引用原文：' + n.anchor.text : '查看提问时的资料'}
                  onClick={event => { event.stopPropagation(); ui.back(n) }}>
                  ↖ {n.anchor?.text || '参考资料'}
                </button>
              )}
              <div className="st-head-actions">
                {n.logged && n.endSeq != null && <div className="st-note-tabs nodrag nopan" role="group" aria-label="卡片视图" onClick={e => { e.stopPropagation(); ui.pick(n) }}>
                  <button aria-pressed={!noteMode} onClick={() => { setEditingNote(false); ui.noteView(n.id, false) }}><BookOpen size={13} aria-hidden />原文</button>
                  <button aria-pressed={!!noteMode} onClick={() => { if (!noteMode) setEditingNote(true); ui.noteView(n.id, true) }}><SquarePen size={13} aria-hidden />笔记</button>
                </div>}
                {n.endSeq == null && <CardStatus study={ui.study} node={n} />}
                <button type="button" className="st-head-collapse nodrag nopan" title="收起为概览卡" aria-label="收起为概览卡"
                  onClick={e => { e.stopPropagation(); ui.setCardExpanded(n.id, false) }}><Minimize2 size={13} aria-hidden /></button>
              </div>
            </div>
          </div>
        </header>}
        {!n.kind && (
            <div className="st-answer-region">
            <div className="st-body nowheel nodrag nopan">
              <div className="st-question" title={n.question}>{n.question}</div>
              <ViewportAnswer defer={data.largeTree && !active && n.endSeq != null}>
                {noteMode ? <CardNoteView study={ui.study} node={n} editing={active && editingNote} />
                  : <Answer study={ui.study} n={n} />}
              </ViewportAnswer>
            </div>
            {!n.kind && n.versionOf && ui.byId.has(n.versionOf) && (
              <button
                className="st-fold nodrag"
                onClick={(e) => {
                  e.stopPropagation()
                  ui.focus(ui.byId.get(n.versionOf))
                }}
              >
                查看原问题 ↗
              </button>
            )}
            </div>
        )}
        {active && <Composer key={n.id} id={n.id} />}
      </>}

      <Handle id="card" type="source" position={Position.Bottom} />
      <Handle id="quote" type="source" position={Position.Right} />
      {(['card', 'quote'] as const).map(direction => (
        <BranchOutlet key={direction} direction={direction} count={ui.counts.get(n.id)?.[direction] || 0}
          branches={data.children?.filter(child => directionOf(child) === direction) || []}
          visible={ui.visibleIds} counts={ui.counts}
          onToggle={collapse => ui.toggleFold(n, direction, collapse)}
          onRestore={child => ui.toggleBranch(n, child, false)} />
      ))}
    </article>
  )
}
const nodeTypes = { turn: React.memo(Card, (a, b) => a.data === b.data && a.resizing === b.resizing) }
const emptyPositions: Positions = {}
const emptyPrefs = () => ({
  tree: null,
  selected: {},
  drafts: {},
  expanded: {},
  expandedCards: {} as Record<string, boolean>,
  viewMode: 'map' as 'map' | 'cards',
  positions: {},
  dimensions: {},
  noteViews: {},
  layoutVersions: {},
  edgeStyle: 'curve',
  views: {},
  reader: true,
  width: 480,
  scroll: {},
})
const key = 'dsh-study-tree:view:v1'
function readPrefs() {
  try {
    const saved = { ...emptyPrefs(), ...JSON.parse(localStorage.getItem(key) || '{}') }
    if (saved.edgeStyle === 'straight') saved.edgeStyle = 'rounded-step'
    if (saved.viewMode !== 'map' && saved.viewMode !== 'cards') saved.viewMode = 'map'
    if (!saved.expandedCards || typeof saved.expandedCards !== 'object') saved.expandedCards = {}
    if (!saved.nativeFrameVersion) {
      saved.width = Math.max(480, saved.width)
      saved.nativeFrameVersion = 1
    }
    if (!saved.canvasVersion) {
      for (const [tree, view] of Object.entries(saved.views)) {
        if (view.zoom >= 0.6) continue
        const p = saved.positions[tree]?.[saved.selected[tree] || tree] || { x: 0, y: 0 }
        saved.views[tree] = { x: 40 - p.x, y: 52 - p.y, zoom: 1 }
      }
      saved.canvasVersion = 2
    }
    return saved
  } catch {
    return emptyPrefs()
  }
}

const noMousePan: number[] = []

function CanvasZoomTier({ target }: { target: React.RefObject<HTMLDivElement | null> }) {
  const tier = useStore(s => s.transform[2] < 0.62 ? 'far' : 'near')
  useLayoutEffect(() => {
    if (target.current) target.current.dataset.zoomTier = tier
  }, [target, tier])
  return null
}

// React Flow owns live positions and measurements. Persist coordinates on pointer release.
function Canvas({
  nodes,
  edges,
  onCommit,
  interacting,
  onInit,
  view,
  onView,
  onBlank,
  focusCurrent,
  edgeStyle,
  onEdgeStyle,
  onArrange,
  onExpandAll,
  hiddenCount,
  onAddCard,
  viewMode,
  onViewMode,
}) {
  const { display, onNodesChange, begin, finish } = useAdaptiveNodes(nodes, onCommit, interacting)
  const [headerRaster] = useState(() => visibleHeaderRaster(view.zoom))
  const interaction = React.useMemo(() => ({ begin, finish, headerRaster }), [begin, finish, headerRaster])
  const canvas = useRef<HTMLDivElement>(null), layer = useRef<HTMLElement>(null)
  const camera = useRef<ReactFlowInstance | null>(null)
  const rightDragging = useRef(false)
  const lastSavedView = useRef<Viewport>(view)
  const saveView = useRef(onView)
  saveView.current = onView
  const raster = useRef(null)
  if (!raster.current) raster.current = rasterPolicy(() => {
    if (!layer.current?.isConnected) layer.current = canvas.current?.querySelector('.react-flow__viewport') || null
    return layer.current
  }, view.zoom, headerRaster.settle)
  const settleView = (view: Viewport) => {
    raster.current.end(view)
    const last = lastSavedView.current
    if (last.x === view.x && last.y === view.y && last.zoom === view.zoom) return
    lastSavedView.current = view
    saveView.current(view)
  }
  useEffect(() => {
    const surface = canvas.current?.closest('main')
    if (!surface) return
    return bindRightPan(surface, {
      getViewport: () => camera.current?.getViewport(),
      move: (view) => { void camera.current?.setViewport(view) },
      start: (event) => {
        rightDragging.current = true
        raster.current.start(event)
      },
      end: (view) => {
        rightDragging.current = false
        settleView(view)
      },
    })
  }, [])
  return (
    <Interaction.Provider value={interaction}>
    <ReactFlow
      ref={canvas}
      proOptions={{ hideAttribution: true }}
      nodes={display}
      edges={edges}
      nodeTypes={nodeTypes}
      defaultViewport={view}
      onInit={instance => { camera.current = instance; onInit(instance) }}
      panOnDrag={noMousePan}
      panActivationKeyCode={null}
      onMoveStart={event => { if (!rightDragging.current) raster.current.start(event) }}
      onMove={(_, view) => { if (!rightDragging.current) raster.current.change(view) }}
      onMoveEnd={(_, view) => { if (!rightDragging.current) settleView(view) }}
      onPaneClick={onBlank}
      onNodesChange={onNodesChange}
      onNodeDragStart={(_, node) => begin(node.id, 'drag')}
      onNodeDragStop={(_, node) => finish(node.id)}
      nodesConnectable={false}
      minZoom={0.28}
      maxZoom={1.65}
      deleteKeyCode={null}
    >
      <CanvasBackground />
      <CanvasZoomTier target={canvas} />
      <CanvasMiniMap />
      <CanvasTools
        focusCurrent={focusCurrent}
        edgeStyle={edgeStyle}
        onEdgeStyle={onEdgeStyle}
        onArrange={onArrange}
        onExpandAll={onExpandAll}
        hiddenCount={hiddenCount}
        onAddCard={onAddCard}
        viewMode={viewMode}
        onViewMode={onViewMode}
      />
    </ReactFlow>
    </Interaction.Provider>
  )
}

export function StudyPage({ study, nativeFrame, nativeSessionKey }) {
  const [, redraw] = useReducer((v) => v + 1, 0),
    [prefs, setPrefs] = useState(readPrefs)
  const [selection, setSelection] = useState(null)
  const [dismissedTools, setDismissedTools] = useState<string | null>(null)
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(null)
  const [exportTarget, setExportTarget] = useState<{ id: string; scope: ExportScope } | null>(null)
  const [deleting, setDeleting] = useState(null)
  const [undo, setUndo] = useState(null)
  const deletionPending = useRef(false)
  async function changeBranch(action, remove) {
    if (deletionPending.current) return
    deletionPending.current = true
    setDeleting(null)
    try {
      const seq = await study.setBranchDeleted(action.node, remove, action.count, action.seq)
      setSelection(null)
      if (remove) {
        setUndo({ ...action, seq })
        const target = action.node.parentId || study.nodes.find(row => !row.parentId)?.id
        if (target) study.open(target)
        else study.setActive(null)
      } else {
        setUndo(null)
        study.open(action.node.id)
      }
    } catch (err) { setError(err.message) }
    finally { deletionPending.current = false }
  }
  const [newMaterialId, setNewMaterialId] = useState<string | null>(null)
  const [openCodemapId, setOpenCodemapId] = useState<string | null>(null)
  const [materialHistory, setMaterialHistory] = useState<{ material: Material; versionAnchor?: Anchor; note?: boolean } | null>(null)
  const lock = useRef(false),
    flow = useRef(null),
    root = useRef(null)
  const pendingFocus = useRef<string | null>(null)
  const [focusRevision, requestFocus] = useReducer(v => v + 1, 0)
  const [nativeRevision, retryNative] = useReducer(v => v + 1, 0)
  const roots = React.useMemo(() => study.nodes.filter((n) => !n.parentId), [study.nodes])
  const requested = study.nodes.find((node) => node.id === study.active)
  const treeId = requested?.treeId || roots.find((n) => n.id === prefs.tree)?.id || roots[0]?.id
  const turns = React.useMemo(
      () => study.nodes.filter((n) => n.treeId === treeId),
      [treeId, study.nodes],
    ),
    active = requested?.id || turns.find(row => row.id === prefs.selected[treeId])?.id || treeId
  const byId = React.useMemo(() => new Map(study.nodes.map((n) => [n.id, n])), [study.nodes]),
    path = React.useMemo(() => pathTo(study.nodes, active), [study.nodes, active]),
    pathIds = React.useMemo(() => new Set(path.map((n) => n.id)), [path])
  const activeNode = byId.get(active)
  const treeRoot = byId.get(treeId)
  const canAddMaterial = activeNode && (activeNode.kind || activeNode.logged)
  const folds = useBranchFolds()
  const { children, counts } = React.useMemo(() => indexBranches(turns), [turns])
  const visibleIds = React.useMemo(() => visibleBranches(children, folds, pathIds), [children, folds, pathIds])
  const visibleTurns = React.useMemo(() => turns.filter(n => visibleIds.has(n.id)), [turns, visibleIds])
  useEffect(() => () => study.stopTitles(), [study, treeId])
  useEffect(() => {
    const rest = visibleTurns.filter(n => !pathIds.has(n.id))
    study.scheduleTitles([...path, ...rest])
  }, [study, path, visibleTurns, pathIds])
  const patch = (props) => setPrefs((p) => ({ ...p, ...props }))
  const field = (name, id, value) =>
    setPrefs((p) => ({ ...p, [name]: { ...p[name], [id]: value } }))
  const select = (n) => {
    setDismissedTools(null)
    setIndividualFolds(pathTo(study.nodes, n.id), false)
    if (study.active !== n.id) {
      study.setActive(n.id)
      study.emit()
    }
    setPrefs((p) => ({ ...p, tree: n.treeId, selected: { ...p.selected, [n.treeId]: n.id } }))
  }
  const pick = (n) => {
    setDismissedTools(null)
    if (n.id !== active) {
      select(n)
      setSelection(null)
    }
  }
  useEffect(() => {
    const target = study.navigation
    if (!target) return
    study.navigation = null
    const node = study.nodes.find((item) => item.id === target.id)
    if (node) {
      select(node)
      pendingFocus.current = node.id
      requestFocus()
      setSelection(null)
    }
  }, [study.navigation])
  useEffect(() => {
    if (study.active !== active) {
      study.setActive(active)
      study.emit()
    }
  }, [active])
  const nativeSessionId = byId.get(active)?.sessionId
  useEffect(() => {
    if (nativeSessionId) study.showSession(nativeSessionId)
  }, [active, nativeSessionId, nativeRevision])
  useEffect(() => {
    study.hideReader = () => patch({ reader: false })
    return () => {
      study.hideReader = null
    }
  }, [study])
  const sizes = useRef<Sizes>({})
  const interacting = useRef(false)
  const isCardExpanded = (id: string) =>
    id in prefs.expandedCards ? !!prefs.expandedCards[id] : prefs.viewMode === 'cards'
  for (const turn of turns) {
    sizes.current[turn.id] = turn.kind !== 'codemap' && isCardExpanded(turn.id)
      ? (prefs.dimensions[turn.id] ?? DEFAULT_CARD_SIZE)
      : COMPACT_CARD_SIZE
  }
  const layoutInput = useRef({ treeId, visibleTurns, visibleIds, children })
  layoutInput.current = { treeId, visibleTurns, visibleIds, children }
  const setCardExpanded = React.useCallback((id: string, next: boolean) => {
    setPrefs((current) => {
      const was = id in current.expandedCards ? !!current.expandedCards[id] : current.viewMode === 'cards'
      if (was === next) return current
      const expandedCards = { ...current.expandedCards, [id]: next }
      const nextSize = next ? (current.dimensions[id] ?? DEFAULT_CARD_SIZE) : COMPACT_CARD_SIZE
      const prevSize = was ? (current.dimensions[id] ?? DEFAULT_CARD_SIZE) : COMPACT_CARD_SIZE
      sizes.current[id] = nextSize
      const { treeId, visibleTurns, visibleIds, children } = layoutInput.current
      const stored = current.positions[treeId]
      if (!stored || current.layoutVersions[treeId] !== MAP_LAYOUT_VERSION || !stored[id]) {
        return { ...current, expandedCards }
      }
      const base: Rects = Object.fromEntries(visibleTurns.filter(n => stored[n.id]).map(n => [n.id, {
        ...stored[n.id], ...(n.id === id ? prevSize : (sizes.current[n.id] ?? COMPACT_CARD_SIZE)),
      }]))
      if (!base[id]) return { ...current, expandedCards }
      const adapted = adaptLayout(base, id, { ...stored[id], ...nextSize })
      return {
        ...current,
        expandedCards,
        positions: { ...current.positions, [treeId]: moveBranches(children, stored, visibleIds, adapted) },
      }
    })
  }, [])
  const measure = React.useCallback((id, size) => {
    const previous = sizeOf(id, sizes.current)
    sizes.current[id] = size
    if (interacting.current || (Math.abs(size.height - previous.height) < 1 && Math.abs(size.width - previous.width) < 1)) return
    setPrefs((current) => {
      const { treeId, visibleTurns, visibleIds, children } = layoutInput.current
      const stored = current.positions[treeId]
      if (!stored || current.layoutVersions[treeId] !== MAP_LAYOUT_VERSION) return current
      const base: Rects = Object.fromEntries(visibleTurns.filter(n => stored[n.id]).map(n => [n.id, {
        ...stored[n.id], ...(n.id === id ? previous : sizeOf(n.id, sizes.current)),
      }]))
      if (!base[id]) return current
      const positions = adaptLayout(base, id, { ...stored[id], ...size })
      return Object.keys(positions).every(id => positions[id].x === stored[id].x && positions[id].y === stored[id].y)
        ? current
        : {
            ...current,
            positions: { ...current.positions, [treeId]: moveBranches(children, stored, visibleIds, positions) },
          }
    })
  }, [])
  const migrating = prefs.layoutVersions[treeId] !== MAP_LAYOUT_VERSION
  const stored = prefs.positions[treeId] || emptyPositions
  const device = useRef({ drafts: prefs.drafts, scroll: prefs.scroll, views: { ...prefs.views } })
  const lastVisible = useRef(new Set<string>())
  const positions = React.useMemo(() => {
    const placed = migrating ? arrange(visibleTurns, sizes.current)
      : extendDown(visibleTurns, stored, sizes.current, lastVisible.current)
    return placed === stored ? stored : moveBranches(children, stored, visibleIds, placed)
  }, [migrating, visibleTurns, stored, children, visibleIds])
  const initialView = migrating
    ? { x: 40 - (positions[active]?.x || 0), y: 52 - (positions[active]?.y || 0), zoom: 1 }
    : device.current.views[treeId] || { x: 40, y: 52, zoom: 1 }
  function autoArrange(scope: 'visible' | 'all') {
    const all = scope === 'all'
    const targets = all ? turns : visibleTurns
    if (!treeId || !targets.length) return
    const placed = arrange(targets, sizes.current)
    if (all) setBranchFolds(turns.map(n => [n.id, 'both'] as const), false, children)
    setPrefs((current) => ({
      ...current,
      layoutVersions: { ...current.layoutVersions, [treeId]: MAP_LAYOUT_VERSION },
      positions: {
        ...current.positions,
        [treeId]: all ? placed : moveBranches(children, current.positions[treeId] || {}, visibleIds, placed),
      },
    }))
    const canvas = flow.current
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (flow.current === canvas) canvas?.fitView({ padding: 0.15, maxZoom: 1, duration: 180 })
      }),
    )
  }
  function changeViewMode(mode: 'map' | 'cards') {
    if (prefs.viewMode === mode && !Object.keys(prefs.expandedCards).length) return
    if (!treeId) {
      patch({ viewMode: mode, expandedCards: {} })
      return
    }
    const nextSizes: Sizes = {}
    for (const turn of turns) {
      nextSizes[turn.id] = turn.kind !== 'codemap' && mode === 'cards' ? (prefs.dimensions[turn.id] ?? DEFAULT_CARD_SIZE) : COMPACT_CARD_SIZE
    }
    Object.assign(sizes.current, nextSizes)
    const placed = arrange(visibleTurns, nextSizes)
    setPrefs((current) => ({
      ...current,
      viewMode: mode,
      expandedCards: {},
      layoutVersions: { ...current.layoutVersions, [treeId]: MAP_LAYOUT_VERSION },
      positions: {
        ...current.positions,
        [treeId]: moveBranches(children, current.positions[treeId] || {}, visibleIds, placed),
      },
    }))
    const canvas = flow.current
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (flow.current === canvas) canvas?.fitView({ padding: 0.14, maxZoom: 1, duration: 220 })
      }),
    )
  }
  useEffect(() => {
    study.listeners.add(redraw)
    const refresh = () => study.refresh().catch((e) => setError(e.message))
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      study.listeners.delete(redraw)
      window.removeEventListener('focus', refresh)
    }
  }, [study])
  const latest = useRef(prefs)
  const timer = useRef(null)
  const flush = React.useCallback(() => {
    clearTimeout(timer.current)
    if (timer.current === null) return
    timer.current = null
    try {
      localStorage.setItem(key, JSON.stringify({ ...latest.current, ...device.current }))
    } catch {
      setError('阅读位置和草稿未能保存到此设备')
    }
  }, [])
  const schedule = React.useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 220)
  }, [flush])
  useLayoutEffect(() => {
    latest.current = prefs
    schedule()
  }, [prefs, schedule])
  useEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [flush])
  function saveDraft(id, value) {
    device.current.drafts[id] = value
    schedule()
  }
  useEffect(() => {
    study.observe(turns.filter(n => !n.kind), path.filter(n => !n.kind))
  }, [study, turns, path])
  useEffect(() => () => study.observe([], []), [study])
  useLayoutEffect(() => {
    lastVisible.current = visibleIds
    if (!treeId || !visibleIds.size) return
    if (migrating || positions !== stored) {
      if (migrating) device.current.views[treeId] = initialView
      setPrefs((current) => (current.positions[treeId] || emptyPositions) !== stored ? current : ({
        ...current,
        positions: { ...current.positions, [treeId]: positions },
        layoutVersions: { ...current.layoutVersions, [treeId]: MAP_LAYOUT_VERSION },
      }))
    }
  }, [treeId, visibleIds, migrating, positions, stored])
  useEffect(() => {
    const id = pendingFocus.current
    if (!id || !positions[id] || !flow.current) return
    pendingFocus.current = null
    const { x, y } = positions[id]
    const size = sizeOf(id, sizes.current)
    flow.current.setCenter(x + size.width / 2, y + size.height / 2, {
      zoom: Math.max(0.92, flow.current.getZoom()),
      duration: 160,
    })
  }, [active, positions, focusRevision])

  useEffect(() => {
    const cancel = (e) => {
      if (e.key === 'Escape') {
        setSelection(null)
        root.current?.querySelectorAll('.st-actions[open]').forEach(menu => menu.removeAttribute('open'))
      }
    }
    const dismissMenu = (event: PointerEvent) => {
      if (event.target instanceof Element) {
        const target = event.target
        root.current?.querySelectorAll('.st-actions[open]').forEach(menu => {
          if (!menu.contains(target)) menu.removeAttribute('open')
        })
      }
    }
    window.addEventListener('keydown', cancel)
    document.addEventListener('pointerdown', dismissMenu, true)
    return () => {
      window.removeEventListener('keydown', cancel)
      document.removeEventListener('pointerdown', dismissMenu, true)
    }
  }, [])
  function focus(n) {
    select(n)
    const p = positions[n.id]
    if (n.treeId !== treeId) {
      pendingFocus.current = n.id
      return
    }
    const size = sizeOf(n.id, sizes.current)
    if (p) flow.current?.setCenter(p.x + size.width / 2, p.y + size.height / 2, { zoom: 1, duration: 160 })
  }
  async function openMaterial(kind: Material['kind'], parent: CanvasNode, anchor: Anchor | null = null, language?: string) {
    if (!parent.sessionId || !nearestTurn(study.nodes, parent)?.logged) return
    setSelection(null)
    try {
      const codemapTitle = (study.titleFor(parent) || parent.question || '代码调用图').slice(0, 64)
      const saved = await study.saveMaterial({
        id: crypto.randomUUID(), sessionId: parent.sessionId, treeId: parent.treeId,
        parentId: parent.id, kind,
        question: kind === 'code' ? '代码片段' : kind === 'codemap' ? codemapTitle : markdownCardTitle(anchor?.text || ''),
        anchor,
        content: kind === 'codemap' ? serializeCodemap(emptyCodemap(codemapTitle, anchor?.text || parent.question)) : (anchor?.text ?? ''),
        language, revision: 0, created: Date.now(),
      })
      if (kind === 'codemap') {
        study.open(saved.id)
        setOpenCodemapId(saved.id)
      } else {
        setNewMaterialId(saved.id)
        setCardExpanded(saved.id, true)
        study.open(saved.id)
      }
    } catch (error) { setError(error.message) }
  }
  async function back(n: CanvasNode) {
    const parent = byId.get(n.parentId)
    if (!parent) return
    focus(parent)
    const version = n.kind ? n.anchor?.revision : n.material?.revision
    if (parent.kind && version && version !== parent.revision) {
      try {
        const material = await study.readMaterial(parent.sessionId, { id: parent.id, revision: version })
        if (study.active === parent.id)
          setMaterialHistory({ material, versionAnchor: n.anchor || undefined })
      } catch (error) { setError(error.message) }
      return
    }
    if (!n.anchor) return
    if (!parent.kind && n.anchor.noteRevision) {
      try {
        const note = await study.call('readNote', { request: { sessionId: parent.sessionId, id: parent.id, revision: n.anchor.noteRevision } })
        if (study.active === parent.id) setMaterialHistory({
          material: { ...parent, ...note, kind: 'markdown' }, versionAnchor: n.anchor, note: true,
        })
      } catch (err) { setError(err.message) }
      return
    }
    if (!parent.kind) field('noteViews', parent.id, false)
    study.turns.reveal.get(parent.id)?.()
    field('expanded', parent.id, true)
    setCardExpanded(parent.id, true)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const body = Array.from(root.current?.querySelectorAll<HTMLElement>('.st-card [data-answer="' + CSS.escape(parent.id) + '"]') || [])
        .find(element => element.getClientRects().length)
      if (body && locate(body, n.anchor)) return
      if (parent.kind === 'code') setMaterialHistory({ material: parent, versionAnchor: n.anchor })
      else if (body) setError('已返回来源节点，原句位置无法唯一确定')
    }))
  }
  async function submit(parent, raw, anchor, versionOf?: string) {
    const prompt = raw.trim() || (anchor ? '请解释「' + anchor.text + '」' : '')
    if (!prompt || lock.current || (parent && nearestTurn(study.nodes, parent)?.endSeq == null)) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await study.submit(
        parent,
        prompt,
        anchor,
        versionOf,
      )
      if (!anchor && !versionOf) saveDraft(parent?.id || 'root', '')
    } catch (e) {
      setError(e.message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  async function capture(e, context) {
    if (e.target.closest('.st-native-composer, .st-quote-popover, .st-selection-actions, .st-material-dialog, .st-material-inline')) return
    const s = window.getSelection()
    if (!s?.rangeCount || s.isCollapsed) {
      if (!e.target.closest('.st-quote-popover')) setSelection(null)
      return
    }
    const range = s.getRangeAt(0),
      body = range.startContainer.parentElement?.closest('[data-answer]')
    if (!body || !nativeFrame.contains(body)) return
    const node = byId.get(body.dataset.answer)
    if (!node || nearestTurn(study.nodes, node)?.endSeq == null) return
    const anchor = selectionAt(body, range)
    if (!anchor) return
    if (context) e.preventDefault()
    const rect = range.getBoundingClientRect(),
      bounds = nativeFrame.getBoundingClientRect()
    const code = range.startContainer.parentElement?.closest('[data-code-block-content], pre')
    const codeSelection = node.kind === 'code' || code && body.contains(code) && code.contains(range.endContainer)
    const language = node.kind === 'code' ? node.language : code?.closest('.md-code-block')
      ?.querySelector('[data-code-block-banner] [data-text-interaction-exclude]')?.textContent?.trim()
    const fromNote = !!body.closest('[data-note-source]')
    let revision = node.revision
    if (node.kind || fromNote) {
      try { revision = fromNote ? (await study.snapshotNote(node)).revision : (await study.materialDrafts.flush(node)).revision }
      catch (error) { setError(error.message); return }
      if (s.isCollapsed || !s.rangeCount || s.getRangeAt(0) !== range || !body.isConnected) return
    }
    setSelection({
      id: body.dataset.answer,
      anchor: fromNote ? { ...anchor, noteRevision: revision } : node.kind ? { ...anchor, revision } : anchor,
      materialKind: codeSelection ? 'code' : 'markdown',
      language: language && /^[\w+#.\-]{1,32}$/.test(language) ? language : undefined,
      range: range.cloneRange(),
      mode: 'actions',
      focus: context,
      x: Math.max(8, Math.min(rect.left - bounds.left, bounds.width - 420)),
      y: Math.max(8, Math.min(rect.top - bounds.top - 44, bounds.height - 44)),
      branchY: Math.max(8, Math.min(rect.bottom - bounds.top + 8, bounds.height - 220)),
    })
  }
  useLayoutEffect(() => {
    // Native selection disappears when an input gains focus. A separate browser
    // highlight keeps the exact source range visible without taking focus back.
    const registry = CSS.highlights
    if (!registry || !window.Highlight) return
    registry.delete('study-tree-quote')
    if (selection?.range) registry.set('study-tree-quote', new Highlight(selection.range))
    return () => registry.delete('study-tree-quote')
  }, [selection])
  useEffect(() => {
    if (selection?.mode !== 'added') return
    const focus = () => {
      const input = nativeFrame.querySelector(`.react-flow__node[data-id="${CSS.escape(selection.id)}"] [data-study-composer="card"] [data-composer-input]`)
      if (!input) return false
      input.focus({ preventScroll: true })
      return true
    }
    if (focus()) return
    const observer = new MutationObserver(() => { if (focus()) observer.disconnect() })
    observer.observe(nativeFrame, { childList: true, subtree: true })
    const timer = setTimeout(() => observer.disconnect(), 5000)
    return () => { clearTimeout(timer); observer.disconnect() }
  }, [selection?.mode, selection?.id, nativeFrame])
  async function addSelection() {
    const current = selection, node = byId.get(current.id)
    if (!node) return
    setSelection({ ...current, mode: 'adding' })
    setCardExpanded(node.id, true)
    select(node)
    try {
      await study.composers.addToCard(node, current.anchor)
      setSelection(value => value?.range === current.range ? { ...value, mode: 'added' } : value)
    } catch (error) {
      setError(error.message)
      setSelection(value => value?.range === current.range ? { ...value, mode: 'actions' } : value)
    }
  }
  const nodes = React.useMemo(
    () =>
      visibleTurns.map((n) => {
        const expanded = n.kind === 'codemap' ? false : (n.id in prefs.expandedCards ? !!prefs.expandedCards[n.id] : prefs.viewMode === 'cards')
        return {
          id: n.id,
          type: 'turn',
          data: {
            turn: n,
            expanded,
            largeTree: visibleTurns.length >= 24,
            children: children.get(n.id),
          },
          dragHandle: '.st-grip',
          position: positions[n.id],
          selected: n.id === active,
          style: expanded ? (prefs.dimensions[n.id] ?? DEFAULT_CARD_SIZE) : COMPACT_CARD_SIZE,
        }
      }),
    [visibleTurns, children, positions, active, prefs.dimensions, prefs.viewMode, prefs.expandedCards],
  )
  const edges = React.useMemo(
    () =>
      visibleTurns
        .filter((n) => n.parentId)
        .map((n) => {
          const onPath = pathIds.has(n.id)
          return {
            id: n.id,
            source: n.parentId,
            sourceHandle: isQuoteBranch(n) ? 'quote' : 'card',
            target: n.id,
            targetHandle: 'incoming',
            type: prefs.edgeStyle === 'rounded-step' ? 'smoothstep' : 'default',
            className: onPath ? 'st-edge-onpath' : 'st-edge-idle',
            zIndex: onPath ? 1 : 0,
            pathOptions: { borderRadius: 16, offset: 22 },
            style: {
              stroke: onPath ? 'var(--st-edge-active)' : 'var(--st-edge)',
              strokeWidth: onPath ? 1.75 : 1.25,
              vectorEffect: 'non-scaling-stroke',
              strokeLinecap: 'round',
            },
          }
        }),
    [visibleTurns, pathIds, prefs.edgeStyle],
  )
  const activeCodemap = openCodemapId ? byId.get(openCodemapId) : null
  const showingCodemap = activeCodemap?.kind === 'codemap' ? activeCodemap : null
  return (
    <UI.Provider
      value={{
        study,
        prefs,
        byId,
        active,
        pathIds,
        visibleIds,
        counts,
        busy,
        measure,
        setCardExpanded,
        openCodemap: (id: string) => setOpenCodemapId(id),
        createCodemap: (parent: CanvasNode) => void openMaterial('codemap', parent),
        submit,
        pick,
        focus,
        back,
        newMaterialId,
        showCardTools: dismissedTools !== active,
        noteView: (id, show) => field('noteViews', id, show),
        requestDelete: action => {
          if (action.count > 1 || !action.node.parentId) setDeleting(action)
          else void changeBranch(action, true)
        },
        clearMaterialFocus: (id: string) => setNewMaterialId(current => current === id ? null : current),
        clearSelection: () => setSelection(null),
        setMark: (node, mark) => {
          if (node.kind) {
            study.materialDrafts.edit(node, { mark })
            study.materialDrafts.commit(node)
            return
          }
          void study.save({ ...node, mark }).catch(err => setError(err.message))
        },
        toggleFold: (node, direction, collapse) => {
          if (collapse && children.get(node.id)?.some(child => directionOf(child) === direction && pathIds.has(child.id))) select(node)
          setSelection(null)
          setBranchFolds([[node.id, direction]], collapse, children)
        },
        toggleBranch: (parent, child, collapse) => {
          if (collapse && pathIds.has(child.id)) select(parent)
          setSelection(null)
          setIndividualFolds([child], collapse)
        },
        expand: (id, v) => field('expanded', id, v),
        draft: (id) => device.current.drafts[id] || '',
        saveDraft,
      }}
    >
      <section
        className="st"
        ref={root}
        onMouseUp={(e) => {
          if (e.button === 0 && !e.target.closest('.st-quote-popover, .st-native-composer, .st-selection-actions')) capture(e, false)
        }}
        onContextMenuCapture={(e) => {
          if (e.target.closest('[data-answer]')) {
            capture(e, true)
            if (window.getSelection()?.toString()) e.stopPropagation()
          }
        }}
      >
        <main>
          {showingCodemap ? (
            <CodemapView
              key={showingCodemap.id}
              study={study}
              material={showingCodemap}
              treeTitle={study.titleFor(treeRoot) || '学习树'}
              onBack={() => setOpenCodemapId(null)}
            />
          ) : <>
          <header className="st-bar">
            <button title="新建学习主题" aria-label="新建学习主题" onClick={() => study.open(null)}>
              <Plus size={17} />
            </button>
            <span className="st-title-icon">
              <GitBranch size={17} />
            </span>
            <strong title={treeRoot?.question}>{study.titleFor(treeRoot) || '新学习树'}</strong>
            {treeId && (
              <details className="st-actions">
                <summary title="学习树操作" aria-label="学习树操作">
                  <Ellipsis size={18} />
                </summary>
                <section onClick={(e) => e.currentTarget.parentElement.removeAttribute('open')}>
                  <button onClick={() => setExportTarget({ id: active || treeId, scope: 'path' })}>
                    导出当前路径
                  </button>
                  <button onClick={() => setExportTarget({ id: treeId, scope: 'tree' })}>
                    导出整棵树
                  </button>
                  <button
                    onClick={() => {
                      study.enabled = false
                      study.emit()
                    }}
                  >
                    打开完整对话
                  </button>
                  <button
                    onClick={() =>
                      setEditing({
                        kind: 'name',
                        id: treeId,
                        text: study.titleFor(treeRoot),
                      })
                    }
                  >
                    重命名学习树
                  </button>
                  {activeNode && !activeNode.kind && <><button
                    onClick={() =>
                      setEditing({ kind: 'question', id: active, text: byId.get(active)?.question })
                    }
                  >
                    {byId.get(active)?.parentId ? '改写问题' : '在新主题中改写根问题'}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      const n = byId.get(active)
                      void submit(byId.get(n.parentId), n.question, n.anchor, n.id)
                    }}
                  >
                    {byId.get(active)?.parentId ? '重新回答' : '在新主题中重新回答'}
                  </button></>}
                </section>
              </details>
            )}
            <button
              className="st-reader-switch"
              aria-label={prefs.reader ? '收起对话' : '显示对话'}
              title={prefs.reader ? '收起对话' : '显示对话'}
              onClick={() => patch({ reader: !prefs.reader })}
            >
              {prefs.reader ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
            </button>
          </header>
          {exportTarget && <ExportDialog scope={exportTarget.scope}
            generate={mode => exportMarkdown(study, exportTarget.id, exportTarget.scope, mode)}
            onClose={() => setExportTarget(null)} />}
          {deleting && <DeleteConfirmation action={deleting} onCancel={() => setDeleting(null)}
            onConfirm={() => void changeBranch(deleting, true)} />}
          {undo && <div className="st-delete-notice" role="status">
            已删除 {undo.count} 张卡片<button onClick={() => void changeBranch(undo, false)}>撤销</button>
            <button aria-label="关闭提示" onClick={() => setUndo(null)}><X size={14} /></button>
          </div>}
          {editing && (
            <form
              className="st-edit"
              onSubmit={async (e) => {
                e.preventDefault()
                const text = editing.text.trim(),
                  n = byId.get(editing.id)
                if (!text || !n) return
                if (editing.kind === 'name') {
                  try {
                    await study.save({ ...n, title: text })
                  } catch (err) {
                    setError(err.message)
                    return
                  }
                } else await submit(byId.get(n.parentId), text, n.anchor, n.id)
                setEditing(null)
              }}
            >
              <input
                autoFocus
                value={editing.text}
                aria-label={editing.kind === 'name' ? '学习树名称' : '改写的问题'}
                onChange={(e) => setEditing({ ...editing, text: e.target.value })}
              />
              <button disabled={busy}>确定</button>
              <button type="button" onClick={() => setEditing(null)}>
                取消
              </button>
            </form>
          )}
          {error || study.error ? (
            <div role="alert" className="st-error">
              {error || study.error}{' '}
              <button
                onClick={() => {
                  setError('')
                  void study.refresh().then(() => retryNative()).catch((e) => setError(e.message))
                }}
              >
                刷新
              </button>
            </div>
          ) : null}
          {treeId && (
            <Canvas
              key={treeId}
              nodes={nodes}
              edges={edges}
              onInit={(i) => {
                flow.current = i
                requestFocus()
              }}
              view={initialView}
              onView={v => { device.current.views[treeId] = v; schedule() }}
              edgeStyle={prefs.edgeStyle}
              onEdgeStyle={(edgeStyle) => patch({ edgeStyle })}
              viewMode={prefs.viewMode}
              onViewMode={changeViewMode}
              onArrange={() => autoArrange('visible')}
              onExpandAll={() => autoArrange('all')}
              hiddenCount={turns.length - visibleTurns.length}
              onAddCard={canAddMaterial ? kind => void openMaterial(kind, activeNode) : undefined}
              focusCurrent={() => {
                const n = byId.get(active)
                if (n) focus(n)
              }}
              interacting={interacting}
              onCommit={(positions, resized) => setPrefs(current => ({
                ...current,
                positions: { ...current.positions, [treeId]: moveBranches(children, current.positions[treeId] || {}, visibleIds, positions) },
                dimensions: resized ? { ...current.dimensions, [resized.id]: { width: resized.width, height: resized.height } } : current.dimensions,
              }))}
              onBlank={() => {
                setDismissedTools(active)
                setSelection(null)
                root.current?.querySelector('.st-actions[open]')?.removeAttribute('open')
              }}
            />
          )}
          </>}
        </main>
        {prefs.reader && treeId && (
          <>
            <div
              className="st-split"
              role="separator"
              aria-label="调整对话区宽度"
              aria-orientation="vertical"
              tabIndex={0}
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                const r = nativeFrame.getBoundingClientRect()
                nativeFrame.style.setProperty(
                  '--st-reader-width',
                  Math.max(248, Math.min(r.width * 0.58, r.right - e.clientX)) + 'px',
                )
              }}
              onLostPointerCapture={() => {
                const width = parseFloat(nativeFrame.style.getPropertyValue('--st-reader-width'))
                if (Number.isFinite(width)) patch({ width })
              }}
              onKeyDown={(e) => {
                if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                  e.preventDefault()
                  patch({
                    width: Math.max(
                      248,
                      Math.min(
                        nativeFrame.clientWidth * 0.58,
                        prefs.width + (e.key === 'ArrowLeft' ? 20 : -20),
                      ),
                    ),
                  })
                }
              }}
            />
          </>
        )}
        <NativeBoundary
          study={study}
          path={path}
          frame={nativeFrame}
          sessionKey={nativeSessionKey}
          visible={prefs.reader && !!treeId}
          width={prefs.width}
          readingState={{
            position: device.current.scroll[active],
            onScroll: (position) => {
              device.current.scroll[active] = position
              schedule()
            },
          }}
          onQuote={(event) => capture(event, true)}
        />
        {materialHistory && <MaterialHistory {...materialHistory} onClose={() => setMaterialHistory(null)} />}
        {selection && selection.mode !== 'added' &&
          createPortal(
            selection.mode !== 'branch' ? <div
              className="st-selection-actions nodrag nopan nowheel"
              role="toolbar"
              aria-label="选中文字操作"
              style={{ left: selection.x, top: selection.y }}
              onMouseDown={event => event.preventDefault()}
              onClick={event => event.stopPropagation()}
            >
              <button type="button" disabled={selection.mode === 'adding'} onClick={addSelection}>添加到对话</button>
              <button type="button" disabled={selection.mode === 'adding'} onClick={() => setSelection(value => ({ ...value, mode: 'branch', y: value.branchY, focus: true }))}>在分支中提问</button>
              <button type="button" disabled={selection.mode === 'adding' || !nearestTurn(study.nodes, byId.get(selection.id))?.logged} onClick={() => {
                const source = byId.get(selection.id)
                if (source) openMaterial(selection.materialKind, source, selection.anchor, selection.language)
              }}>存为{materialLabel(selection.materialKind)}卡片</button>
            </div> : <div
              className="st-quote-popover"
              role="dialog"
              aria-label="引用追问"
              style={{ left: selection.x, top: selection.y }}
            >
              <div className="st-quote-caption"><span>引用追问</span><button type="button" aria-label="取消引用追问" onClick={() => setSelection(null)}><X size={14} /></button></div>
              <NativeComposerSeat study={study} parent={byId.get(selection.id)} kind="quote" anchor={selection.anchor} focus={selection.focus} />
            </div>,
            nativeFrame,
          )}
      </section>
    </UI.Provider>
  )
}

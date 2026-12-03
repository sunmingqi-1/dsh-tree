import React from 'react'
import { GitBranch } from 'lucide-react'
import { Study } from './study'
import { WorkspaceTree, NewStudyButton, useStudy } from './WorkspaceTree'
import { NativeFrame, installPathReader } from './NativeFrame'
import { NativeComposerBridge, installSharedComposer, installBranchComposer } from './NativeComposer'
import { controlSeat } from './nativeControls'
import { NativeTurnBridge, installNativeTurns, nativeTurnSpec, turnSeat } from './NativeTurn'
import { installNativeInteractions } from './NativeInteraction'
import { installNativeWorkspace } from './NativeWorkspace'
import '@xyflow/react/dist/style.css'
import './study.css'

declare const STUDY_CSS: string
export const inject = [
  'slots',
  'sessions',
  'connection',
  'layout',
  'contextMenus',
  'workspaces',
  'uiWorkspace',
  'uiSession',
  'conversation',
  'uiConversation',
]
function StudyBrandMark({ size = 24 }: { size?: number }) {
  const uid = React.useId()
  const bgId = `${uid}-bg`
  const rimId = `${uid}-rim`
  const stemId = `${uid}-stem`
  return (
    <svg
      className="st-brand-mark"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1d2230" />
          <stop offset="100%" stopColor="#0f1219" />
        </linearGradient>
        <linearGradient id={rimId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.05" />
        </linearGradient>
        <linearGradient id={stemId} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#6e96ff" />
          <stop offset="100%" stopColor="#e8efff" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${bgId})`} />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="15.25" fill="none" stroke={`url(#${rimId})`} strokeWidth="1.5" />
      <path d="M21 44 V22" fill="none" stroke={`url(#${stemId})`} strokeWidth="3.6" strokeLinecap="round" />
      <path d="M21 36 C21 29, 27 29, 34 29 H41" fill="none" stroke="#85a8ff" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M21 44 C21 44, 30 44, 34 44 H41" fill="none" stroke="#6e96ff" strokeOpacity="0.55" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="21" cy="44" r="5" fill="#6e96ff" />
      <circle cx="21" cy="20" r="5.5" fill="#f3f6ff" />
      <rect x="38" y="23.5" width="11" height="11" rx="3.5" fill="#5eead4" />
      <circle cx="43.5" cy="44" r="3.6" fill="#9fb9ff" fillOpacity="0.85" />
    </svg>
  )
}

function StudyBrandName() {
  return (
    <span className="st-brand-name">
      <span className="st-brand-title">Study Tree</span>
      <span className="st-brand-badge">CODEMAP</span>
    </span>
  )
}

export function apply(ctx) {
  const study = new Study(ctx)
  ctx.effect(() => () => study.dispose())
  const refresh = () =>
    void study.refresh().catch((error) => {
      study.error = error.message
      study.emit()
    })
  refresh()
  ctx.on('connection/reset', () => { study.turns.reconnect++; study.turns.emit(); refresh() })
  ctx.effect(() => ctx.workspaces.list.subscribe(() => study.emit()))
  ctx.effect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  })
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register(
      { name: 'sidebar.brand.mark', id: 'dsh-study-tree.brand-mark', priority: -100 },
      StudyBrandMark,
    ),
  )
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register(
      { name: 'sidebar.brand.name', id: 'dsh-study-tree.brand-name', priority: -100 },
      StudyBrandName,
    ),
  )
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register({ name: 'shell.overlay', id: 'dsh-study-tree.styles' }, (props) => (
      <>
        <style>{STUDY_CSS}</style>
        <NativeFrame {...props} study={study} />
      </>
    )),
  )
  ctx.slots.inject('sidebar.session.row.trailing', () =>
    ctx.slots.register(
      { name: 'sidebar.session.row.trailing', id: 'dsh-study-tree.directory' },
      (props) => <WorkspaceTree study={study} {...props} />,
    ),
  )
  ctx.effect(() =>
    ctx.contextMenus.register({
      id: 'dsh-study-tree.workspace',
      target: 'workspace',
      order: 250,
      resolve: ({ workspaceId }) => [
        {
          id: 'new-study',
          label: '新建学习主题',
          run: () => {
            study.workspaceId = workspaceId
            study.open(null)
          },
        },
      ],
    }),
  )
  ctx.effect(() =>
    ctx.contextMenus.register({
      id: 'dsh-study-tree.session',
      target: 'session',
      order: 250,
      resolve: ({ sessionId, studyNodeId }) => {
        const node = study.nodes.find((item) => item.sessionId === sessionId && (!studyNodeId || item.id === studyNodeId))
        return [
          {
            id: 'open-study',
            label: node ? '打开学习画布' : '新建学习主题',
            run: () => {
              if (!node)
                study.workspaceId = ctx.workspaces.list
                  .getSnapshot()
                  .items.find((workspace) => workspace.sessionIds.includes(sessionId))?.workspaceId
              study.open(node?.id || null)
            },
          },
        ]
      },
    }),
  )
  ctx.slots.inject('conversation.session.header.actions', () =>
    ctx.slots.register(
      { name: 'conversation.session.header.actions', id: 'dsh-study-tree.new', children: {
        [controlSeat('conversation.composer.bar')]: { kind: 'single', scope: 'session' },
        [turnSeat]: nativeTurnSpec(ctx),
      } },
      (props) => <><NewStudyButton study={study} sessionId={props.sessionId} /><NativeComposerBridge study={study} {...props} /><NativeTurnBridge study={study} {...props} /></>,
    ),
  )
  ctx.effect(() => {
    const stops = [installPathReader(ctx, study), installSharedComposer(ctx, study), installBranchComposer(ctx), installNativeTurns(ctx), installNativeInteractions(ctx, study), installNativeWorkspace(ctx, study)]
    return () => stops.forEach(stop => stop())
  })
  ctx.slots.inject('conversation.hero.options', () =>
    ctx.slots.register(
      { name: 'conversation.hero.options', id: 'dsh-study-tree.new' },
      ({ sessionId }) => {
        useStudy(study)
        return (
          <button
            className="st-native-start"
            type="button"
            aria-label="以学习画布开始"
            aria-pressed={study.creating}
            title={study.creating ? '取消学习画布' : '以学习画布开始'}
            onClick={() => {
              if (study.creating) study.cancelRoot()
              else if (sessionId) study.armRoot(sessionId)
              else study.startNew()
            }}
          >
            <GitBranch size={16} aria-hidden="true" />
            <span>学习画布</span>
          </button>
        )
      },
    ),
  )
}

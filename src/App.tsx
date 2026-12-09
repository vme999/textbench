import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DiffOnMount, OnMount } from '@monaco-editor/react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlignLeft,
  ArrowLeftRight,
  ArrowRight,
  Binary,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  Clipboard,
  Clock3,
  Code2,
  Copy,
  Eraser,
  FileText,
  Fingerprint,
  Hash,
  LockKeyhole,
  Minimize2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Regex,
  RotateCcw,
  Search,
  Sun,
  Terminal,
} from 'lucide-react'

const Editor = lazy(() => import('./monaco').then((module) => ({ default: module.Editor })))
const DiffEditor = lazy(() => import('./monaco').then((module) => ({ default: module.DiffEditor })))

type Notify = (message: string) => void

type ToolId = 'json-format' | 'text-diff' | 'markdown-editor' | 'curl-formatter' | 'url-codec' | 'base64-codec' | 'hash-generator' | 'timestamp' | 'word-count' | 'regex-tester'
type TimestampUnit = 'ms' | 's'
type Theme = 'dark' | 'light'
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type JsonViewMode = 'tree' | 'text'
type JsonTransform = 'format' | 'minify' | 'escape' | 'unescape'
const jsonTransformTitles: Record<JsonTransform, string> = {
  format: 'Formatted result',
  minify: 'Minified result',
  escape: 'Escaped result',
  unescape: 'Unescaped result',
}
type MonacoEditor = Parameters<OnMount>[0]
type HashAlgorithm = 'SHA-256' | 'SHA-384' | 'SHA-512'
type HashEncoding = 'hex' | 'base64'

const tools: Array<{
  id: ToolId
  label: string
  shortLabel: string
  title?: string
  description: string
  icon: typeof Braces
}> = [
  { id: 'json-format', label: 'JSON Formatter', shortLabel: 'JSON', description: 'Format, minify, and validate JSON', icon: Braces },
  { id: 'text-diff', label: 'Monaco Diff Editor', shortLabel: 'Diff', description: 'Compare text or code side by side', icon: Code2 },
  { id: 'markdown-editor', label: 'Markdown Editor', shortLabel: 'MD', description: 'Write Markdown with a live preview', icon: FileText },
  { id: 'timestamp', label: 'Timestamp Converter', shortLabel: 'Time', description: 'Convert between dates and timestamps', icon: Clock3 },
  { id: 'word-count', label: 'Text Counter', shortLabel: 'Count', description: 'Count characters and words in real time', icon: AlignLeft },
  { id: 'regex-tester', label: 'Regex Tester', shortLabel: 'Regex', description: 'Test regular expressions with live match details', icon: Regex },
  { id: 'curl-formatter', label: 'cURL Formatter', shortLabel: 'cURL', description: 'Extract request details and remove headers and cookies', icon: Terminal },
  { id: 'url-codec', label: 'URL Converter', shortLabel: 'URL', title: 'URL Encoder / Decoder', description: 'Encode or decode URLs and URL components', icon: Hash },
  { id: 'base64-codec', label: 'Base64 Converter', shortLabel: 'Base64', title: 'Base64 Encoder / Decoder', description: 'Encode or decode UTF-8 text with Base64', icon: Binary },
  { id: 'hash-generator', label: 'Hash Generator', shortLabel: 'Hash', description: 'Generate SHA hashes from UTF-8 text', icon: Fingerprint },
]

const toolIds = new Set<ToolId>(tools.map((tool) => tool.id))

const jsonStarterValue: JsonValue = {
  project: 'TextBench',
  tools: ['Markdown Editor', 'Regex Tester'],
  localOnly: true,
}
const jsonStarter = JSON.stringify(jsonStarterValue, null, 2)
const diffOriginalStarter = `const greeting = 'Hello, TextBench!'
console.log(greeting)`
const diffModifiedStarter = `const greeting = 'Hello, developer!'
console.log(greeting.toUpperCase())`
const urlStarter = 'https://textbench.dev/search?q=markdown editor&sort=latest'
const base64Starter = 'Hello, TextBench!'
const hashStarter = 'TextBench'
const hashStarterValue = {
  hex: '22d4f49be4516c834f28a8a3dbf47891999ec9d2d017a896ec5dcc319a80235a',
  base64: 'ItT0m+RRbINPKKij2/R4kZmeydLQF6iW7F3MMZqAI1o=',
}
const wordCounterStarter = 'TextBench helps developers format, convert, compare, and inspect text locally.'
const curlStarter = `curl --url 'https://api.example.com/v1/tasks?status=running&limit=20' \\
  -H 'accept: application/json' \\
  -H 'authorization: Bearer [REDACTED]'`

type ParsedCurl = {
  url: string
  method: string
  payload: string
}

function tokenizeCurl(command: string): string[] {
  const tokens: string[] = []
  let token = ''
  let quote: "'" | '"' | null = null
  const input = command.replace(/\r\n/gu, '\n')

  const pushToken = () => {
    if (!token) return
    tokens.push(token)
    token = ''
  }

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]

    if (quote) {
      if (character === quote) {
        quote = null
      } else if (quote === '"' && character === '\\' && index + 1 < input.length) {
        const next = input[index + 1]
        if (next !== '\n') token += next
        index += 1
      } else {
        token += character
      }
      continue
    }

    if (character === "'" || character === '"') {
      quote = character
    } else if (character === '\\' && index + 1 < input.length) {
      const next = input[index + 1]
      if (next !== '\n') token += next
      index += 1
    } else if (/\s/u.test(character)) {
      pushToken()
    } else {
      token += character
    }
  }

  if (quote) throw new Error('The cURL command contains an unclosed quote')
  pushToken()
  return tokens
}

function parseCurl(command: string): ParsedCurl {
  const tokens = tokenizeCurl(command.trim())
  if (!tokens.some((token) => token === 'curl' || token.endsWith('/curl'))) {
    throw new Error('Paste a cURL command to format')
  }

  let url = ''
  let explicitMethod = ''
  let inferredMethod = 'GET'
  const payloads: string[] = []
  const takeValue = (index: number, option: string) => {
    const value = tokens[index + 1]
    if (value === undefined) throw new Error(`${option} is missing a value`)
    return value
  }

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]

    if (token === '--url') {
      url = takeValue(index, token)
      index += 1
    } else if (token.startsWith('--url=')) {
      url = token.slice('--url='.length)
    } else if (token === '-X' || token === '--request') {
      explicitMethod = takeValue(index, token).toUpperCase()
      index += 1
    } else if (token.startsWith('--request=')) {
      explicitMethod = token.slice('--request='.length).toUpperCase()
    } else if (token.startsWith('-X') && token.length > 2) {
      explicitMethod = token.slice(2).toUpperCase()
    } else if (token === '-I' || token === '--head') {
      explicitMethod = 'HEAD'
    } else if (token === '-G' || token === '--get') {
      explicitMethod = 'GET'
    } else if (['-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--json', '-F', '--form', '--form-string'].includes(token)) {
      payloads.push(takeValue(index, token))
      inferredMethod = 'POST'
      index += 1
    } else {
      const dataOption = ['--data=', '--data-raw=', '--data-binary=', '--data-urlencode=', '--json=', '--form=', '--form-string=']
        .find((option) => token.startsWith(option))
      if (dataOption) {
        payloads.push(token.slice(dataOption.length))
        inferredMethod = 'POST'
      } else if (token.startsWith('-d') && token.length > 2) {
        payloads.push(token.slice(2))
        inferredMethod = 'POST'
      } else if (!url && /^https?:\/\//iu.test(token)) {
        url = token
      }
    }
  }

  if (!url) throw new Error('No HTTP or HTTPS request URL was found')

  const rawPayload = payloads.join('&')
  let payload = rawPayload
  if (rawPayload) {
    try {
      payload = JSON.stringify(JSON.parse(rawPayload), null, 2)
    } catch {
      // Keep non-JSON request bodies unchanged.
    }
  }

  return { url, method: explicitMethod || inferredMethod, payload }
}

function formatCurlRequest(command: string): string {
  const { url, method, payload } = parseCurl(command)
  const summary = `Request URL: ${url}\nRequest Method: ${method}`
  return payload ? `${summary}\nPayload:\n${payload}` : summary
}

function currentToolFromHash(): ToolId {
  const hash = window.location.hash.slice(1) as ToolId
  return toolIds.has(hash) ? hash : 'json-format'
}

function localDateTimeValue(date: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function formatLocalDate(date: Date): string {
  if (Number.isNaN(date.getTime())) return 'Invalid date'
  return localDateTimeValue(date)
}

function parseLocalDateTime(value: string): Date | null {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/)
  if (!match) return null
  const [, year, month, day, hours, minutes, seconds] = match.map(Number)
  const date = new Date(year, month - 1, day, hours, minutes, seconds)
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
    || date.getHours() !== hours
    || date.getMinutes() !== minutes
    || date.getSeconds() !== seconds
  ) return null
  return date
}

function jsonErrorDetail(raw: string, error: unknown): string {
  const message = error instanceof Error ? error.message : 'Invalid JSON'
  const position = message.match(/position\s+(\d+)/i)?.[1]
  if (!position) return message
  const offset = Number(position)
  const before = raw.slice(0, offset)
  const line = before.split('\n').length
  const column = offset - before.lastIndexOf('\n')
  return `${message} (line ${line}, column ${column})`
}

function openEditorSearch(editor: MonacoEditor | null) {
  if (!editor) return
  editor.focus()
  void editor.getAction('actions.find')?.run()
}

function CopyButton({ value, children, ariaLabel, compact = false }: { value: string; children: ReactNode; ariaLabel?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const copyTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => {
    if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
  }, [])

  useEffect(() => {
    setCopied(false)
    setCopyError(false)
  }, [value])

  const copy = async () => {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setCopyError(false)
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
      setCopyError(true)
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopyError(false), 1600)
    }
  }

  const statusLabel = copyError ? 'Copy failed' : copied ? 'Copied' : undefined

  return (
    <button
      className={`ghost-button copy-button${copied ? ' is-copied' : ''}${copyError ? ' is-error' : ''}`}
      onClick={copy}
      disabled={!value}
      aria-label={statusLabel ?? ariaLabel}
      title={statusLabel ?? ariaLabel ?? 'Copy to clipboard'}
    >
      {copyError ? (
        compact ? <span className="copy-error-mark" aria-hidden="true">!</span> : <><span aria-hidden="true">!</span>Copy failed</>
      ) : copied ? (
        compact ? <Check size={15} /> : <><Check size={15} />Copied</>
      ) : children}
    </button>
  )
}

function InlineMessage({ kind = 'error', children }: { kind?: 'error' | 'info'; children: ReactNode }) {
  return (
    <p className={`inline-message ${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      <span aria-hidden="true">{kind === 'error' ? '!' : 'i'}</span>
      {children}
    </p>
  )
}

function EditorFallback() {
  return <div className="editor-loading">Loading editor…</div>
}

function App() {
  const [activeTool, setActiveTool] = useState<ToolId>(currentToolFromHash)
  const [theme, setTheme] = useState<Theme>(() => {
    const current = document.documentElement.dataset.theme
    if (current === 'dark' || current === 'light') return current
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })
  const [actionFeedback, setActionFeedback] = useState(false)
  const [sidebarExpanded, setSidebarExpanded] = useState(true)
  const [scrolled, setScrolled] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteQuery, setPaletteQuery] = useState('')
  const feedbackTimer = useRef<number | undefined>(undefined)
  const workspaceRef = useRef<HTMLElement | null>(null)
  const paletteInputRef = useRef<HTMLInputElement | null>(null)
  const activeMeta = tools.find((tool) => tool.id === activeTool)!

  useEffect(() => {
    const onHashChange = () => setActiveTool(currentToolFromHash())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b0d12' : '#eef0f4')
    try {
      window.localStorage.setItem('textbench-theme', theme)
    } catch {
      // Theme persistence is optional; private browsing can reject storage access.
    }
  }, [theme])

  useEffect(() => {
    document.title = `${activeMeta.title ?? activeMeta.label} · TextBench`
  }, [activeMeta])

  useEffect(() => () => {
    if (feedbackTimer.current !== undefined) window.clearTimeout(feedbackTimer.current)
  }, [])

  useEffect(() => {
    const node = workspaceRef.current
    if (!node) return
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        setScrolled(node.scrollTop > 8)
      })
    }
    node.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      node.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])

  useEffect(() => {
    const node = workspaceRef.current
    if (!node) return
    node.scrollTop = 0
    setScrolled(false)
  }, [activeTool])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(true)
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        const page = document.querySelector('.tool-page:not([hidden])')
        const activeAction = page?.querySelector<HTMLButtonElement>('.transform-button.is-active')
        const primary = page?.querySelector<HTMLButtonElement>('.primary-button')
        const fallback = page?.querySelector<HTMLButtonElement>('[data-default-action="true"]')
        const target = activeAction ?? primary ?? fallback
        if (target) {
          event.preventDefault()
          target.click()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!paletteOpen) return
    setPaletteQuery('')
    const frame = window.requestAnimationFrame(() => paletteInputRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [paletteOpen])

  const switchTool = (tool: ToolId) => {
    window.location.hash = tool
    setActiveTool(tool)
    setPaletteOpen(false)
  }

  const notify: Notify = () => {
    setActionFeedback(false)
    window.requestAnimationFrame(() => setActionFeedback(true))
    if (feedbackTimer.current !== undefined) window.clearTimeout(feedbackTimer.current)
    feedbackTimer.current = window.setTimeout(() => setActionFeedback(false), 650)
  }

  const paletteResults = tools.filter((tool) => {
    const query = paletteQuery.trim().toLowerCase()
    if (!query) return true
    return `${tool.label} ${tool.title ?? ''} ${tool.shortLabel} ${tool.description}`.toLowerCase().includes(query)
  })

  return (
    <>
      <div className={`app-shell ${sidebarExpanded ? 'sidebar-expanded' : 'sidebar-collapsed'}`}>
        <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><ChevronRight size={21} strokeWidth={2.8} /></div>
          <div>
            <div className="brand-name">TextBench</div>
            <div className="brand-tagline">Developer text utilities</div>
          </div>
        </div>

        <nav className="tool-nav" aria-label="Tool navigation">
          <div className="nav-label">Tools</div>
          {tools.map((tool) => {
            const Icon = tool.icon
            return (
              <button
                className={`nav-item ${activeTool === tool.id ? 'active' : ''}`}
                key={tool.id}
                onClick={() => switchTool(tool.id)}
                title={tool.label}
                aria-current={activeTool === tool.id ? 'page' : undefined}
              >
                <Icon size={18} />
                <span className="nav-label-full">{tool.label}</span>
                <span className="nav-label-short">{tool.shortLabel}</span>
              </button>
            )
          })}
        </nav>

        <button
          className="sidebar-toggle"
          type="button"
          onClick={() => setSidebarExpanded((expanded) => !expanded)}
          aria-label={sidebarExpanded ? 'Show icons only' : 'Show full menu'}
          aria-expanded={sidebarExpanded}
          title={sidebarExpanded ? 'Show icons only' : 'Show full menu'}
        >
          {sidebarExpanded ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
        </button>
      </aside>

      <main className="main-area">
        <header className={`topbar${scrolled ? ' is-scrolled' : ''}`}>
          <div>
            <h1>{activeMeta.title ?? activeMeta.label}</h1>
            <p>{activeMeta.description}</p>
          </div>
          <div className="topbar-actions">
            <button
              className="icon-button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Search tools"
              title="Search tools (⌘K)"
            >
              <Search size={18} />
            </button>
            <button
              className="icon-button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
          </div>
        </header>

        <section ref={workspaceRef} className={`workspace${actionFeedback ? ' action-feedback' : ''}`}>
          <div className="tool-page" hidden={activeTool !== 'json-format'}><JsonFormatter theme={theme} notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'text-diff'}><TextDiff theme={theme} notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'markdown-editor'}><MarkdownEditor theme={theme} notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'url-codec'}><UrlCodec notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'timestamp'}><TimestampConverter notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'word-count'}><WordCounter notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'regex-tester'}><RegexTester notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'curl-formatter'}><CurlFormatter notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'base64-codec'}><Base64Codec notify={notify} /></div>
          <div className="tool-page" hidden={activeTool !== 'hash-generator'}><HashGenerator notify={notify} /></div>
        </section>
      </main>

      </div>
      {paletteOpen && (
        <div className="palette-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) setPaletteOpen(false) }}>
          <div className="command-palette" role="dialog" aria-modal="true" aria-label="Search tools">
            <div className="palette-search">
              <Search size={16} />
              <input
                ref={paletteInputRef}
                value={paletteQuery}
                onChange={(event) => setPaletteQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setPaletteOpen(false)
                  if (event.key === 'Enter' && paletteResults[0]) {
                    event.preventDefault()
                    switchTool(paletteResults[0].id)
                  }
                }}
                placeholder="Search tools…"
                aria-label="Search tools"
              />
              <kbd>⌘K</kbd>
            </div>
            <div className="palette-list">
              {paletteResults.map((tool) => {
                const Icon = tool.icon
                return (
                  <button key={tool.id} type="button" className={activeTool === tool.id ? 'is-active' : ''} onClick={() => switchTool(tool.id)}>
                    <span className="palette-icon"><Icon size={17} /></span>
                    <span className="palette-copy">
                      <strong>{tool.title ?? tool.label}</strong>
                      <small>{tool.description}</small>
                    </span>
                    <ArrowRight size={15} />
                  </button>
                )
              })}
              {paletteResults.length === 0 && <p className="palette-empty">No tools found</p>}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function JsonFormatter({ theme, notify }: { theme: Theme; notify: Notify }) {
  const [source, setSource] = useState(jsonStarter)
  const [result, setResult] = useState(JSON.stringify(jsonStarterValue, null, 2))
  const [parsed, setParsed] = useState<JsonValue | undefined>(jsonStarterValue)
  const [error, setError] = useState('')
  const [viewMode, setViewMode] = useState<JsonViewMode>('tree')
  const [treeState, setTreeState] = useState({ revision: 0, expanded: true })
  const [activeTransform, setActiveTransform] = useState<JsonTransform | null>('format')
  const [stale, setStale] = useState(false)
  const sourceEditorRef = useRef<MonacoEditor | null>(null)
  const resultEditorRef = useRef<MonacoEditor | null>(null)
  const pendingResultSearch = useRef(false)
  const programmaticEdit = useRef(false)

  const markProgrammaticEdit = () => {
    programmaticEdit.current = true
    window.setTimeout(() => {
      programmaticEdit.current = false
    }, 60)
  }

  const handleSourceChange = (value: string) => {
    setSource(value)
    if (programmaticEdit.current) return
    setActiveTransform(null)
    setStale(result !== '')
  }

  const transform = (action: 'format' | 'minify') => {
    if (!source.trim()) {
      setResult('')
      setActiveTransform(null)
      setStale(false)
      setError('Paste JSON into the left editor first')
      return
    }
    try {
      const nextValue = JSON.parse(source) as JsonValue
      setParsed(nextValue)
      const formatted = JSON.stringify(nextValue, null, action === 'minify' ? 0 : 2)
      setResult(formatted)
      if (action === 'format') {
        markProgrammaticEdit()
        setSource(formatted)
      }
      setViewMode(action === 'minify' ? 'text' : 'tree')
      setTreeState((state) => ({ revision: state.revision + 1, expanded: true }))
      setError('')
      setActiveTransform(action)
      setStale(false)
      notify(action === 'minify' ? 'JSON minified' : 'JSON formatted')
    } catch (caught) {
      setResult('')
      setParsed(undefined)
      setActiveTransform(null)
      setStale(false)
      setError(jsonErrorDetail(source, caught))
    }
  }

  const clear = () => {
    markProgrammaticEdit()
    setSource('')
    setResult('')
    setParsed(undefined)
    setError('')
    setActiveTransform(null)
    setStale(false)
    notify('Cleared')
  }

  const loadSample = () => {
    markProgrammaticEdit()
    setSource(jsonStarter)
    setResult(JSON.stringify(jsonStarterValue, null, 2))
    setParsed(jsonStarterValue)
    setError('')
    setViewMode('tree')
    setTreeState((state) => ({ revision: state.revision + 1, expanded: true }))
    setActiveTransform('format')
    setStale(false)
    notify('Sample loaded')
  }

  const setAllExpanded = (expanded: boolean) => {
    setTreeState((state) => ({ revision: state.revision + 1, expanded }))
  }

  const escapeJson = () => {
    if (!source) {
      setActiveTransform(null)
      setStale(false)
      setError('Paste JSON into the left editor first')
      return
    }
    const escaped = JSON.stringify(source).slice(1, -1)
    setResult(escaped)
    setParsed(undefined)
    setViewMode('text')
    setError('')
    setActiveTransform('escape')
    setStale(false)
    notify('JSON escaped')
  }

  const unescapeJson = () => {
    if (!source) {
      setActiveTransform(null)
      setStale(false)
      setError('Paste escaped JSON into the left editor first')
      return
    }
    try {
      const trimmed = source.trim()
      const decoded = trimmed.startsWith('"') && trimmed.endsWith('"')
        ? JSON.parse(trimmed)
        : JSON.parse(`"${trimmed}"`)
      if (typeof decoded !== 'string') throw new Error('The input is not an escaped JSON string')
      setResult(decoded)
      try {
        setParsed(JSON.parse(decoded) as JsonValue)
      } catch {
        setParsed(undefined)
      }
      setViewMode('text')
      setError('')
      setActiveTransform('unescape')
      setStale(false)
      notify('JSON unescaped')
    } catch (caught) {
      setResult('')
      setParsed(undefined)
      setActiveTransform(null)
      setStale(false)
      setError(caught instanceof Error ? caught.message : 'Unable to unescape JSON')
    }
  }

  const searchResult = () => {
    if (viewMode === 'text' && resultEditorRef.current) {
      openEditorSearch(resultEditorRef.current)
      return
    }
    pendingResultSearch.current = true
    setViewMode('text')
  }

  const onResultEditorMount: OnMount = (editor) => {
    resultEditorRef.current = editor
    if (pendingResultSearch.current) {
      pendingResultSearch.current = false
      window.setTimeout(() => openEditorSearch(editor), 0)
    }
  }

  const resultTitle = activeTransform ? jsonTransformTitles[activeTransform] : 'Result'

  return (
    <div className="tool-layout editor-tool">
      <div className="toolbar">
        <div className="toolbar-group">
          <div className="transform-group" role="group" aria-label="JSON transform">
            <button
              className={`secondary-button transform-button${activeTransform === 'format' ? ' is-active' : ''}`}
              onClick={() => transform('format')}
              aria-pressed={activeTransform === 'format'}
              title="Format JSON (⌘↵)"
              data-default-action="true"
            >
              Format
            </button>
            <button
              className={`secondary-button transform-button${activeTransform === 'minify' ? ' is-active' : ''}`}
              onClick={() => transform('minify')}
              aria-pressed={activeTransform === 'minify'}
              title="Minify JSON"
            >
              Minify
            </button>
            <button
              className={`secondary-button transform-button${activeTransform === 'escape' ? ' is-active' : ''}`}
              onClick={escapeJson}
              aria-pressed={activeTransform === 'escape'}
              title="Escape JSON string"
            >
              Escape
            </button>
            <button
              className={`secondary-button transform-button${activeTransform === 'unescape' ? ' is-active' : ''}`}
              onClick={unescapeJson}
              aria-pressed={activeTransform === 'unescape'}
              title="Unescape JSON string"
            >
              Unescape
            </button>
          </div>
          {!source.trim() && <button className="ghost-button" onClick={loadSample}><FileText size={15} />Sample</button>}
        </div>
        <div className="toolbar-group">
          {parsed !== undefined && (
            <div className="view-switcher" role="group" aria-label="Result view">
              <button className={viewMode === 'tree' ? 'active' : ''} onClick={() => setViewMode('tree')} aria-pressed={viewMode === 'tree'}>Tree</button>
              <button className={viewMode === 'text' ? 'active' : ''} onClick={() => setViewMode('text')} aria-pressed={viewMode === 'text'}>Source</button>
            </div>
          )}
          <CopyButton value={result}><Copy size={15} />Copy</CopyButton>
          <button className="ghost-button" onClick={clear}><Eraser size={15} />Clear</button>
        </div>
      </div>

      {error && <InlineMessage>{error}</InlineMessage>}

      <div className="split-editors">
        <EditorPanel
          title="Raw JSON"
          badge="INPUT"
          headerAction={<PanelSearchButton onClick={() => openEditorSearch(sourceEditorRef.current)} />}
        >
          <Suspense fallback={<EditorFallback />}>
            <Editor
              value={source}
              onChange={(value) => handleSourceChange(value ?? '')}
              onMount={(editor) => { sourceEditorRef.current = editor }}
              language="json"
              theme={theme === 'dark' ? 'vs-dark' : 'light'}
              options={editorOptions(false)}
            />
          </Suspense>
        </EditorPanel>
        <div className="editor-panel">
          <div className="editor-panel-header">
            <span>{resultTitle}</span>
            <div className="panel-header-actions">
              <small>{stale ? 'OUTPUT · STALE' : activeTransform ? `OUTPUT · ${activeTransform.toUpperCase()}` : 'OUTPUT'}</small>
              {viewMode === 'tree' && parsed !== undefined && (
                <div className="tree-actions">
                  <button onClick={() => setAllExpanded(true)} title="Expand all"><ChevronsDown size={14} />Expand all</button>
                  <button onClick={() => setAllExpanded(false)} title="Collapse all"><ChevronsUp size={14} />Collapse all</button>
                </div>
              )}
              <PanelSearchButton onClick={searchResult} disabled={!result} />
            </div>
          </div>
          <div className="editor-container">
            {viewMode === 'tree' ? (
              <JsonTree value={parsed} treeState={treeState} />
            ) : (
              <Suspense fallback={<EditorFallback />}>
                <Editor
                  value={result}
                  onMount={onResultEditorMount}
                  language="json"
                  theme={theme === 'dark' ? 'vs-dark' : 'light'}
                  options={editorOptions(true)}
                />
              </Suspense>
            )}
          </div>
        </div>
      </div>
      <p className="tool-hint">Choose Format, Minify, Escape, or Unescape; the highlighted action reflects the current result and clears when you edit the input. Press ⌘/Ctrl + Enter to run the highlighted action or Format.</p>
    </div>
  )
}

function JsonTree({ value, treeState }: { value: JsonValue | undefined; treeState: { revision: number; expanded: boolean } }) {
  if (value === undefined) {
    return <div className="json-tree-empty"><Braces size={27} /><span>Your collapsible JSON tree will appear here</span></div>
  }

  return (
    <div className="json-tree" role="tree" aria-label="JSON tree result">
      <JsonTreeNode label="root" value={value} depth={0} treeState={treeState} />
    </div>
  )
}

function JsonTreeNode({
  label,
  value,
  depth,
  treeState,
}: {
  label: string
  value: JsonValue
  depth: number
  treeState: { revision: number; expanded: boolean }
}) {
  const [expanded, setExpanded] = useState(true)
  const isArray = Array.isArray(value)
  const isObject = value !== null && typeof value === 'object'
  const entries = isObject ? Object.entries(value) : []
  const expandable = entries.length > 0

  useEffect(() => {
    setExpanded(treeState.expanded)
  }, [treeState])

  if (!isObject) {
    return (
      <div className="json-tree-row" role="treeitem">
        <span className="tree-spacer" />
        <span className={`tree-key ${/^\d+$/.test(label) ? 'index' : ''}`}>{label}</span>
        <span className="tree-colon">:</span>
        <JsonPrimitive value={value} />
      </div>
    )
  }

  const summary = isArray ? `[${entries.length}]` : `{${entries.length}}`
  return (
    <div className="json-tree-node" role="treeitem" aria-expanded={expandable ? expanded : undefined}>
      <div className="json-tree-row">
        {expandable ? (
          <button className="tree-toggle" onClick={() => setExpanded((current) => !current)} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}>
            {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
        ) : <span className="tree-spacer" />}
        <span className={`tree-key ${/^\d+$/.test(label) ? 'index' : ''}`}>{label}</span>
        <span className="tree-summary">{summary}</span>
      </div>
      {expanded && expandable && (
        <div className="json-tree-children" role="group">
          {entries.map(([key, child]) => (
            <JsonTreeNode key={`${depth}-${key}`} label={key} value={child} depth={depth + 1} treeState={treeState} />
          ))}
        </div>
      )}
    </div>
  )
}

function JsonPrimitive({ value }: { value: JsonValue }) {
  if (value === null) return <span className="tree-value null">null</span>
  if (typeof value === 'string') return <span className="tree-value string">&quot;{value}&quot;</span>
  if (typeof value === 'boolean') return <span className="tree-value boolean">{String(value)}</span>
  return <span className="tree-value number">{String(value)}</span>
}

function TextDiff({ theme, notify }: { theme: Theme; notify: Notify }) {
  const diffRef = useRef<Parameters<DiffOnMount>[0] | null>(null)
  const [narrow, setNarrow] = useState(false)
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false)

  useEffect(() => {
    const media = window.matchMedia('(max-width: 800px)')
    const update = () => setNarrow(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    diffRef.current?.updateOptions({ ignoreTrimWhitespace: ignoreWhitespace })
  }, [ignoreWhitespace])

  const onMount: DiffOnMount = (editor) => {
    diffRef.current = editor
  }

  const swap = () => {
    const editor = diffRef.current
    if (!editor) return
    const original = editor.getOriginalEditor().getValue()
    const modified = editor.getModifiedEditor().getValue()
    editor.getOriginalEditor().setValue(modified)
    editor.getModifiedEditor().setValue(original)
    notify('Sides swapped')
  }

  const reset = () => {
    diffRef.current?.getOriginalEditor().setValue(diffOriginalStarter)
    diffRef.current?.getModifiedEditor().setValue(diffModifiedStarter)
    notify('Sample restored')
  }

  const clear = () => {
    diffRef.current?.getOriginalEditor().setValue('')
    diffRef.current?.getModifiedEditor().setValue('')
    notify('Content cleared')
  }

  return (
    <div className="tool-layout editor-tool">
      <div className="toolbar">
        <div className="toolbar-group">
          <div className="diff-legend">
            <span><i className="legend-dot removed" />Original</span>
            <span><i className="legend-dot added" />Modified</span>
          </div>
          <button className="secondary-button" onClick={swap}><ArrowLeftRight size={15} />Swap</button>
          <button className={`secondary-button${ignoreWhitespace ? ' is-active' : ''}`} onClick={() => setIgnoreWhitespace((current) => !current)} aria-pressed={ignoreWhitespace}>
            Ignore whitespace
          </button>
          <button className="ghost-button" onClick={reset}>Reset</button>
        </div>
        <button className="ghost-button" onClick={clear}><Eraser size={15} />Clear</button>
      </div>
      <div className="single-editor-frame">
        <div className="diff-headings">
          <div><span>Original</span><PanelSearchButton onClick={() => openEditorSearch(diffRef.current?.getOriginalEditor() ?? null)} /></div>
          <div><span>Modified</span><PanelSearchButton onClick={() => openEditorSearch(diffRef.current?.getModifiedEditor() ?? null)} /></div>
        </div>
        <Suspense fallback={<EditorFallback />}>
          <DiffEditor
            original={diffOriginalStarter}
            modified={diffModifiedStarter}
            language="text"
            theme={theme === 'dark' ? 'vs-dark' : 'light'}
            onMount={onMount}
            options={{
              automaticLayout: true,
              minimap: { enabled: false },
              renderSideBySide: !narrow,
              wordWrap: 'on',
              fontSize: 14,
              lineHeight: 22,
              padding: { top: 14 },
              scrollBeyondLastLine: false,
              originalEditable: true,
              ignoreTrimWhitespace: ignoreWhitespace,
            }}
          />
        </Suspense>
      </div>
      <p className="tool-hint">Both sides are editable. On narrow screens the diff switches to inline view; press ⌘/Ctrl + F inside the editor to search.</p>
    </div>
  )
}

const markdownStarter = `# Markdown Editor

Write Markdown on the left and see the rendered result immediately.

## Quick start

- **Bold text** and *italic text*
- [Links](https://example.com)
- Task lists and tables are supported

\`\`\`ts
const greeting = 'Hello, TextBench!'
\`\`\`

| Tool | Status |
| --- | --- |
| Live preview | Ready |
`

function MarkdownEditor({ theme, notify }: { theme: Theme; notify: Notify }) {
  const [source, setSource] = useState(markdownStarter)
  const sourceEditorRef = useRef<MonacoEditor | null>(null)

  const clear = () => {
    setSource('')
    notify('Markdown cleared')
  }

  const loadSample = () => {
    setSource(markdownStarter)
    notify('Sample loaded')
  }

  return (
    <div className="tool-layout editor-tool markdown-tool">
      <div className="toolbar">
        <div className="markdown-status">Live preview updates as you type</div>
        <div className="toolbar-group">
          <CopyButton value={source}><Copy size={15} />Copy</CopyButton>
          {!source && <button className="ghost-button" onClick={loadSample}><FileText size={15} />Sample</button>}
          <button className="ghost-button" onClick={clear} disabled={!source}><Eraser size={15} />Clear</button>
        </div>
      </div>

      <div className="split-editors markdown-panels">
        <EditorPanel
          title="Markdown source"
          badge="INPUT"
          headerAction={<PanelSearchButton onClick={() => openEditorSearch(sourceEditorRef.current)} />}
        >
          <Suspense fallback={<EditorFallback />}>
            <Editor
              value={source}
              onChange={(value) => setSource(value ?? '')}
              onMount={(editor) => { sourceEditorRef.current = editor }}
              language="markdown"
              theme={theme === 'dark' ? 'vs-dark' : 'light'}
              options={editorOptions(false)}
            />
          </Suspense>
        </EditorPanel>

        <div className="editor-panel">
          <div className="editor-panel-header"><span>Live preview</span><small>PREVIEW</small></div>
          <div className="markdown-preview">
            {source ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{source}</ReactMarkdown>
            ) : (
              <div className="markdown-preview-empty"><FileText size={27} /><span>Your rendered Markdown will appear here</span></div>
            )}
          </div>
        </div>
      </div>
      <p className="tool-hint">GitHub Flavored Markdown is supported, including tables and task lists. Preview updates as you type.</p>
    </div>
  )
}

function editorOptions(readOnly: boolean) {
  return {
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 14,
    lineHeight: 22,
    tabSize: 2,
    folding: true,
    showFoldingControls: 'always' as const,
    wordWrap: 'on' as const,
    scrollBeyondLastLine: false,
    padding: { top: 12 },
    readOnly,
    renderValidationDecorations: 'off' as const,
  }
}

function PanelSearchButton({ onClick, disabled = false }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button className="panel-search-button" onClick={onClick} disabled={disabled} title="Search" aria-label="Search this panel">
      <Search size={14} />Search
    </button>
  )
}

function EditorPanel({
  title,
  badge,
  headerAction,
  children,
}: {
  title: string
  badge: string
  headerAction?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="editor-panel">
      <div className="editor-panel-header">
        <span>{title}</span>
        <div className="panel-header-actions"><small>{badge}</small>{headerAction}</div>
      </div>
      <div className="editor-container">{children}</div>
    </div>
  )
}

function CurlFormatter({ notify }: { notify: Notify }) {
  const [input, setInput] = useState(curlStarter)
  const [output, setOutput] = useState(() => formatCurlRequest(curlStarter))
  const [error, setError] = useState('')

  const format = () => {
    try {
      setOutput(formatCurlRequest(input))
      setError('')
      notify('cURL request formatted')
    } catch (caught) {
      setOutput('')
      setError(caught instanceof Error ? caught.message : 'Unable to parse this cURL command')
    }
  }

  const clear = () => {
    setInput('')
    setOutput('')
    setError('')
    notify('Cleared')
  }

  const loadSample = () => {
    setInput(curlStarter)
    setOutput(formatCurlRequest(curlStarter))
    setError('')
    notify('Sample loaded')
  }

  return (
    <div className="tool-layout editor-tool codec-tool">
      <div className="toolbar">
        <div className="toolbar-group">
          <button className="primary-button" onClick={format} title="Format request (⌘↵)"><Terminal size={15} />Format request</button>
          {!input && <button className="ghost-button" onClick={loadSample}><FileText size={15} />Sample</button>}
        </div>
        <div className="toolbar-group">
          <CopyButton value={output}><Copy size={15} />Copy</CopyButton>
          <button className="ghost-button" onClick={clear}><Eraser size={15} />Clear</button>
        </div>
      </div>
      {error && <InlineMessage>{error}</InlineMessage>}
      <div className="split-editors codec-panels">
        <div className="editor-panel">
          <div className="editor-panel-header"><span>cURL command</span><small>INPUT</small></div>
          <textarea
            value={input}
            onChange={(event) => {
              setInput(event.target.value)
              setOutput('')
              setError('')
            }}
            placeholder="Paste a cURL command…"
            spellCheck={false}
            autoFocus
          />
        </div>
        <div className="editor-panel">
          <div className="editor-panel-header"><span>Request summary</span><small>OUTPUT</small></div>
          <textarea value={output} readOnly placeholder="The formatted request summary will appear here…" spellCheck={false} />
        </div>
      </div>
      <p className="tool-hint">The request URL, method, and payload are extracted from the cURL command. Headers, cookies, and other options are excluded.</p>
    </div>
  )
}

function UrlCodec({ notify }: { notify: Notify }) {
  const [input, setInput] = useState(urlStarter)
  const [mode, setMode] = useState<'component' | 'url'>('component')
  const [direction, setDirection] = useState<'encode' | 'decode'>('encode')

  const result = useMemo(() => {
    if (!input) return { output: '', error: '' }
    try {
      const next = direction === 'encode'
        ? mode === 'component' ? encodeURIComponent(input) : encodeURI(input)
        : mode === 'component' ? decodeURIComponent(input) : decodeURI(input)
      return { output: next, error: '' }
    } catch (caught) {
      return { output: '', error: caught instanceof Error ? caught.message : 'Unable to process this value' }
    }
  }, [input, mode, direction])
  const output = result.output
  const error = result.error

  const clear = () => {
    setInput('')
    notify('Cleared')
  }

  const loadSample = () => {
    setInput(urlStarter)
    setDirection('encode')
    setMode('component')
    notify('Sample loaded')
  }

  const swap = () => {
    if (!output) return
    setInput(output)
    setDirection((current) => current === 'encode' ? 'decode' : 'encode')
    notify('Input and result swapped')
  }

  return (
    <div className="tool-layout editor-tool codec-tool">
      <div className="toolbar">
        <div className="toolbar-group">
          <div className="view-switcher" role="group" aria-label="URL operation">
            <button className={direction === 'encode' ? 'active' : ''} onClick={() => setDirection('encode')} aria-pressed={direction === 'encode'}>Encode</button>
            <button className={direction === 'decode' ? 'active' : ''} onClick={() => setDirection('decode')} aria-pressed={direction === 'decode'}>Decode</button>
          </div>
          <div className="view-switcher" role="group" aria-label="Encoding scope">
            <button className={mode === 'component' ? 'active' : ''} onClick={() => setMode('component')} aria-pressed={mode === 'component'}>Component</button>
            <button className={mode === 'url' ? 'active' : ''} onClick={() => setMode('url')} aria-pressed={mode === 'url'}>Full URL</button>
          </div>
        </div>
        <div className="toolbar-group">
          <button className="secondary-button" onClick={swap} disabled={!output}><ArrowLeftRight size={15} />Swap</button>
          <CopyButton value={output}><Copy size={15} />Copy</CopyButton>
          <button className="ghost-button" onClick={clear} disabled={!input}><Eraser size={15} />Clear</button>
        </div>
      </div>
      {error && <InlineMessage>{error}</InlineMessage>}
      <div className="split-editors codec-panels">
        <div className="editor-panel">
          <div className="editor-panel-header"><span>Input</span><small>INPUT</small></div>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Enter a URL, query parameter, or text…"
            aria-invalid={Boolean(error)}
            autoFocus
          />
          {!input && <button className="empty-sample-button" onClick={loadSample}>Load sample</button>}
        </div>
        <div className="editor-panel">
          <div className="editor-panel-header"><span>Result</span><small>OUTPUT</small></div>
          <textarea value={output} readOnly placeholder="The encoded or decoded result will appear here…" />
        </div>
      </div>
      <p className="tool-hint">Results update as you type. Component mode encodes reserved URL characters; Full URL mode preserves structure such as : / ? &amp; = and #.</p>
    </div>
  )
}

function encodeBase64(value: string, urlSafe: boolean): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const encoded = window.btoa(binary)
  return urlSafe ? encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '') : encoded
}

function decodeBase64(value: string, urlSafe: boolean): string {
  const compact = value.replace(/\s/gu, '')
  const normalized = urlSafe ? compact.replace(/-/g, '+').replace(/_/g, '/') : compact
  if (!normalized || normalized.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(normalized)) {
    throw new Error('Enter a valid Base64 value')
  }
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  const binary = window.atob(padded)
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('The decoded value is not valid UTF-8 text')
  }
}

function Base64Codec({ notify }: { notify: Notify }) {
  const [input, setInput] = useState(base64Starter)
  const [mode, setMode] = useState<'standard' | 'url'>('standard')
  const [direction, setDirection] = useState<'encode' | 'decode'>('encode')

  const result = useMemo(() => {
    if (!input) return { output: '', error: '' }
    try {
      const next = direction === 'encode'
        ? encodeBase64(input, mode === 'url')
        : decodeBase64(input, mode === 'url')
      return { output: next, error: '' }
    } catch (caught) {
      return { output: '', error: caught instanceof Error ? caught.message : 'Unable to process this value' }
    }
  }, [input, mode, direction])
  const output = result.output
  const error = result.error

  const clear = () => {
    setInput('')
    notify('Cleared')
  }

  const loadSample = () => {
    setInput(base64Starter)
    setDirection('encode')
    setMode('standard')
    notify('Sample loaded')
  }

  const swap = () => {
    if (!output) return
    setInput(output)
    setDirection((current) => current === 'encode' ? 'decode' : 'encode')
    notify('Input and result swapped')
  }

  return (
    <div className="tool-layout editor-tool codec-tool">
      <div className="toolbar">
        <div className="toolbar-group">
          <div className="view-switcher" role="group" aria-label="Base64 operation">
            <button className={direction === 'encode' ? 'active' : ''} onClick={() => setDirection('encode')} aria-pressed={direction === 'encode'}>Encode</button>
            <button className={direction === 'decode' ? 'active' : ''} onClick={() => setDirection('decode')} aria-pressed={direction === 'decode'}>Decode</button>
          </div>
          <div className="view-switcher" role="group" aria-label="Base64 variant">
            <button className={mode === 'standard' ? 'active' : ''} onClick={() => setMode('standard')} aria-pressed={mode === 'standard'}>Standard</button>
            <button className={mode === 'url' ? 'active' : ''} onClick={() => setMode('url')} aria-pressed={mode === 'url'}>Base64URL</button>
          </div>
        </div>
        <div className="toolbar-group">
          <button className="secondary-button" onClick={swap} disabled={!output}><ArrowLeftRight size={15} />Swap</button>
          <CopyButton value={output}><Copy size={15} />Copy</CopyButton>
          <button className="ghost-button" onClick={clear} disabled={!input}><Eraser size={15} />Clear</button>
        </div>
      </div>
      {error && <InlineMessage>{error}</InlineMessage>}
      <div className="split-editors codec-panels">
        <div className="editor-panel">
          <div className="editor-panel-header"><span>Input</span><small>INPUT</small></div>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Enter UTF-8 text to encode or Base64 to decode…"
            aria-invalid={Boolean(error)}
            autoFocus
          />
          {!input && <button className="empty-sample-button" onClick={loadSample}>Load sample</button>}
        </div>
        <div className="editor-panel">
          <div className="editor-panel-header"><span>Result</span><small>OUTPUT</small></div>
          <textarea value={output} readOnly placeholder="The encoded or decoded result will appear here…" />
        </div>
      </div>
      <p className="tool-hint">Results update as you type. Standard Base64 uses +, / and padding; Base64URL uses URL-safe - and _ characters without padding.</p>
    </div>
  )
}

function HashGenerator({ notify }: { notify: Notify }) {
  const [input, setInput] = useState(hashStarter)
  const [algorithm, setAlgorithm] = useState<HashAlgorithm>('SHA-256')
  const [encoding, setEncoding] = useState<HashEncoding>('hex')
  const [hashes, setHashes] = useState<{ hex: string; base64: string } | null>(hashStarterValue)
  const [error, setError] = useState('')
  const [verifyMode, setVerifyMode] = useState(false)
  const [expectedHash, setExpectedHash] = useState('')
  const output = hashes?.[encoding] ?? ''
  const byteCount = useMemo(() => new TextEncoder().encode(input).length, [input])
  const normalizedExpected = encoding === 'hex' ? expectedHash.trim().toLowerCase() : expectedHash.trim()
  const verifyMatches = Boolean(normalizedExpected && output && normalizedExpected === output)

  useEffect(() => {
    if (!input) {
      setHashes(null)
      setError('')
      return
    }
    if (!window.crypto?.subtle) {
      setHashes(null)
      setError('Web Crypto is unavailable in this browser context. Open TextBench over HTTPS or localhost.')
      return
    }
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const digest = await window.crypto.subtle.digest(algorithm, new TextEncoder().encode(input))
        if (cancelled) return
        const bytes = new Uint8Array(digest)
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
        let binary = ''
        for (const byte of bytes) binary += String.fromCharCode(byte)
        setHashes({ hex, base64: window.btoa(binary) })
        setError('')
      } catch (caught) {
        if (cancelled) return
        setHashes(null)
        setError(caught instanceof Error ? caught.message : 'Unable to generate the hash')
      }
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [input, algorithm])

  const clear = () => {
    setInput('')
    setHashes(null)
    setError('')
    notify('Cleared')
  }

  const loadSample = () => {
    setInput(hashStarter)
    setAlgorithm('SHA-256')
    setEncoding('hex')
    notify('Sample loaded')
  }

  return (
    <div className="tool-layout editor-tool codec-tool">
      <div className="toolbar">
        <div className="toolbar-group">
          <div className="view-switcher" role="group" aria-label="Hash algorithm">
            {(['SHA-256', 'SHA-384', 'SHA-512'] as HashAlgorithm[]).map((item) => (
              <button key={item} className={algorithm === item ? 'active' : ''} onClick={() => { setAlgorithm(item); setHashes(null) }} aria-pressed={algorithm === item}>{item}</button>
            ))}
          </div>
          {!input && <button className="ghost-button" onClick={loadSample}><FileText size={15} />Sample</button>}
        </div>
        <div className="toolbar-group">
          <div className="view-switcher" role="group" aria-label="Hash output encoding">
            <button className={encoding === 'hex' ? 'active' : ''} onClick={() => setEncoding('hex')} aria-pressed={encoding === 'hex'}>Hex</button>
            <button className={encoding === 'base64' ? 'active' : ''} onClick={() => setEncoding('base64')} aria-pressed={encoding === 'base64'}>Base64</button>
          </div>
          <button className={`secondary-button${verifyMode ? ' is-active' : ''}`} onClick={() => setVerifyMode((current) => !current)} aria-pressed={verifyMode}>Verify</button>
          <CopyButton value={output}><Copy size={15} />Copy</CopyButton>
          <button className="ghost-button" onClick={clear} disabled={!input}><Eraser size={15} />Clear</button>
        </div>
      </div>
      {error && <InlineMessage>{error}</InlineMessage>}
      <div className="split-editors codec-panels">
        <div className="editor-panel">
          <div className="editor-panel-header"><span>Text input</span><small>INPUT · {byteCount.toLocaleString('en-US')} B</small></div>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Enter text to hash…"
            autoFocus
          />
        </div>
        <div className="editor-panel">
          <div className="editor-panel-header"><span>{algorithm} hash</span><small>OUTPUT · {encoding.toUpperCase()}</small></div>
          <textarea value={output} readOnly placeholder="The generated hash will appear here…" />
          {verifyMode && (
            <div className="hash-verify">
              <input
                value={expectedHash}
                onChange={(event) => setExpectedHash(event.target.value)}
                placeholder={`Paste ${encoding.toUpperCase()} hash to compare…`}
                aria-label="Expected hash"
                spellCheck={false}
              />
              {expectedHash.trim() && output && <span className={verifyMatches ? 'match' : 'no-match'}>{verifyMatches ? 'Match' : 'No match'}</span>}
            </div>
          )}
        </div>
      </div>
      <p className="tool-hint">Hashes update as you type. TextBench processes the entire input locally using the browser's Web Crypto API.</p>
    </div>
  )
}

function TimestampConverter({ notify }: { notify: Notify }) {
  const now = new Date()
  const [unit, setUnit] = useState<TimestampUnit>('ms')
  const [timestamp, setTimestamp] = useState(String(now.getTime()))
  const [dateInput, setDateInput] = useState(localDateTimeValue(now))

  const timestampDate = useMemo(() => {
    const value = Number(timestamp.trim())
    if (!timestamp.trim() || !Number.isFinite(value)) return null
    const date = new Date(unit === 's' ? value * 1000 : value)
    return Number.isNaN(date.getTime()) ? null : date
  }, [timestamp, unit])
  const timestampInvalid = timestamp.trim() !== '' && timestampDate === null
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time'

  const dateTimestamp = useMemo(() => {
    const date = parseLocalDateTime(dateInput)
    if (!date) return ''
    return String(unit === 's' ? Math.floor(date.getTime() / 1000) : date.getTime())
  }, [dateInput, unit])

  const resetNow = () => {
    const current = new Date()
    setTimestamp(String(unit === 's' ? Math.floor(current.getTime() / 1000) : current.getTime()))
    setDateInput(localDateTimeValue(current))
    notify('Updated to the current time')
  }

  const changeUnit = (next: TimestampUnit) => {
    if (next === unit) return
    const numeric = Number(timestamp)
    if (Number.isFinite(numeric)) {
      setTimestamp(String(next === 's' ? Math.floor(numeric / 1000) : numeric * 1000))
    }
    setUnit(next)
  }

  return (
    <div className="cards-tool">
      <div className="timestamp-topline">
        <div className="segmented" role="group" aria-label="Timestamp unit">
          <button className={unit === 's' ? 'active' : ''} onClick={() => changeUnit('s')} aria-pressed={unit === 's'}>Seconds (s)</button>
          <button className={unit === 'ms' ? 'active' : ''} onClick={() => changeUnit('ms')} aria-pressed={unit === 'ms'}>Milliseconds (ms)</button>
        </div>
        <button className="secondary-button" onClick={resetNow}><Clock3 size={15} />Use current time</button>
      </div>

      <div className="converter-grid">
        <article className="converter-card">
          <div className="card-eyebrow"><Hash size={16} />Timestamp → Date</div>
          <h2>Enter a timestamp</h2>
          <div className="input-with-unit">
            <input
              value={timestamp}
              onChange={(event) => setTimestamp(event.target.value)}
              inputMode="numeric"
              aria-label="Timestamp value"
              aria-invalid={timestampInvalid}
              aria-describedby={timestampInvalid ? 'timestamp-error' : undefined}
            />
            <span>{unit}</span>
          </div>
          {timestampInvalid && <p className="field-error" id="timestamp-error" role="alert">Enter a valid timestamp</p>}
          <div className="result-box">
            <span>Local time</span>
            <strong>{timestampDate ? formatLocalDate(timestampDate) : '—'}</strong>
            <CopyButton value={timestampDate ? formatLocalDate(timestampDate) : ''} ariaLabel="Copy date" compact><Clipboard size={16} /></CopyButton>
          </div>
        </article>

        <article className="converter-card">
          <div className="card-eyebrow"><Clock3 size={16} />Date → Timestamp</div>
          <h2>Enter a local date and time</h2>
          <input
            className="date-input"
            type="text"
            value={dateInput}
            onChange={(event) => setDateInput(event.target.value)}
            placeholder="yyyy-mm-dd HH:mm:ss"
            aria-label="Local date and time in yyyy-mm-dd HH:mm:ss format"
          />
          <div className="result-box">
            <span>{unit === 's' ? 'Timestamp in seconds' : 'Timestamp in milliseconds'}</span>
            <strong className="mono">{dateTimestamp || '—'}</strong>
            <CopyButton value={dateTimestamp} ariaLabel="Copy timestamp" compact><Clipboard size={16} /></CopyButton>
          </div>
        </article>
      </div>
      <p className="tool-hint">Dates are converted using your local time zone ({timeZone}).</p>
    </div>
  )
}

function WordCounter({ notify }: { notify: Notify }) {
  const [text, setText] = useState(wordCounterStarter)
  const stats = useMemo(() => {
    const characters = Array.from(text).length
    const nonWhitespace = Array.from(text).filter((character) => !/\s/u.test(character)).length
    const chinese = text.match(/[\p{Script=Han}]/gu)?.length ?? 0
    const words = text.match(/[\p{Script=Latin}\p{N}]+(?:['’-][\p{Script=Latin}\p{N}]+)*/gu)?.length ?? 0
    const lines = text ? text.split(/\r\n|\r|\n/).length : 0
    return { characters, nonWhitespace, chinese, words, lines }
  }, [text])

  const clear = () => {
    setText('')
    notify('Cleared')
  }

  return (
    <div className="counter-tool">
      <div className="toolbar counter-toolbar">
        <div className="markdown-status">Statistics update as you type</div>
        <div className="toolbar-group">
          {!text && <button className="ghost-button" onClick={() => { setText(wordCounterStarter); notify('Sample loaded') }}><FileText size={15} />Sample</button>}
          <button className="ghost-button" onClick={clear} disabled={!text}><Eraser size={15} />Clear</button>
        </div>
      </div>
      <div className="stats-grid">
        <StatCard label="Characters" value={stats.characters} accent />
        <StatCard label="Non-whitespace" value={stats.nonWhitespace} />
        <StatCard label="Chinese characters" value={stats.chinese} />
        <StatCard label="Words" value={stats.words} />
        <StatCard label="Lines" value={stats.lines} />
      </div>
      <div className="text-area-card">
        <div className="text-area-head">
          <span>Text input</span>
          <div><span>{stats.lines} lines</span></div>
        </div>
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Type or paste text here to see live statistics…"
          autoFocus
        />
      </div>
      <p className="tool-hint">Characters include letters, punctuation, spaces, and line breaks. Non-whitespace excludes all spacing characters.</p>
    </div>
  )
}

type RegexMatch = {
  value: string
  index: number
  groups: string[]
}

function RegexTester({ notify }: { notify: Notify }) {
  const [pattern, setPattern] = useState('\\b(?:TextBench|regex)\\b')
  const [flags, setFlags] = useState('gi')
  const [text, setText] = useState('TextBench includes a Regex Tester. Use regex patterns to find text in real time.')
  const result = useMemo(() => {
    if (!pattern) return { matches: [] as RegexMatch[], error: '' }

    try {
      const activeFlags = flags.includes('g') ? flags : `${flags}g`
      const expression = new RegExp(pattern, activeFlags)
      const matches: RegexMatch[] = []
      let match: RegExpExecArray | null

      while ((match = expression.exec(text)) !== null && matches.length < 500) {
        matches.push({ value: match[0], index: match.index, groups: match.slice(1).map((group) => group ?? '') })
        if (!match[0]) expression.lastIndex += 1
      }

      return { matches, error: '' }
    } catch (caught) {
      return { matches: [] as RegexMatch[], error: caught instanceof Error ? caught.message : 'Invalid regular expression' }
    }
  }, [flags, pattern, text])

  const toggleFlag = (flag: string) => {
    setFlags((current) => {
      const next = current.includes(flag) ? current.replace(flag, '') : `${current}${flag}`
      return ['g', 'i', 'm', 's', 'u'].filter((item) => next.includes(item)).join('')
    })
  }

  const clear = () => {
    setPattern('')
    setText('')
    notify('Cleared')
  }

  const loadSample = () => {
    setPattern('\\b(?:TextBench|regex)\\b')
    setFlags('gi')
    setText('TextBench includes a Regex Tester. Use regex patterns to find text in real time.')
    notify('Sample loaded')
  }

  return (
    <div className="regex-tool">
      <div className="regex-controls">
        <label className="regex-pattern-input">
          <span>/</span>
          <input
            value={pattern}
            onChange={(event) => setPattern(event.target.value)}
            placeholder="Enter a regular expression"
            aria-label="Regular expression"
            aria-invalid={Boolean(result.error)}
            spellCheck={false}
          />
          <span>/</span>
        </label>
        <div className="regex-flags" role="group" aria-label="Regular expression flags">
          {['g', 'i', 'm', 's', 'u'].map((flag) => (
            <button key={flag} className={flags.includes(flag) ? 'active' : ''} onClick={() => toggleFlag(flag)} aria-pressed={flags.includes(flag)} title={`${flag}: ${flag === 'g' ? 'global' : flag === 'i' ? 'ignore case' : flag === 'm' ? 'multiline' : flag === 's' ? 'dotAll' : 'unicode'}`}>{flag}</button>
          ))}
        </div>
        {!pattern && !text && <button className="ghost-button" onClick={loadSample}><FileText size={15} />Sample</button>}
        <button className="ghost-button" onClick={clear} disabled={!pattern && !text}><Eraser size={15} />Clear</button>
      </div>

      {result.error && <InlineMessage>{result.error}</InlineMessage>}

      <div className="regex-workspace">
        <section className="text-area-card regex-text-card">
          <div className="text-area-head"><span>Test text</span><span>{text.length.toLocaleString('en-US')} characters</span></div>
          <textarea value={text} onChange={(event) => setText(event.target.value)} placeholder="Paste text to test your expression…" autoFocus spellCheck={false} />
        </section>

        <section className="editor-panel regex-result-panel">
          <div className="editor-panel-header"><span>Match results</span><small>{result.error ? 'INVALID' : `${result.matches.length} MATCH${result.matches.length === 1 ? '' : 'ES'}`}</small></div>
          {result.error ? (
            <div className="regex-empty"><Regex size={25} /><span>Fix the pattern to see matches</span></div>
          ) : (
            <>
              <RegexHighlightedText text={text} matches={result.matches} />
              <div className="regex-match-list">
                {result.matches.length ? result.matches.map((match, index) => (
                  <div className="regex-match" key={`${match.index}-${index}`}>
                    <span>#{index + 1} · index {match.index}</span>
                    <code>{match.value || '(empty match)'}</code>
                    <CopyButton value={match.value || '(empty match)'} ariaLabel={`Copy match ${index + 1}`} compact><Copy size={14} /></CopyButton>
                    {match.groups.map((group, groupIndex) => <small key={groupIndex}>Group {groupIndex + 1}: {group || '(empty)'}</small>)}
                  </div>
                )) : <div className="regex-empty"><Regex size={25} /><span>{pattern ? 'No matches found' : 'Enter a pattern to begin testing'}</span></div>}
              </div>
            </>
          )}
        </section>
      </div>
      <p className="tool-hint">Matches are evaluated locally as JavaScript regular expressions. Flags: g global, i ignore case, m multiline, s dotAll, u unicode. The global flag is applied automatically.</p>
    </div>
  )
}

function RegexHighlightedText({ text, matches }: { text: string; matches: RegexMatch[] }) {
  if (!text) return <div className="regex-highlight regex-highlight-empty">Your highlighted matches will appear here</div>

  const fragments: React.ReactNode[] = []
  let cursor = 0
  matches.forEach((match, index) => {
    if (!match.value || match.index < cursor) return
    fragments.push(text.slice(cursor, match.index))
    fragments.push(<mark key={`${match.index}-${index}`}>{match.value}</mark>)
    cursor = match.index + match.value.length
  })
  fragments.push(text.slice(cursor))

  return <div className="regex-highlight">{fragments}</div>
}

function StatCard({ label, value, accent = false }: { label: string; value: number; accent?: boolean }) {
  return <div className={`stat-card ${accent ? 'accent' : ''}`}><span>{label}</span><strong>{value.toLocaleString('en-US')}</strong></div>
}

export default App

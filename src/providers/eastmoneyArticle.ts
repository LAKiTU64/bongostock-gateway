import { parse, type DefaultTreeAdapterMap } from 'parse5'

type Element = DefaultTreeAdapterMap['element']
type Node = DefaultTreeAdapterMap['node']

export type ArticleBlock =
  | { kind: 'paragraph' | 'heading', text: string, emphasis?: [number, number][] }
  | { kind: 'image', src: string, alt: string }

export interface NewsArticle {
  source: string
  blocks: ArticleBlock[]
}

function attr(element: Element, name: string) {
  return element.attrs.find(a => a.name === name)?.value ?? ''
}

function find(node: Node, match: (element: Element) => boolean, depth = 0): Element | undefined {
  if (depth > 60) return
  if ('tagName' in node && match(node)) return node
  if (!('childNodes' in node)) return
  for (const child of node.childNodes) {
    const result = find(child, match, depth + 1)
    if (result) return result
  }
}

function image(block: Element): ArticleBlock | undefined {
  const src = attr(block, 'src')
  if (!/^https:\/\/np-newspic\.dfcfw\.com\/download\/[\w.-]{1,180}\.(?:jpe?g|png|webp)$/i.test(src)) return
  const alt = attr(block, 'alt').trim().slice(0, 100)
  return { kind: 'image', src, alt: alt === '文档图片' ? '' : alt }
}

const ignored = new Set(['script', 'style', 'template', 'iframe', 'noscript', 'form', 'button', 'video', 'audio', 'svg', 'canvas', 'object'])
const boundaries = new Set(['p', 'center', 'li', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'div', 'section', 'tr', 'figcaption'])

// Only plain text and selected inline editorial images cross the gateway.
// Never return arbitrary HTML, embedded quotes, scripts, or advertising links.
export function parseArticle(html: string): NewsArticle | undefined {
  const page = parse(html)
  const root = find(page, el => attr(el, 'id') === 'ContentBody')
  if (!root) return
  const blocks: ArticleBlock[] = []
  let source = ''
  let text = ''
  let emphasis: [number, number][] = []
  let ended = false
  let length = 0
  function flush() {
    const content = text.trimEnd()
    if (content && !ended) {
      if (/^[（(]?文章来源[：:]/.test(content)) {
        source = content.replace(/^[（(]?文章来源[：:]\s*/, '').replace(/[）)]$/, '').trim().slice(0, 64)
        ended = true
      } else {
        length += content.length
        const full = emphasis.length === 1 && emphasis[0]![0] === 0 && emphasis[0]![1] >= content.length
        const heading = full && content.length <= 44 && !/[。；，]$/.test(content)
        const previous = blocks.at(-1)
        // Some publishers split a sentence between a figure and its verb.
        // Join that narrow case, without inventing text or reordering blocks.
        if (!heading && previous?.kind === 'paragraph' && /(?:为|达|至|占|报|约)$/.test(previous.text)
          && /^[+-]?\d+(?:[.％%]|万|亿|元)/.test(content)) {
          const offset = previous.text.length
          previous.text += content
          for (const [start, end] of emphasis) (previous.emphasis ??= []).push([start + offset, end + offset])
        } else {
          const highlight = !full && emphasis.length ? { emphasis } : {}
          blocks.push({ kind: heading ? 'heading' : 'paragraph', text: content, ...highlight })
        }
      }
    }
    text = ''
    emphasis = []
  }
  function visit(node: Node, strong: boolean, depth: number) {
    if (ended || depth > 60 || blocks.length >= 400 || length > 60_000) return
    if ('value' in node) {
      const value = node.value.replace(/\s+/g, ' ')
      if (text && !text.endsWith(' ') && value.startsWith(' ')) text += ' '
      const part = value.trimStart()
      if (!part) return
      const start = text.length
      text += part
      if (strong) {
        const last = emphasis.at(-1)
        if (last && last[1] === start) last[1] = text.trimEnd().length
        else if (emphasis.length < 64) emphasis.push([start, text.trimEnd().length])
      }
      return
    }
    if (!('tagName' in node)) return
    const tag = node.tagName
    const classes = attr(node, 'class')
    if (ignored.has(tag) || /em_handle_adv|newsads|ad_context|em_stock_chart|em_ad_/.test(classes)
      || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attr(node, 'style'))
      || node.attrs.some(a => a.name === 'hidden') || /newsads_|\/wapad\//.test(attr(node, 'href'))) return
    if (tag === 'img') {
      const item = image(node)
      if (item) {
        flush()
        blocks.push(item)
      }
      return
    }
    if (tag === 'br') { flush(); return }
    const boundary = boundaries.has(tag)
    if (boundary) flush()
    if ((tag === 'td' || tag === 'th') && text) text += ' '
    const emphasized = strong || tag === 'strong' || tag === 'b' || /^h[1-4]$/.test(tag)
    for (const child of node.childNodes) visit(child, emphasized, depth + 1)
    if (boundary) flush()
  }
  visit(root, false, 0)
  flush()
  if (!blocks.length || blocks.length >= 400 || length > 60_000) return
  if (!source) {
    const header = find(page, el => attr(el, 'class').split(/\s+/).includes('infos'))
    const credit = header && find(header, el => el.childNodes.some(n => 'value' in n && /^\s*来源[：:]/.test(n.value)))
    if (credit) {
      source = credit.childNodes.map(n => 'value' in n ? n.value : '').join('')
        .replace(/^\s*来源[：:]/, '').trim().slice(0, 64)
    }
  }
  return { source, blocks }
}

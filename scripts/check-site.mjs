/** Checks the built website: metadata, headings, links and anchors. Usage: node scripts/check-site.mjs _site */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const SITE = 'https://rotorstar.github.io/hitl-protocol/'
const REPOSITORY = /^https:\/\/(?:github\.com\/rotorstar\/hitl-protocol\/(?:blob|tree)|raw\.githubusercontent\.com\/rotorstar\/hitl-protocol)\/main\/([^#?]*)/
const root = resolve(process.argv[2] ?? '_site')
const problems = []

// Open Knowledge Format: every document in docs/ says what it is.
for (const file of readdirSync('docs', { recursive: true })) {
  if (!file.endsWith('.md') || file === 'index.md') continue
  const frontMatter = readFileSync(join('docs', file), 'utf8').match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? ''
  for (const field of ['type', 'title', 'description']) {
    if (!new RegExp(`^${field}: *\\S`, 'm').test(frontMatter)) problems.push(`docs/${file}: "${field}" is missing in the front matter`)
  }
}

const pages = new Map(readdirSync(root, { recursive: true })
  .filter((file) => file.endsWith('.html'))
  .map((file) => [file, readFileSync(join(root, file), 'utf8')]))
const text = (html, pattern) => html.match(pattern)?.[1]?.trim()
const fileFor = (path) => {
  const file = decodeURIComponent(path)
  return existsSync(join(root, file)) && statSync(join(root, file)).isDirectory() ? join(file, 'index.html') : file
}

function checkLink(source, base, link) {
  const url = new URL(link.replaceAll('&amp;', '&'), base)
  const inRepository = url.href.match(REPOSITORY)
  if (inRepository) {
    if (!existsSync(decodeURIComponent(inRepository[1]) || '.')) problems.push(`${source}: ${link} is not in the repository`)
  } else if (url.href.startsWith(SITE)) {
    const file = fileFor(url.href.slice(SITE.length).replace(/[?#].*/, '')) || 'index.html'
    if (!existsSync(join(root, file))) problems.push(`${source}: ${link} does not exist`)
    // The interactive pages keep their state behind the "#".
    else if (url.hash && !url.hash.includes('=') && pages.has(file) && !pages.get(file).includes(`id="${decodeURIComponent(url.hash.slice(1))}"`)) problems.push(`${source}: ${link} has no such heading`)
  } else if (url.origin === new URL(SITE).origin) problems.push(`${source}: ${link} leaves the website`)
}

for (const [file, html] of pages) {
  const markup = html.replace(/<(script|style|pre|code)\b[\s\S]*?<\/\1>/g, '')
  for (const [, link] of markup.matchAll(/\s(?:href|src|srcset)="([^"]+)"/g)) checkLink(file, SITE + file, link)
}
for (const [, link] of readFileSync(join(root, 'llms.txt'), 'utf8').matchAll(/\]\(([^)]+)\)/g)) checkLink('llms.txt', SITE, link)

const descriptions = new Map()
const listed = [...readFileSync(join(root, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url)
for (const url of listed) {
  const file = fileFor(url.slice(SITE.length)) || 'index.html'
  const html = pages.get(file)
  if (!html) { problems.push(`sitemap.xml: ${file} does not exist`); continue }
  const description = text(html, /<meta name="description" content="([^"]*)"/)
  if (!text(html, /<title>([^<]*)<\/title>/)) problems.push(`${file}: no title`)
  if (!description) problems.push(`${file}: no description`)
  else if (descriptions.has(description)) problems.push(`${file}: same description as ${descriptions.get(description)}`)
  descriptions.set(description, file)
  if (text(html, /<link rel="canonical" href="([^"]*)"/) !== url) problems.push(`${file}: the canonical address is not ${url}`)
  if (/<meta name="robots" content="noindex"/.test(html)) problems.push(`${file}: in the sitemap, but not for search engines`)
  const headings = html.replace(/<script[\s\S]*?<\/script>/g, '').match(/<h1[\s>]/g)?.length ?? 0
  if (headings !== 1) problems.push(`${file}: ${headings} main headings instead of one`)
}

if (problems.length > 0) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log(`${pages.size} pages, ${listed.length} for search engines: metadata, headings and links are fine.`)

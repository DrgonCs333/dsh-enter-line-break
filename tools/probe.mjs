import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const packagesRoot = path.resolve(process.env.DSH_INSTALL_DIR, '../../@deepseek-ai')
const names = fs.readdirSync(packagesRoot)
const mode = process.argv[2] ?? 'list'
if (mode === 'list') {
  console.log(names.filter(name => /client|conversation|composer|input|keyboard/i.test(name)).join('\n'))
} else if (mode === 'ls') {
  const target = path.resolve(packagesRoot, process.argv[3])
  console.log(fs.readdirSync(target).join('\n'))
} else if (mode === 'snippet') {
  const target = path.resolve(packagesRoot, process.argv[3])
  const needle = process.argv[4]
  const radius = Number(process.argv[5] ?? 220)
  const text = fs.readFileSync(target, 'utf8')
  let from = 0
  let count = 0
  for (;;) {
    const at = text.indexOf(needle, from)
    if (at < 0 || count >= 12) break
    console.log(`${target}@${at}: ${text.slice(Math.max(0, at - radius), at + needle.length + radius)}`)
    from = at + needle.length
    count += 1
  }
  if (count === 0) console.log('(no matches)')
} else if (mode === 'resolve') {
  const target = require.resolve(process.argv[3], { paths: [process.env.DSH_INSTALL_DIR] })
  console.log(target)
} else if (mode === 'find') {
  const target = path.resolve(packagesRoot, process.argv[3])
  const pattern = new RegExp(process.argv[4], 'i')
  const limit = Number(process.argv[5] ?? 40)
  const maxBytes = 1024 * 1024
  const results = []
  function walk(dir, depth) {
    if (depth > 5 || results.length >= limit) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      } else if (/\.(?:[cm]?[jt]sx?|md)$/.test(entry.name) && fs.statSync(full).size <= maxBytes) {
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/)
        for (let index = 0; index < lines.length; index += 1) {
          if (pattern.test(lines[index])) {
            results.push(`${full}:${index + 1}: ${lines[index].trim().slice(0, 240)}`)
            if (results.length >= limit) return
          }
        }
      }
    }
  }
  walk(target, 0)
  console.log(results.join('\n'))
  if (results.length === 0) console.log('(no matches)')
}

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const target = fileURLToPath(new URL('../dataset/', import.meta.url))
const files = ['dishes.json', 'restaurants.json', 'intents.json']
if (files.every((file) => existsSync(join(target, 'twiggy_genie_v1', file)))) {
  console.log('The official Twiggy dataset is already available.')
} else {
  const url = 'https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip'
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`Dataset download returned HTTP ${response.status}.`)
  const archive = Buffer.from(await response.arrayBuffer())
  const expected = 'c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f'
  if (createHash('sha256').update(archive).digest('hex') !== expected) {
    throw new Error('The dataset checksum differs from the supplied v1 archive.')
  }
  mkdirSync(target, { recursive: true })
  const path = join(target, 'twiggy_genie_v1.zip')
  writeFileSync(path, archive)
  if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', path, '-C', target])
  else execFileSync('unzip', ['-oq', path, '-d', target])
  unlinkSync(path)
  console.log('Downloaded and verified the official Twiggy dataset.')
}

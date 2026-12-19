import { execFileSync } from 'node:child_process'
import { environment } from './environment.mjs'
import { createCursor } from '../src/provider.mjs'

const model = createCursor().languageModel('composer-2.5')
if (typeof model.requireApiKey !== 'function' || typeof model.doStream !== 'function') throw new Error('Incompatible upstream model')
for (const arm of ['baseline', 'native']) {
  const options = { ...environment(arm), encoding: 'utf8', timeout: 45_000 }
  const models = execFileSync('opencode', ['models', '--standalone'], options).split('\n').filter(s => s.startsWith('cursor/'))
  console.log(arm, models.length, 'Cursor models')
  if (!models.length) throw new Error(`No Cursor models registered for ${arm}`)
}

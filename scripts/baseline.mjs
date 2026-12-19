import { providerURL } from '../src/upstream.mjs'
import { register } from '../src/register.mjs'

export default {
  id: 'cursor-baseline',
  setup: ctx => register(ctx, providerURL),
}

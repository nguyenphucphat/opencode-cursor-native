import { serverURL } from './upstream.mjs'

// Bind both provider and model overrides to a local factory; loading a model
// must not silently download another copy of the provider from npm.
export async function register(ctx, factory) {
  const upstream = (await import(serverURL)).default
  const cleanup = await upstream.setup(ctx)
  const override = await ctx.provider.transform(editor => {
    const record = editor.get('cursor')
    if (!record) throw new Error('Cursor provider is missing')
    const setPackage = item => { item.package = `aisdk:${factory}` }
    editor.update('cursor', setPackage)
    for (const id of record.models.keys()) editor.models.update('cursor', id, setPackage)
  })
  return async () => {
    await override.dispose()
    await cleanup?.()
  }
}

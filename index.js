import {createRequire} from 'node:module'
import {join} from 'node:path'
import {installTransport} from './transport.js'
import {previewResponse} from './preview.js'

const root = process.env.DSH_INSTALL_DIR || (process.resourcesPath && join(process.resourcesPath, 'app.asar'))
const host = createRequire(root ? join(root, 'package.json') : import.meta.url)
const z = host('@deepseek-ai/schemastery')
export const Config = z.object({
  routes: z.array(z.object({provider:z.string(), model:z.string(), audio:z.boolean(), video:z.boolean()})).default([]).volatile()
})
export const inject = ['llm', 'settings', 'attachments', 'connection', 'sessions']
export function apply(ctx, config) {
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/multimodal-preview', methods:['GET'], requestBody:'buffered',
    fetch:request=>previewResponse(ctx,request),
  }), 'multimodal: session attachment preview')
  ctx.effect(() => ctx.settings.configure({auto:false}))
  const off = Object.freeze({audio:false, video:false})
  installTransport(ctx, (provider,model) => config.routes.get().find(r => r.provider === provider && r.model === model) ?? off)
}

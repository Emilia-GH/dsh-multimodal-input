const types = {ogg:'audio/ogg',wav:'audio/wav',mp3:'audio/mpeg',mp4:'video/mp4',gif:'image/gif'}
// The authenticated connection serves only a media reference already present
// in this live conversation. Never accept filesystem paths or client metadata.
export async function previewResponse(ctx,request) {
  const q = new URL(request.url).searchParams
  const missing = () => new Response(null,{status:404})
  const session = ctx.sessions.get(q.get('session'))
  if (!session || !q.get('message') || !q.get('id')) return missing()
  for (const {type,data} of session.snapshotEvents(0)) {
    if (type!=='user/message' || data.id!==q.get('message')) continue
    const ref = data.content?.find(b=>b.type==='file' && b.attachment?.attachmentId===q.get('id') && b.attachment.name===q.get('name'))?.attachment
    const ext = /^__dsh_mm1__.+\.(ogg|mp3|wav|mp4|gif)$/i.exec(ref?.name)?.[1].toLowerCase()
    if (!ext || !Number.isSafeInteger(ref.bytes) || ref.bytes<=0 || ref.bytes>32*1024*1024) return missing()
    const bytes = new Uint8Array(ref.bytes)
    let offset = 0
    try {
      for await (const chunk of ctx.attachments.readFileStream(ref,request.signal)) {
        bytes.set(chunk,offset)
        offset+=chunk.byteLength
      }
    } catch {return missing()}
    if (offset!==ref.bytes) return missing()
    return new Response(bytes,{headers:{'Content-Type':types[ext],'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"}})
  }
  return missing()
}

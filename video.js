import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'

const run=promisify(execFile)
export async function decoder(){
  if(process.platform!=='win32') return 'ffmpeg'
  const dir=join(process.env.DSH_HOME || join(homedir(),'.dsh'),'bin','ffmpeg')
  const name=(await readdir(dir).catch(()=>[])).find(n=>/^ffmpeg(?:-win-x86_64-v[\d.]+)?\.exe$/i.test(n))
  if(name) return join(dir,name)
  return 'ffmpeg'
}

export async function videoParts(data,audio,signal){
  signal?.throwIfAborted()
  const exe=await decoder()
  const cwd=await mkdtemp(join(tmpdir(),'dsh-video-'))
  try {
    await writeFile(join(cwd,'clip.mp4'),data,{encoding:'base64',signal})
    const input=['-nostdin','-hide_banner','-protocol_whitelist','file','-f','mov','-i','clip.mp4']
    const options={cwd,signal,windowsHide:true,timeout:60000,maxBuffer:256*1024}
    const {stderr}=await run(exe,[...input,'-map','0:V:0','-frames:v','1','-f','null','-'],options)
    const time=/Duration: (\d+):(\d+):([\d.]+)/.exec(stderr)
    if(!time) throw new Error('无法识别视频时长。')
    const seconds=Number(time[1])*3600+Number(time[2])*60+Number(time[3])
    if(!seconds || seconds>1200) throw new Error('请将视频剪辑为 20 分钟以内的片段。')
    const sound=audio && /Stream #0:\d+.*Audio:/.test(stderr)
    const count=Math.min(24,Math.ceil(seconds*2))
    const filter=`fps=${count}/${seconds}:round=up,scale=960:720:force_original_aspect_ratio=decrease:force_divisible_by=2`
    await run(exe,['-loglevel','error',...input,'-map','0:V:0','-vf',filter,'-frames:v',String(count),'-q:v','4','frame%03d.jpg',
      ...(sound?['-map','0:a:0','-t',String(seconds),'-ac','1','-ar','24000','-b:a','64k','sound.mp3']:[])],options)
    const frames=(await readdir(cwd)).filter(n=>/^frame\d+\.jpg$/.test(n)).sort()
    if(!frames.length) throw new Error('视频没有可读取的画面。')
    const parts=[{type:'input_text',text:`视频时长 ${seconds} 秒。以下为按时间顺序采样的 ${frames.length} 帧，可能遗漏瞬间动作。${sound?'末尾附音轨。':'未提供音轨。'}`}]
    for(const [i,name] of frames.entries()){
      const jpeg=await readFile(join(cwd,name),{encoding:'base64',signal})
      parts.push({type:'input_text',text:`约 ${(i*seconds/count).toFixed(2)} 秒`},{type:'input_image',image_url:'data:image/jpeg;base64,'+jpeg})
    }
    if(sound) parts.push({type:'input_audio',audio_url:'data:audio/mpeg;base64,'+await readFile(join(cwd,'sound.mp3'),{encoding:'base64',signal})})
    return parts
  } catch(error){
    signal?.throwIfAborted()
    if(error.code==='ENOENT') throw new Error('视频处理需要本机 FFmpeg，请检查安装。')
    if(error.cmd) throw new Error('FFmpeg 无法读取视频，请尝试较短的 H.264 MP4。')
    throw error
  } finally {await rm(cwd,{recursive:true,force:true,maxRetries:3})}
}

// A GIF is an animation, not a still image. Sampling it locally is what lets
// the model see motion; sending the raw GIF as one image only exposes frame 1.
export async function gifParts(data, signal) {
  signal?.throwIfAborted()
  const exe = await decoder()
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-gif-'))
  try {
    await writeFile(join(cwd, 'clip.gif'), data, { encoding: 'base64', signal })
    const input = ['-nostdin', '-hide_banner', '-protocol_whitelist', 'file', '-i', 'clip.gif']
    const options = { cwd, signal, windowsHide: true, timeout: 60000, maxBuffer: 256 * 1024 }
    const { stderr } = await run(exe, [...input, '-map', '0:V:0', '-frames:v', '1', '-f', 'null', '-'], options)
    const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr)
    if (!/Video: gif/.test(stderr)) throw new Error('GIF 没有可读取的画面。')
    // A still GIF has no duration. Treat it as one frame at t=0.
    const still = !time
    const seconds = still ? 0 : Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3])
    if (!still && !(seconds > 0)) throw new Error('GIF 没有可读取的动画帧。')
    if (seconds > 300) throw new Error('请将 GIF 缩短到 5 分钟以内。')
    // Prefer the real frame rate so short GIFs keep every frame. Long GIFs are
    // sampled more sparsely, capped at the same 24 frames as video.
    const declared = Number(/Video: gif.*?([\d.]+) fps/.exec(stderr)?.[1]) || 12
    const count = still ? 1 : Math.max(1, Math.min(24, Math.ceil(seconds * declared - 1e-9)))
    // Spread the selected frames across the whole clip rather than stopping
    // early: at 24/seconds, frames are evenly spaced from 0 to near the end.
    const rate = still ? 1 : count / seconds
    const filter = `fps=${rate}:round=up,scale=960:720:force_original_aspect_ratio=decrease:force_divisible_by=2`
    await run(exe, ['-loglevel', 'error', ...input, '-map', '0:V:0', '-vf', filter, '-frames:v', String(count), '-q:v', '4', 'frame%03d.jpg'], options)
    const frames = (await readdir(cwd)).filter(n => /^frame\d+\.jpg$/.test(n)).sort()
    if (!frames.length) throw new Error('GIF 没有可读取的动画帧。')
    const parts = [{ type: 'input_text', text: still
      ? 'GIF 动图（只有一帧，可能是静态图片）。以下为这一帧；未提供音轨。'
      : `GIF 动图，总时长约 ${seconds} 秒。以下为按时间顺序采样的 ${frames.length} 帧，可能遗漏瞬间动作；未提供音轨。` }]
    for (const [i, name] of frames.entries()) {
      const jpeg = await readFile(join(cwd, name), { encoding: 'base64', signal })
      parts.push({ type: 'input_text', text: `约 ${(i / rate).toFixed(2)} 秒` }, { type: 'input_image', image_url: 'data:image/jpeg;base64,' + jpeg })
    }
    return parts
  } catch (error) {
    signal?.throwIfAborted()
    if (error.code === 'ENOENT') throw new Error('GIF 处理需要本机 FFmpeg，请检查安装。')
    if (error.cmd) throw new Error('FFmpeg 无法读取 GIF，请确认文件完整且未损坏。')
    throw error
  } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 3 }) }
}

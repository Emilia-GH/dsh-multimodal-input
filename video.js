import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'

const run=promisify(execFile)
async function decoder(){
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

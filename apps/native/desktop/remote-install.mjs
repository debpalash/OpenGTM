import ssh2 from 'ssh2'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const phases = new Set(['preflight','transfer','build','health'])
const failures = {
  linux:'Choose a Linux server.', prerequisites:'Install Bash, Git, Docker Compose v2, curl and standard Linux utilities on the server.',
  docker:'The SSH user needs access to a running Docker daemon and Compose v2.',
  occupied:'The destination already contains another installation.', busy:'Another installation is running.',
  integrity:'The uploaded server package failed its integrity check.',
  different:'This directory holds a different package or HTTPS configuration. Your existing installation was preserved.',
  configure:'Server configuration failed. See ~/opengtm-desktop-server/install.log.',
  build:'Docker Compose could not start the stack. Check free ports, disk space and ~/opengtm-desktop-server/install.log.',
  health:'OpenGTM did not pass its server health check. Inspect docker compose ps in ~/opengtm-desktop-server/app.'
}
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"

export function validateInstall(input) {
  const {host,port,username,auth,secret,tls} = input
  if(typeof host !== 'string' || (!isIP(host) && !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host))) throw Error('Enter an SSH hostname or IP address.')
  if(!Number.isInteger(port) || port < 1 || port > 65535 || typeof username !== 'string' || !/^[a-z_][a-z0-9_.-]{0,63}\$?$/i.test(username)) throw Error('Check the SSH port and username.')
  if(!['password','key'].includes(auth) || typeof secret !== 'string' || secret.length > 8192 || (auth === 'password' && !secret)) throw Error('Enter SSH credentials.')
  const url = new URL(input.origin)
  if(url.protocol !== 'https:' || url.origin+'/' !== url.href || !['caddy','existing'].includes(tls) || (tls === 'caddy' && (url.port || isIP(url.hostname) || !url.hostname.includes('.')))) throw Error('Enter an HTTPS origin. Automatic HTTPS requires a domain on port 443.')
  return {host,port,username,auth,origin:url.origin,tls}
}

export async function installRemote(input,{resources,confirm,pickKey,progress,signal}) {
  const target = validateInstall(input)
  const {host,port,username,auth,origin,tls} = target
  const [script,hash] = await Promise.all([
    readFile(new URL('./install-remote.sh',import.meta.url),'utf8'),
    readFile(join(resources,'remote-server.sha256'),'utf8')
  ])
  const digest = hash.trim()
  if(!/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid server package.')
  const archive = join(resources,'remote-server.tar.gz')
  await stat(archive)
  let privateKey
  if(auth === 'key'){
    const file = await pickKey()
    if(!file) throw Error('Installation canceled.')
    const info = await stat(file)
    if(!info.isFile() || info.size > 128*1024) throw Error('Select a private key file under 128 KB.')
    privateKey = await readFile(file)
  }
  const client = new ssh2.Client()
  let declined = false
  let upload
  let readyTimer
  let deadline
  let abort
  try {
    signal.throwIfAborted()
    return await new Promise((resolve,reject) => {
      abort = () => { client.destroy(); reject(Error('Installation interrupted. Reconnect to check its status.')) }
      signal.addEventListener('abort',abort,{once:true})
      const arm = () => { clearTimeout(readyTimer); readyTimer=setTimeout(()=>{client.destroy();reject(Error('SSH connection timed out.'))},30000) }
      arm()
      client.once('error', err => reject(Error(declined ? 'Installation canceled.' : err.level === 'client-authentication' ? 'SSH authentication failed.' : 'SSH connection failed. Check the host, port, and credentials.')))
      client.once('close',()=>reject(Error('SSH connection closed. Retry to check the installation.')))
      client.once('ready',()=>{
        clearTimeout(readyTimer)
        deadline = setTimeout(abort,60*60*1000)
        const command = ['bash','-c',script.replaceAll('\r\n','\n'),'opengtm-install',origin,digest,tls].map(quote).join(' ')
        client.exec(command,(err,channel)=>{
          if(err){reject(Error('The server could not start Bash.'));return}
          let ready=false, failure, token
          channel.stderr.resume()
          createInterface({input:channel}).on('line',line=>{
            const [kind,value] = line.split(' ')
            if(kind==='OGTM_PHASE' && phases.has(value)) progress(value)
            if(kind==='OGTM_ERROR') failure=failures[value] || 'Installation failed.'
            if(kind==='OGTM_TOKEN' && /^[a-zA-Z0-9_-]{32}$/.test(value)) token=value
            if(line==='OGTM_READY') ready=true
          })
          channel.once('error',()=>reject(Error('SSH transfer failed.')))
          channel.once('close',code=>{
            if(code === 0 && ready) resolve({origin,token})
            else reject(Error(failure || 'Remote installation failed. Check that Bash is available and inspect ~/opengtm-desktop-server/install.log.'))
          })
          upload=createReadStream(archive)
          upload.once('error',()=>reject(Error('Could not read the server package.')))
          upload.pipe(channel)
        })
      })
      client.connect({host,port,username, ...(auth==='key' ? {privateKey,passphrase:input.secret || undefined} : {password:input.secret}),
        readyTimeout:0,keepaliveInterval:15000,keepaliveCountMax:4,
        hostVerifier:(key,accept)=>{
          clearTimeout(readyTimer)
          const fingerprint='SHA256:'+createHash('sha256').update(key).digest('base64').replace(/=+$/,'')
          Promise.resolve().then(()=>confirm(target,fingerprint)).then(approved=>{
            declined=!approved
            if(!signal.aborted){arm();accept(approved)}
          }).catch(()=>{declined=true;accept(false)})
        }})
    })
  } finally {
    clearTimeout(readyTimer);clearTimeout(deadline)
    if(abort)signal.removeEventListener('abort',abort)
    upload?.destroy()
    client.end()
    privateKey?.fill(0)
  }
}

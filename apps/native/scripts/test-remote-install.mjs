import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ssh2 from 'ssh2'
import { installRemote, validateInstall } from '../desktop/remote-install.mjs'

const target = {host:'127.0.0.1',username:'deploy',port:22,origin:'https://gtm.example.org',tls:'existing',auth:'key',secret:''}
test('restrict SSH destinations and public workspace origins', () => {
  for(const overrides of [{host:'-F options'},{port:0},{username:'user;id'},{origin:'https://a:b@host.test'},{origin:'http://example.org'},{origin:'https://example.org/path'}]){
    assert.throws(()=>validateInstall({...target,...overrides}))
  }
})

test('key authentication, host approval, upload and remote failure reporting', async () => {
  const resources=await mkdtemp(join(tmpdir(),'opengtm-ssh-'))
  const keys=ssh2.utils.generateKeyPairSync('ed25519')
  const hostKeys=ssh2.utils.generateKeyPairSync('ed25519')
  const bundle=randomBytes(2048)
  const keyPath=join(resources,'identity')
  const userKey=ssh2.utils.parseKey(keys.public)
  let authAttempts=0, commands=0, fail=false
  const server=new ssh2.Server({hostKeys:[hostKeys.private]},client=>{
    client.on('error',()=>{})
    client.on('authentication',ctx=>{
      authAttempts++
      if(ctx.method==='publickey' && ctx.username===target.username && ctx.key.data.equals(userKey.getPublicSSH()) &&
        (!ctx.signature || userKey.verify(ctx.blob,ctx.signature))) ctx.accept()
      else ctx.reject(['publickey'])
    }).on('ready',()=>client.on('session',accept=>accept().on('exec',(accept,_reject,info)=>{
      commands++
      assert.ok(info.command.includes(target.origin))
      const channel=accept(), chunks=[]
      channel.write('OGTM_PHASE transfer\n')
      channel.on('data',chunk=>chunks.push(chunk)).on('end',()=>{
        assert.deepEqual(Buffer.concat(chunks),bundle)
        channel.write(fail ? 'OGTM_ERROR busy\n' : 'OGTM_READY\n')
        channel.exit(fail ? 1 : 0)
        channel.end()
      })
    })))
  })
  try {
    await Promise.all([writeFile(keyPath,keys.private),writeFile(join(resources,'remote-server.tar.gz'),bundle),
      writeFile(join(resources,'remote-server.sha256'),createHash('sha256').update(bundle).digest('hex'))])
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const opts={resources,signal:new AbortController().signal,pickKey:async()=>keyPath,progress:()=>{},
      confirm:async(_server,key)=>{assert.match(key,/^SHA256:/);return true}}
    const local={...target,port:server.address().port}
    await assert.rejects(installRemote(local,{...opts,confirm:async()=>false}),/canceled/)
    assert.equal(authAttempts,0)
    assert.equal((await installRemote(local,opts)).origin,target.origin)
    fail=true
    await assert.rejects(installRemote(local,opts),/Another installation/)
    assert.equal(commands,2)
  } finally {
    server.close()
    await rm(resources,{recursive:true,force:true})
  }
})

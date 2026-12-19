import{spawn}from'node:child_process';import{randomUUID}from'node:crypto';import{constants}from'node:os';import{fileURLToPath}from'node:url';import{dirname,join}from'node:path';
const root=dirname(fileURLToPath(import.meta.url)),lock=join(root,'.control-ui-build.lock'),args=process.argv.slice(2),marker=process.env.CANVA_BUILD_INNER_TOKEN;
if(args[0]==='--canva-build-inner'&&args.length===2&&marker===args[1]&&/^[a-f0-9-]{36}$/.test(marker)){if(process.env.CANVA_BUILD_TEST_HOOKS==='1'&&process.env.CANVA_BUILD_TEST_FAIL==='1'){console.error('injected inner build failure');process.exitCode=42}else{const{runBuild}=await import('./scripts/build-inner.mjs');await runBuild()}}
else if(args.length){console.error('Invalid build invocation');process.exitCode=2}
else{
 const token=randomUUID(),env={...process.env,CANVA_BUILD_INNER_TOKEN:token},flock=process.env.CANVA_FLOCK_PATH||'/usr/bin/flock';let spawnFailed=false,childExited=false,forwardedSignal=null;
 const child=spawn(flock,['--nonblock','--no-fork','--conflict-exit-code','75',lock,process.execPath,fileURLToPath(import.meta.url),'--canva-build-inner',token],{cwd:root,env,stdio:'inherit'});
 for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>{if(forwardedSignal||childExited)return;forwardedSignal=signal;try{child.kill(signal)}catch{}});
 child.once('error',error=>{spawnFailed=true;console.error(error.code==='ENOENT'?`Cannot build safely: ${flock} is unavailable.`:`Cannot start flock safely: ${error.message}`);process.exitCode=2});
 child.once('exit',(code,signal)=>{childExited=true;if(spawnFailed)return;if(forwardedSignal){process.exitCode=128+(constants.signals[forwardedSignal]||1)}else if(signal){process.exitCode=128+(constants.signals[signal]||1)}else if(code===75){console.error(`Build is already active (kernel lock: ${lock}); wait for it to finish, then retry.`);process.exitCode=75}else if(code!==null)process.exitCode=code});
}

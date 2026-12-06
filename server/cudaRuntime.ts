import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';

const exec=promisify(execFile);
export async function cudaRuntimeDirectories(env:NodeJS.ProcessEnv=process.env){
  if(process.platform!=='win32')return [];
  let root=env.CUDA_PATH;
  if(!root){
    // Desktop processes can predate CUDA installation and lack the machine environment update.
    try{
      const {stdout}=await exec('reg.exe',['query','HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment','/v','CUDA_PATH'],{windowsHide:true,timeout:5000});
      root=/^\s*CUDA_PATH\s+REG_SZ\s+(.+?)\s*$/mi.exec(stdout)?.[1];
    }catch{return [];}
  }
  return root?[path.join(root,'bin',process.arch),path.join(root,'bin')]:[];
}

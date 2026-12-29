/** Download/verify/extract Next standalone tarball. Files/dirs only; fail closed. */
import {createHash} from "node:crypto"; import * as fs from "node:fs/promises"; import * as path from "node:path"; import {gunzipSync} from "node:zlib";
export interface PrebuiltTarball{url:string;sha256:string;sizeBytes:number;commitSha?:string;nodeMajor?:number;arch?:string}
export function validateTarballInput(t:any):PrebuiltTarball{
 if(!t||typeof t.url!=="string"||!/^https:\/\//.test(t.url))throw new Error("prebuilt tarball url must be https");
 if(!/^[0-9a-f]{64}$/.test(String(t.sha256||"")))throw new Error("prebuilt tarball sha256 invalid");
 const sizeBytes=Number(t.sizeBytes); if(!Number.isInteger(sizeBytes)||sizeBytes<1||sizeBytes>512*1024*1024)throw new Error("prebuilt tarball size invalid");
 const nodeMajor=t.nodeMajor===undefined?22:Number(t.nodeMajor); if(![18,20,22,24].includes(nodeMajor))throw new Error("nodeMajor invalid");
 const arch=t.arch||"amd64"; if(!["amd64","arm64"].includes(arch))throw new Error("arch invalid");
 return{url:t.url,sha256:t.sha256,sizeBytes,commitSha:t.commitSha,nodeMajor,arch}}
const str=(b:Buffer,o:number,n:number)=>b.subarray(o,o+n).toString("utf8").replace(/\0.*$/s,"").trim();
const oct=(b:Buffer,o:number,n:number)=>{const s=str(b,o,n);return s?parseInt(s,8):0};
export async function extractStandaloneTarball(gz:Buffer,dest:string,opts:{maxFiles?:number;maxUncompressed?:number}={}){
 const maxFiles=opts.maxFiles??50000,maxUncompressed=opts.maxUncompressed??2*1024*1024*1024;
 let tar:Buffer; try{tar=gunzipSync(gz,{maxOutputLength:maxUncompressed} as any)}catch{throw new Error("tarball gunzip failed or uncompressed size cap exceeded")}
 await fs.mkdir(dest,{recursive:true}); const root=path.resolve(dest); let files=0,total=0; const seen=new Set<string>();
 for(let off=0;off+512<=tar.length;){
  const h=tar.subarray(off,off+512); if(h.every(x=>x===0))break;
  const name=str(h,0,100),prefix=str(h,345,155),full=prefix?`${prefix}/${name}`:name,size=oct(h,124,12),type=String.fromCharCode(h[156]||48);
  off+=512; if(!Number.isFinite(size)||size<0||off+size>tar.length)throw new Error("tarball truncated entry");
  const data=tar.subarray(off,off+size); off+=Math.ceil(size/512)*512;
  if(!full||full.startsWith("/")||full.includes("\\")||full.split("/").includes(".."))throw new Error(`tarball traversal entry rejected: ${full}`);
  if(type==="1"||type==="2")throw new Error(`tarball link entry rejected: ${full}`);
  if(type!=="0"&&type!=="\0"&&type!=="5")throw new Error(`tarball special entry rejected: ${full} type ${type}`);
  const target=path.resolve(root,full); if(target!==root&&!target.startsWith(root+path.sep))throw new Error("tarball escapes destination");
  if(type==="5"){await fs.mkdir(target,{recursive:true});continue}
  files++; total+=size; if(files>maxFiles||total>maxUncompressed)throw new Error("tarball file/uncompressed cap exceeded");
  await fs.mkdir(path.dirname(target),{recursive:true}); await fs.writeFile(target,data,{mode:0o644}); seen.add(full.replace(/^\.\//,""));
 }
 for(const req of ["server.js",".next/static","public"]) if(![...seen].some(p=>p===req||p.startsWith(req+"/")))throw new Error(`standalone tarball missing ${req}`);
 return{files,totalBytes:total}}
export async function downloadAndExtract(t:PrebuiltTarball,dest:string,log:(s:string)=>void){
 const v=validateTarballInput(t); const res=await fetch(v.url,{signal:AbortSignal.timeout(10*60_000)});
 if(!res.ok||!res.body)throw new Error(`tarball download failed HTTP ${res.status}`);
 const chunks:Buffer[]=[];let n=0; for await(const c of res.body as any){const b=Buffer.from(c);n+=b.length;if(n>v.sizeBytes)throw new Error("tarball exceeds declared size");chunks.push(b)}
 const buf=Buffer.concat(chunks); if(buf.length!==v.sizeBytes)throw new Error("tarball size mismatch");
 const digest=createHash("sha256").update(buf).digest("hex"); if(digest!==v.sha256)throw new Error("tarball sha256 mismatch");
 log(`[tarball] verified sha256=${digest} bytes=${buf.length} commit=${v.commitSha||"unknown"}`);
 return extractStandaloneTarball(buf,dest)}

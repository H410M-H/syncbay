import assert from "node:assert"; import {gzipSync} from "node:zlib"; import * as fs from "node:fs/promises"; import * as os from "node:os"; import * as path from "node:path";
import {extractStandaloneTarball,validateTarballInput} from "../src/prebuilt-tarball.ts";
function tar(entries:{name:string;type?:string;data?:string;link?:string}[]){const blocks:Buffer[]=[];for(const e of entries){const h=Buffer.alloc(512);h.write(e.name,0,100);h.write("0000644\0",100,8);const data=Buffer.from(e.data||"");h.write(data.length.toString(8).padStart(11,"0")+"\0",124,12);h.write("00000000000\0",136,12);h[156]=(e.type||"0").charCodeAt(0);if(e.link)h.write(e.link,157,100);h.write("ustar\0",257,6);blocks.push(h);if(data.length){blocks.push(data);const pad=(512-data.length%512)%512;if(pad)blocks.push(Buffer.alloc(pad))}}blocks.push(Buffer.alloc(1024));return gzipSync(Buffer.concat(blocks))}
const good=tar([{name:"server.js",data:"x"},{name:".next/static/a.js",data:"y"},{name:"public/a.txt",data:"z"}]);
const dir=await fs.mkdtemp(path.join(os.tmpdir(),"sb-tar-")); const r=await extractStandaloneTarball(good,dir); assert.equal(r.files,3);
await assert.rejects(()=>extractStandaloneTarball(tar([{name:"../evil",data:"x"}]),dir),/traversal/);
await assert.rejects(()=>extractStandaloneTarball(tar([{name:"server.js",type:"2",link:"/etc/passwd"}]),dir),/link/);
await assert.rejects(()=>extractStandaloneTarball(tar([{name:"server.js",type:"3"}]),dir),/special/);
await assert.rejects(()=>extractStandaloneTarball(tar([{name:"server.js",data:"x"}]),dir),/missing/);
assert.throws(()=>validateTarballInput({url:"http://x",sha256:"a".repeat(64),sizeBytes:1}),/https/);
// Large entry spanning many stream chunks extracts byte-exact (streaming reader),
// and the daemon path must never buffer the whole artifact again: buffering a
// 55 MiB gzip + 152 MiB tar OOM-killed the 192 MiB-capped runner mid-deploy.
const big="a".repeat(8*1024*1024)+"tail";
const bigDir=await fs.mkdtemp(path.join(os.tmpdir(),"sb-tar-big-"));
const rb=await extractStandaloneTarball(tar([{name:"server.js",data:big},{name:".next/static/a.js",data:"y"},{name:"public/a.txt",data:"z"}]),bigDir);
assert.equal(rb.totalBytes,big.length+2);
assert.equal(await fs.readFile(path.join(bigDir,"server.js"),"utf8"),big);
const src=await fs.readFile(new URL("../src/prebuilt-tarball.ts",import.meta.url),"utf8");
assert.ok(!/gunzipSync\s*\(/.test(src),"no whole-tar gunzipSync call in daemon");
assert.ok(!src.includes("Buffer.concat(chunks)"),"no whole-download buffering in daemon");
console.log("prebuilt-tarball ok");

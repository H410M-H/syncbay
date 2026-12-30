/** Prebuilt standalone tarball ingress: presigned PUT/GET, exact key, checksum-bound. */
import { randomBytes } from "node:crypto";
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { browserUploadPresignOptions, ensureBrowserUploadCors, r2BrowserUploadClientConfig, resolvePlatformBucket } from "@/lib/storage/r2-browser-cors";
const platformBucket=resolvePlatformBucket(); const BUCKET=platformBucket.bucket;
const ID_RE=/^[A-Za-z0-9_-]+$/, SHA_RE=/^[0-9a-f]{64}$/;
export interface TarballMeta{sizeBytes:number;checksumSha256:string;commitSha:string;nodeMajor:number;arch:string}
export function tarballMaxBytes(env:NodeJS.ProcessEnv=process.env){const n=Number(env.PREBUILT_TARBALL_MAX_BYTES);return Number.isFinite(n)&&n>0?Math.floor(n):512*1024*1024}
export function validateTarballMeta(i:any,max=tarballMaxBytes()):TarballMeta{
 const sizeBytes=Number(i?.sizeBytes); if(!Number.isInteger(sizeBytes)||sizeBytes<1)throw new Error("sizeBytes must be a positive integer");
 if(sizeBytes>max)throw new Error(`Tarball too large: ${sizeBytes} exceeds ${max}-byte limit`);
 const checksumSha256=String(i?.checksumSha256||"").trim().toLowerCase(); if(!SHA_RE.test(checksumSha256))throw new Error("checksumSha256 must be 64 hex");
 const commitSha=String(i?.commitSha||"").trim().toLowerCase(); if(!/^[0-9a-f]{7,64}$/.test(commitSha))throw new Error("commitSha must be hex");
 const nodeMajor=Number(i?.nodeMajor); if(![18,20,22,24].includes(nodeMajor))throw new Error("nodeMajor must be 18, 20, 22 or 24");
 const arch=String(i?.arch||""); if(!["amd64","arm64"].includes(arch))throw new Error("arch must be amd64 or arm64");
 return{sizeBytes,checksumSha256,commitSha,nodeMajor,arch};}
export function tarballKey(serviceId:string,now=Date.now(),rand=randomBytes(16).toString("hex")){if(!ID_RE.test(serviceId))throw new Error("Invalid service id");if(!/^[0-9a-f]{32}$/.test(rand))throw new Error("Invalid entropy");return `artifacts/${serviceId}/prebuilt-${now}-${rand}.tar.gz`}
export function isTarballKey(k:string,serviceId:string){return ID_RE.test(serviceId)&&new RegExp(`^artifacts/${serviceId}/prebuilt-\\d+-[0-9a-f]{32}\\.tar\\.gz$`).test(k)}
function client(){const e=process.env.R2_ENDPOINT,a=process.env.R2_ACCESS_KEY_ID,s=process.env.R2_SECRET_ACCESS_KEY;return e&&a&&s&&BUCKET?new S3Client(r2BrowserUploadClientConfig(e,{accessKeyId:a,secretAccessKey:s},BUCKET)):null}
const b64=(h:string)=>Buffer.from(h,"hex").toString("base64");
export async function createTarballUpload(serviceId:string,raw:any){
 const c=client(); if(!c)return{ok:false as const,error:platformBucket.error||"R2 artifact storage not configured"};
 let m:TarballMeta; try{m=validateTarballMeta(raw)}catch(e:any){return{ok:false as const,error:e.message}}
 try{await ensureBrowserUploadCors(c,BUCKET)}catch(e:any){return{ok:false as const,error:e.message}}
 const key=tarballKey(serviceId),exp=900;
 const requiredHeaders={"content-type":"application/gzip","content-length":String(m.sizeBytes),"x-amz-checksum-sha256":b64(m.checksumSha256),"x-amz-meta-sha256":m.checksumSha256,"x-amz-meta-commit":m.commitSha,"x-amz-meta-node":String(m.nodeMajor),"x-amz-meta-arch":m.arch,"x-amz-meta-prebuilt-tarball":"1"};
 const uploadUrl=await getSignedUrl(c,new PutObjectCommand({Bucket:BUCKET,Key:key,ContentType:"application/gzip",ContentLength:m.sizeBytes,ChecksumSHA256:b64(m.checksumSha256),Metadata:{sha256:m.checksumSha256,commit:m.commitSha,node:String(m.nodeMajor),arch:m.arch,"prebuilt-tarball":"1"}}),browserUploadPresignOptions(exp,requiredHeaders));
 return{ok:true as const,upload:{uploadUrl,artifactKey:key,serviceId,...m,expiresAt:new Date(Date.now()+exp*1000).toISOString(),expiresInSeconds:exp,method:"PUT" as const,requiredHeaders}}}
export async function presignTarballDownload(serviceId:string,key:string,m:TarballMeta){
 if(!isTarballKey(key,serviceId))throw new Error("Invalid tarball key");
 const c=client(); if(!c)throw new Error(platformBucket.error||"R2 artifact storage not configured");
 const head=await c.send(new HeadObjectCommand({Bucket:BUCKET,Key:key,ChecksumMode:"ENABLED"}));
 if(head.ContentLength!==m.sizeBytes||head.ChecksumSHA256!==b64(m.checksumSha256)||head.Metadata?.sha256!==m.checksumSha256||head.Metadata?.["prebuilt-tarball"]!=="1")throw new Error("Tarball object does not match declared size/checksum");
 return getSignedUrl(c,new GetObjectCommand({Bucket:BUCKET,Key:key}),{expiresIn:900})}
export async function deleteTarballObject(serviceId:string,key:string){if(!isTarballKey(key,serviceId))return{ok:false,error:"Refusing non-tarball key"};const c=client();if(!c)return{ok:false,error:"not configured"};try{await c.send(new DeleteObjectCommand({Bucket:BUCKET,Key:key}));return{ok:true}}catch(e:any){return{ok:false,error:e?.name||"delete failed"}}}

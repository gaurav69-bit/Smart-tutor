// Private S3-compatible adapter using an injected AWS SDK v3 client and presigner.
// No credential defaults, public ACLs or bucket creation. Provider must enforce
// private access, exact-origin CORS and staging lifecycle expiry.
const fail=()=>Object.assign(new Error('Object storage unavailable'),{code:'SERVICE_UNAVAILABLE'});
export function createPrivateResourceStorage({client,bucket,commands,presign}={}){
 if(!client?.send||typeof bucket!=='string'||!bucket.trim()||typeof presign!=='function'||!['PutObjectCommand','GetObjectCommand','DeleteObjectCommand'].every(k=>typeof commands?.[k]==='function'))throw fail();
 const key=(k,prefix)=>{if(typeof k!=='string'||!new RegExp('^'+prefix+'/[a-f0-9-]{36}\\.pdf$').test(k))throw fail();return k;};
 const checksum=h=>{if(typeof h!=='string'||!/^[a-f0-9]{64}$/.test(h))throw fail();return Buffer.from(h,'hex').toString('base64');};
 const cmd=(name,args)=>new commands[name]({Bucket:bucket,...args});
 return {
 async signPut({key:k,byteLength,sha256,mime,expiresIn}){
  if(mime!=='application/pdf'||!Number.isSafeInteger(byteLength)||byteLength<=3*1024*1024||byteLength>20*1024*1024||!Number.isInteger(expiresIn)||expiresIn<1||expiresIn>300)throw fail();
  const hash=checksum(sha256);
  const url=await presign(client,cmd('PutObjectCommand',{Key:key(k,'staging'),ContentType:mime,ContentLength:byteLength,ChecksumSHA256:hash}),{expiresIn,unhoistableHeaders:new Set(['x-amz-checksum-sha256']),signableHeaders:new Set(['content-type','content-length'])});
  return {url,headers:{'Content-Type':mime,'x-amz-checksum-sha256':hash}};
 },
 async readBounded({key:k,maxBytes}){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>20*1024*1024)throw fail();
  const result=await client.send(cmd('GetObjectCommand',{Key:key(k,'staging')}));
  const stream=result.Body;
  try{
   if(!Number.isSafeInteger(result.ContentLength)||result.ContentLength<1||result.ContentLength>maxBytes||!stream?.[Symbol.asyncIterator])throw fail();
   let n=0;const chunks=[];
   for await(const chunk of stream){const b=Buffer.from(chunk);n+=b.length;if(n>maxBytes)throw fail();chunks.push(b);}
   if(n!==result.ContentLength)throw fail();return Buffer.concat(chunks,n);
  }finally{stream?.destroy?.();}
 },
 async putPrivate({key:k,data,mime,sha256}){
  if(!Buffer.isBuffer(data)||data.length>20*1024*1024||mime!=='application/pdf')throw fail();
  await client.send(cmd('PutObjectCommand',{Key:key(k,'private'),Body:data,ContentLength:data.length,ContentType:mime,ChecksumSHA256:checksum(sha256),ContentDisposition:'attachment',IfNoneMatch:'*'}));
 },
 async signGet({key:k,expiresIn,disposition,mime}){
  if(expiresIn!==60||disposition!=='attachment'||mime!=='application/pdf')throw fail();
  return presign(client,cmd('GetObjectCommand',{Key:key(k,'private'),ResponseContentDisposition:'attachment',ResponseContentType:mime,ResponseCacheControl:'private, no-store'}),{expiresIn});
 },
 async remove({key:k}){await client.send(cmd('DeleteObjectCommand',{Key:key(k,'staging')}));}
 };
}

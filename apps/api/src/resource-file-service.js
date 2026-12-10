import {createHash,randomUUID} from 'node:crypto';
import {inspectStaticPdf} from './pdf-inspector.js';
import {sanitizeProfilePhoto} from './profile-photo-service.js';
import {mayReadResourceFile} from './resource-entitlement.js';
const SMALL=3*1024*1024,LARGE=20*1024*1024;
const fail=(code,message)=>Object.assign(new Error(message),{code});
const digest=b=>createHash('sha256').update(b).digest('hex');
const validHash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const validId=n=>Number.isSafeInteger(n)&&n>0;
export async function validateResourceBytes(bytes,mime,{limit=SMALL,inspectPdf}={}){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>limit)throw fail('INVALID_FILE','Invalid file size');
 if(mime==='application/pdf'){
  // Envelope checks are NOT a PDF parser or malware scanner. Require an
  // explicitly configured structural/content validator; fail closed without it.
  if(!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\n|\r)/.test(bytes.subarray(0,16).toString('latin1'))||
     !/%%EOF[\x09\x0a\x0c\x0d\x20]*$/.test(bytes.subarray(-1024).toString('latin1')))
   throw fail('INVALID_FILE','Invalid PDF envelope');
  if(typeof inspectPdf!=='function')throw fail('SERVICE_UNAVAILABLE','PDF validation unavailable');
  if(await inspectPdf(bytes)!==true)throw fail('INVALID_FILE','PDF validation rejected');
  return {data:bytes,mime};
 }
 if(!['image/png','image/jpeg','image/webp'].includes(mime)||limit!==SMALL)throw fail('INVALID_FILE','Unsupported file type');
 try{return await sanitizeProfilePhoto(bytes,mime);}catch{throw fail('INVALID_FILE','Invalid still image');}
}
export async function verifyResourceFileReady(trx,r){
 const f=await trx('resource_files').where({resource_id:r.id}).forUpdate().first();
 return Boolean(f&&((r.type==='pdf'&&f.mime_type==='application/pdf')||(r.type==='image'&&f.mime_type==='image/webp'))&&validHash(f.sha256)&&
   ((f.storage_kind==='database'&&Buffer.isBuffer(f.file_data)&&f.file_data.length===Number(f.byte_length)&&digest(f.file_data)===f.sha256)||
   (f.storage_kind==='object'&&r.type==='pdf'&&typeof f.object_key==='string'&&Number(f.byte_length)>SMALL&&Number(f.byte_length)<=LARGE)));
}
export function createResourceFileService(db,{authenticateUser,authenticateAdmin,inspectPdf=inspectStaticPdf,storage,clock=Date.now}={}){
 async function actor(trx,ctx){
  const a=await authenticateAdmin?.(trx,ctx,{recent:false});if(validId(a?.id))return {id:a.id,role:'admin'};
  const u=await authenticateUser?.(trx,ctx);if(!validId(u?.id))throw fail('FORBIDDEN','Authentication required');
  const r=await trx('users').where({id:u.id}).forUpdate().first();
  if(!r||!['student','tutor'].includes(r.role)||r.approval_status!=='approved'||!r.email_verified_at)throw fail('FORBIDDEN','Access denied');
  return {id:u.id,role:r.role};
 }
 async function resource(trx,id){if(!validId(id))throw fail('VALIDATION_ERROR','Invalid resource');const r=await trx('learning_resources').where({id}).forUpdate().first();if(!r||r.status==='deleted')throw fail('NOT_FOUND','Resource not found');return r;}
 async function draft(trx,ctx,id,v){const a=await actor(trx,ctx),r=await resource(trx,id);
  if(a.role!=='tutor'||a.id!==Number(r.tutor_id))throw fail('NOT_FOUND','Resource not found');
  if(r.status!=='draft'||!Number.isSafeInteger(v)||v!==Number(r.version))throw fail('CONFLICT','Draft changed');
  if(await trx('resource_files').where({resource_id:id}).forUpdate().first())throw fail('CONFLICT','File already attached; create a new draft');
  return {a,r};
 }
 async function attach(trx,r,f){
  await trx('resource_files').insert({resource_id:r.id,...f,created_ms:clock()});
  await trx('learning_resources').where({id:r.id}).update({version:Number(r.version)+1,updated_ms:clock()});
  await trx('resource_upload_intents').where({resource_id:r.id,status:'pending'}).update({status:'superseded'});
  return {id:r.id,version:Number(r.version)+1,byte_length:f.byte_length,mime_type:f.mime_type};
 }
 function provider(){if(!storage||!['signPut','readBounded','putPrivate','signGet','remove'].every(k=>typeof storage[k]==='function'))throw fail('SERVICE_UNAVAILABLE','Private object storage unavailable');return storage;}
 return {
 async upload(ctx,id,version,bytes,mime){
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>SMALL||!validId(version))throw fail('INVALID_FILE','Invalid file or version');
  const fingerprint=digest(Buffer.concat([Buffer.from(String(mime)+'\0'),bytes]));
  async function replay(trx){
   const a=await actor(trx,ctx),r=await resource(trx,id);
   if(a.role!=='tutor'||a.id!==Number(r.tutor_id))throw fail('NOT_FOUND','Resource not found');
   const receipt=await trx('resource_upload_intents').where({resource_id:id,owner_id:a.id,resource_version:version,status:'small_completed'}).forUpdate().first();
   if(!receipt)return null;
   if(receipt.sha256!==fingerprint||Number(receipt.byte_length)!==bytes.length)throw fail('CONFLICT','Upload content changed');
   const file=await trx('resource_files').where({resource_id:id,storage_kind:'database'}).forUpdate().first();
   if(!file)throw fail('CONFLICT','Upload receipt unavailable');
   return {id:r.id,version:version+1,byte_length:Number(file.byte_length),mime_type:file.mime_type};
  }
  const prior=await db.transaction(async trx=>{const result=await replay(trx);if(!result)await draft(trx,ctx,id,version);return result;});
  if(prior)return prior;
  const file=await validateResourceBytes(bytes,mime,{inspectPdf});
  return db.transaction(async trx=>{
   const prior=await replay(trx);if(prior)return prior;
   const {r,a}=await draft(trx,ctx,id,version);
   if((r.type==='pdf')!==(file.mime==='application/pdf'))throw fail('INVALID_FILE','Resource type mismatch');
   const result=await attach(trx,r,{storage_kind:'database',file_data:file.data,mime_type:file.mime,sha256:digest(file.data),byte_length:file.data.length});
   const receiptId=randomUUID();
   await trx('resource_upload_intents').insert({id:receiptId,resource_id:id,owner_id:a.id,resource_version:version,byte_length:bytes.length,sha256:fingerprint,staging_key:'receipt/'+receiptId,status:'small_completed',expires_ms:clock()});
   return result;
  });
 },
 async beginPdf(ctx,id,version,input){
  const p=provider();if(typeof inspectPdf!=='function')throw fail('SERVICE_UNAVAILABLE','PDF validation unavailable');
  if(!Number.isSafeInteger(input?.byte_length)||input.byte_length<=SMALL||input.byte_length>LARGE||!validHash(input.sha256))throw fail('INVALID_FILE','Invalid PDF size or checksum');
  const intent=await db.transaction(async trx=>{
   const {a,r}=await draft(trx,ctx,id,version);if(r.type!=='pdf')throw fail('INVALID_FILE','PDF draft required');
   const pending=await trx('resource_upload_intents').where({resource_id:id,status:'pending'}).forUpdate();
   const active=pending.find(x=>Number(x.expires_ms)>clock());
   if(active){if(Number(active.owner_id)!==a.id||Number(active.resource_version)!==version||Number(active.byte_length)!==input.byte_length||active.sha256!==input.sha256)throw fail('CONFLICT','Different upload already pending');return active;}
   if(await trx('resource_upload_intents').where({resource_id:id,status:'validating'}).where('expires_ms','>',clock()).forUpdate().first())throw fail('CONFLICT','Upload validation pending');
   await trx('resource_upload_intents').where({resource_id:id,status:'pending'}).update({status:'expired'});
   const key=randomUUID(),i={id:key,resource_id:id,owner_id:a.id,resource_version:version,byte_length:input.byte_length,sha256:input.sha256,staging_key:'staging/'+key+'.pdf',status:'pending',expires_ms:clock()+300000};
   await trx('resource_upload_intents').insert(i);return i;
  });
  try{const remaining=Math.min(300,Math.floor((Number(intent.expires_ms)-clock())/1000));if(remaining<1)throw fail('CONFLICT','Upload expired');const signed=await p.signPut({key:intent.staging_key,byteLength:Number(intent.byte_length),sha256:intent.sha256,mime:'application/pdf',expiresIn:remaining});
   return {intent_id:intent.id,expires_at:new Date(intent.expires_ms).toISOString(),...signed};
  }catch(e){if(e?.code==='CONFLICT')throw e;throw fail('SERVICE_UNAVAILABLE','Signing unavailable; retry same upload');}
 },
 async finishPdf(ctx,id,version,intentId){
  if(typeof intentId!=='string'||!/^[a-f0-9-]{36}$/.test(intentId))throw fail('VALIDATION_ERROR','Invalid intent');
  // Recover the original committed receipt, even after publication or expiry.
  // Only the original authenticated owner and original version may replay it.
  const i=await db.transaction(async trx=>{
   const a=await actor(trx,ctx),r=await resource(trx,id);
   if(a.role!=='tutor'||a.id!==Number(r.tutor_id))throw fail('NOT_FOUND','Resource not found');
   const receipt=await trx('resource_upload_intents').where({id:intentId,resource_id:id,owner_id:a.id,resource_version:version,status:'completed'}).forUpdate().first();
   if(receipt){const file=await trx('resource_files').where({resource_id:id,storage_kind:'object',sha256:receipt.sha256}).forUpdate().first();if(!file||Number(file.byte_length)!==Number(receipt.byte_length))throw fail('CONFLICT','Upload receipt unavailable');return {receipt:{id:r.id,version:Number(receipt.resource_version)+1,byte_length:Number(file.byte_length),mime_type:file.mime_type}};}
   provider();
   await draft(trx,ctx,id,version);
   const i=await trx('resource_upload_intents').where({id:intentId,resource_id:id,owner_id:a.id,resource_version:version,status:'pending'}).forUpdate().first();
   if(!i||Number(i.expires_ms)<=clock()||r.type!=='pdf')throw fail('CONFLICT','Upload intent unavailable');
   await trx('resource_upload_intents').where({id:intentId}).update({status:'validating'});return i;
  });
  if(i.receipt)return i.receipt;
  const p=provider();
  // Fresh final key never exposed as a writable URL. Copy verified bytes,
  // not an untrusted mutable staging object, to defeat post-check replacement.
  const finalKey='private/'+randomUUID()+'.pdf';
  try{
   const bytes=await p.readBounded({key:i.staging_key,maxBytes:LARGE});
   if(!Buffer.isBuffer(bytes)||bytes.length!==Number(i.byte_length)||digest(bytes)!==i.sha256)throw fail('INVALID_FILE','Upload checksum or size mismatch');
   await validateResourceBytes(bytes,'application/pdf',{limit:LARGE,inspectPdf});
   await p.putPrivate({key:finalKey,data:bytes,mime:'application/pdf',sha256:i.sha256});
   const result=await db.transaction(async trx=>{
    const {r}=await draft(trx,ctx,id,version);
    const current=await trx('resource_upload_intents').where({id:intentId,status:'validating'}).forUpdate().first();
    if(!current||Number(current.expires_ms)<=clock())throw fail('CONFLICT','Upload expired');
    const result=await attach(trx,r,{storage_kind:'object',object_key:finalKey,mime_type:'application/pdf',sha256:i.sha256,byte_length:bytes.length});
    await trx('resource_upload_intents').where({id:intentId}).update({status:'completed'});return result;
   });
   try{await p.remove({key:i.staging_key});}catch{/* staging lifecycle expiry required */}
   return result;
  }catch(e){
   // An ambiguous commit must not cause deletion of an attached object.
   // Leave potential final orphan for coordinator-owned reconciliation.
   try{await db('resource_upload_intents').where({id:intentId,status:'validating'}).update({status:'failed'});}catch{}
   throw e;
  }
 },
 async download(ctx,id){
  const f=await db.transaction(async trx=>{
   const a=await actor(trx,ctx),r=await resource(trx,id);
   if(!await mayReadResourceFile(trx,a,r))throw fail('NOT_FOUND','Resource not found');
   if(a.role!=='admin'&&!(a.role==='tutor'&&a.id===Number(r.tutor_id))){
    if(r.status!=='published'||!await trx('users').where({id:r.tutor_id,role:'tutor',approval_status:'approved'}).whereNotNull('email_verified_at').first('id'))throw fail('NOT_FOUND','Resource not found');
   }
   if(!await verifyResourceFileReady(trx,r))throw fail('NOT_FOUND','File unavailable');
   return trx('resource_files').where({resource_id:id}).first();
  });
  if(f.storage_kind==='database')return {data:f.file_data,mime:f.mime_type,disposition:'attachment'};
  return {url:await provider().signGet({key:f.object_key,expiresIn:60,disposition:'attachment',mime:f.mime_type}),expires_in:60};
 }
 };
}

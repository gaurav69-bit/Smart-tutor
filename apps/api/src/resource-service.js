// ST-116: resource metadata, role checks and publication history. File service
// must supply an in-transaction readiness check before publication is enabled.
const fail=(code,message)=>Object.assign(new Error(message),{code});
const id=x=>{if(!Number.isSafeInteger(x)||x<1)throw fail('VALIDATION_ERROR','Invalid identifier');return x;};
const text=(x,max)=>{if(typeof x!=='string'||!x.trim()||x.length>max)throw fail('VALIDATION_ERROR','Invalid text');return x.trim();};
const enumValue=(x,values)=>{if(!values.includes(x))throw fail('VALIDATION_ERROR','Invalid option');return x;};
const types=['pdf','image'],levels=['beginner','intermediate','advanced'];
const fields=x=>({title:text(x?.title,200),description:text(x?.description,5000),subject_id:id(x?.subject_id),difficulty:enumValue(x?.difficulty,levels),type:enumValue(x?.type,types)});
const projection=['learning_resources.id','learning_resources.tutor_id','learning_resources.subject_id','learning_resources.title','learning_resources.description','learning_resources.difficulty','learning_resources.type','learning_resources.status','learning_resources.version','learning_resources.published_ms'];
export function createResourceService(db,{authenticateUser,authenticateAdmin,verifyFileReady,clock=Date.now}={}){
 async function actor(trx,ctx,{recent=false}={}){
  const a=await authenticateAdmin?.(trx,ctx,{recent});
  if(a?.id){if(recent&&!a.recent)throw fail('FORBIDDEN','Recent authentication required');return {id:id(a.id),role:'admin'};}
  const u=await authenticateUser?.(trx,ctx);
  if(!u?.id)throw fail('FORBIDDEN','Authentication required');
  const row=await trx('users').where({id:u.id}).forUpdate().first();
  if(!row||!['student','tutor'].includes(row.role)||row.approval_status!=='approved'||!row.email_verified_at)throw fail('FORBIDDEN','Access denied');
  return {id:id(row.id),role:row.role};
 }
 async function row(trx,key){const r=await trx('learning_resources').where({id:id(key)}).forUpdate().first();if(!r||r.status==='deleted')throw fail('NOT_FOUND','Resource not found');return r;}
 async function subject(trx,tutor,subject){if(!await trx('profile_subjects').where({user_id:tutor,subject_id:subject}).forUpdate().first())throw fail('VALIDATION_ERROR','Subject not assigned to tutor');}
 function owner(a,r){if(a.role!=='tutor'||Number(r.tutor_id)!==a.id)throw fail('NOT_FOUND','Resource not found');}
 function canEdit(a,r){if(r.status==='published'){if(a.role!=='admin')throw fail('FORBIDDEN','Only administrators edit published resources');}else if(a.role!=='admin')owner(a,r);}
 async function event(trx,r,a,action,details={}){await trx('resource_events').insert({resource_id:r,actor_id:a,action,details:JSON.stringify(details),created_ms:clock()});}
 function version(r,v){if(!Number.isSafeInteger(v)||v!==Number(r.version))throw fail('CONFLICT','Resource changed');}
 async function readable(trx,a,r){
  if(a.role==='admin'||(a.role==='tutor'&&Number(r.tutor_id)===a.id))return;
  if(r.status!=='published'||!await trx('users').where({id:r.tutor_id,role:'tutor',approval_status:'approved'}).whereNotNull('email_verified_at').first('id'))throw fail('NOT_FOUND','Resource not found');
 }
 return {
 async createDraft(ctx,input){const data=fields(input);return db.transaction(async trx=>{
  const a=await actor(trx,ctx);if(a.role!=='tutor')throw fail('FORBIDDEN','Tutor required');
  await subject(trx,a.id,data.subject_id);
  const [key]=await trx('learning_resources').insert({...data,tutor_id:a.id,status:'draft',version:1,created_ms:clock(),updated_ms:clock()});
  await event(trx,key,a.id,'created');return row(trx,key);
 });},
 async update(ctx,key,input){const data=fields(input);return db.transaction(async trx=>{
  const a=await actor(trx,ctx,{recent:true}),r=await row(trx,key);canEdit(a,r);version(r,input.version);
  await subject(trx,r.tutor_id,data.subject_id);
  if(r.type!==data.type)throw fail('VALIDATION_ERROR','Resource type is immutable; create a new draft');
  await trx('learning_resources').where({id:key}).update({...data,version:Number(r.version)+1,updated_ms:clock()});
  await event(trx,key,a.id,'edited',{previous_version:r.version});return row(trx,key);
 });},
 async publish(ctx,key,v){return db.transaction(async trx=>{
  const a=await actor(trx,ctx),r=await row(trx,key);owner(a,r);version(r,v);
  if(r.status!=='draft')throw fail('CONFLICT','Draft required');
  await subject(trx,a.id,r.subject_id);
  if(typeof verifyFileReady!=='function'||!await verifyFileReady(trx,r))throw fail('CONFLICT','Validated file required');
  await trx('learning_resources').where({id:key}).update({status:'published',version:Number(r.version)+1,published_ms:clock(),updated_ms:clock()});
  await event(trx,key,a.id,'published');return row(trx,key);
 });},
 async remove(ctx,key,v){return db.transaction(async trx=>{
  const a=await actor(trx,ctx,{recent:true}),r=await row(trx,key);canEdit(a,r);version(r,v);
  await trx('learning_resources').where({id:key}).update({status:'deleted',version:Number(r.version)+1,updated_ms:clock()});
  await event(trx,key,a.id,'deleted');return {id:key,status:'deleted'};
 });},
 async list(ctx,filters={}){
  if(!filters||Array.isArray(filters)||Object.keys(filters).some(k=>!['subject_id','tutor_id','keyword','difficulty','type','page','limit','scope'].includes(k)))throw fail('VALIDATION_ERROR','Invalid filters');
  const page=id(filters.page??1),limit=id(filters.limit??20);if(page>10000||limit>100)throw fail('VALIDATION_ERROR','Invalid pagination');
  return db.transaction(async trx=>{
   const a=await actor(trx,ctx),scope=enumValue(filters.scope??'published',['published','own','admin']);
   let q=trx('learning_resources').join('users','users.id','learning_resources.tutor_id').whereNot('learning_resources.status','deleted');
   if(scope==='published')q=q.where({'learning_resources.status':'published','users.role':'tutor','users.approval_status':'approved'}).whereNotNull('users.email_verified_at');
   else if(scope==='own'){if(a.role!=='tutor')throw fail('FORBIDDEN','Tutor required');q=q.where('learning_resources.tutor_id',a.id);}
   else if(a.role!=='admin')throw fail('FORBIDDEN','Administrator required');
   for(const k of ['subject_id','tutor_id'])if(filters[k]!==undefined)q=q.where('learning_resources.'+k,id(filters[k]));
   if(filters.difficulty!==undefined)q=q.where('learning_resources.difficulty',enumValue(filters.difficulty,levels));
   if(filters.type!==undefined)q=q.where('learning_resources.type',enumValue(filters.type,types));
   if(filters.keyword!==undefined){
    const word=text(filters.keyword,100);
    // Literal substring; no LIKE wildcard interpretation or interpolated SQL.
    q=q.where(b=>b.whereRaw('INSTR(LOWER(learning_resources.title), LOWER(?)) > 0',[word]).orWhereRaw('INSTR(LOWER(learning_resources.description), LOWER(?)) > 0',[word]));
   }
   const total=Number((await q.clone().count({'total':'learning_resources.id'}).first()).total);
   const items=await q.leftJoin('resource_files','resource_files.resource_id','learning_resources.id').select([...projection,'resource_files.resource_id as file_id']).orderBy('learning_resources.id','desc').limit(limit).offset((page-1)*limit);
   return {items,total,page,limit};
  });
 },
 async get(ctx,key,{recordView=false}={}){return db.transaction(async trx=>{
  const a=await actor(trx,ctx),r=await row(trx,key);await readable(trx,a,r);
  if(recordView&&r.status==='published'&&a.role==='student')await trx('resource_views').insert({resource_id:key,viewer_id:a.id,viewed_ms:clock()});
  const file=await trx('resource_files').where({resource_id:key}).first('resource_id');
  return {...r,file_id:file?.resource_id??null};
 });}
 };
}

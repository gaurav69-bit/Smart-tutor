import {normalizeInterval} from './tutor-availability-service.js';
const fail=(code,message)=>Object.assign(new Error(message),{code});
const valid=id=>Number.isSafeInteger(id)&&id>0;
const requireId=id=>{if(!valid(id))throw fail('VALIDATION_ERROR','Invalid identifier');return id;};
const reasonText=value=>{if(typeof value!=='string'||!value.trim()||value.length>1000)throw fail('VALIDATION_ERROR','Reason required');return value.trim();};
const active=u=>u&&u.approval_status==='approved'&&u.email_verified_at;
const overlaps=(q,r)=>q.where('starts_ms','<',r.ends_ms).where('ends_ms','>',r.starts_ms);
const iso=n=>new Date(Number(n)).toISOString();
const view=r=>({id:r.id,request_id:r.request_id,student_id:r.student_id,tutor_id:r.tutor_id,subject_id:r.subject_id,starts_at:iso(r.starts_ms),ends_at:iso(r.ends_ms),status:r.status,version:r.version,attendance:r.attendance});
export function createSchedulingService(db,{authenticateAdmin,authenticateUser,clock=Date.now}={}){
 // Retry only database-confirmed transaction rollback, never ambiguous connection errors.
 async function transaction(work){for(let attempt=0;;attempt++){try{return await db.transaction(work);}catch(e){if(attempt>=2||!(e.code==='ER_LOCK_DEADLOCK'||e.errno===1213))throw e;await new Promise(r=>setTimeout(r,15*(attempt+1)));}}}
 async function admin(trx,ctx){const a=await authenticateAdmin?.(trx,ctx,{recent:true});if(!valid(a?.id)||!a.recent)throw fail('FORBIDDEN','Recent administrator authentication required');return a.id;}
 async function participant(trx,ctx){const a=await authenticateUser?.(trx,ctx);if(!valid(a?.id))throw fail('FORBIDDEN','Access denied');return a.id;}
 async function users(trx,student,tutor){
  const rows=await trx('users').whereIn('id',[student,tutor]).orderBy('id').forUpdate();
  const s=rows.find(x=>Number(x.id)===Number(student)),t=rows.find(x=>Number(x.id)===Number(tutor));
  if(!active(s)||s.role!=='student'||!active(t)||t.role!=='tutor')throw fail('CONFLICT','Participants unavailable');
 }
 async function eligible(trx,row,except){
  if(row.starts_ms<=clock())throw fail('VALIDATION_ERROR','Future time required');
  await users(trx,row.student_id,row.tutor_id);
  const subject=await trx('profile_subjects').where({user_id:row.tutor_id,subject_id:row.subject_id}).forUpdate().first();
  if(!subject)throw fail('CONFLICT','Tutor subject mismatch');
  const slots=await overlaps(trx('tutor_availability').where({user_id:row.tutor_id}),row).orderBy('starts_ms').forUpdate();
  let covered=row.starts_ms;
  for(const s of slots){if(Number(s.starts_ms)>covered)break;covered=Math.max(covered,Number(s.ends_ms));}
  const excluded=await overlaps(trx('tutor_availability_exceptions').where({user_id:row.tutor_id}),row).forUpdate().first();
  if(covered<row.ends_ms||excluded)throw fail('CONFLICT','Tutor unavailable');
  let q=overlaps(trx('tutoring_sessions').where({status:'scheduled'}).where(b=>b.where({student_id:row.student_id}).orWhere({tutor_id:row.tutor_id})),row);
  if(except)q=q.whereNot('id',except);
  if(await q.forUpdate().first())throw fail('CONFLICT','Overlapping session');
 }
 async function event(trx,id,actor,action,reason,details){await trx('session_events').insert({session_id:id,actor_id:actor,action,reason,details:JSON.stringify(details),created_ms:clock()});}
 async function reminder(trx,row){await trx('session_reminder_intents').where({session_id:row.id,status:'pending'}).update({status:'cancelled'});if(row.status==='scheduled')await trx('session_reminder_intents').insert({session_id:row.id,version:row.version,due_ms:Math.max(clock(),row.starts_ms-3600000),status:'pending'});}
 async function session(trx,id){const s=await trx('tutoring_sessions').where({id:requireId(id)}).forUpdate().first();if(!s)throw fail('NOT_FOUND','Session not found');return {...s,starts_ms:Number(s.starts_ms),ends_ms:Number(s.ends_ms)};}
 return {
 async assign(ctx,requestId,input){
  const tutor=requireId(input?.tutor_id);
  return transaction(async trx=>{
   const actor=await admin(trx,ctx);
   const req=await trx('booking_requests').where({id:requireId(requestId)}).forUpdate().first();
   if(!req)throw fail('NOT_FOUND','Request not found');
   if(req.status!=='pending')throw fail('CONFLICT','Request not pending');
   const range=normalizeInterval({starts_at:input.starts_at??iso(req.starts_ms),ends_at:input.ends_at??iso(req.ends_ms)});
   const row={request_id:req.id,student_id:req.student_id,tutor_id:tutor,subject_id:req.subject_id,...range,status:'scheduled',version:1};
   await eligible(trx,row);
   const [id]=await trx('tutoring_sessions').insert(row);
   await trx('booking_requests').where({id:req.id}).update({status:'assigned'});
   await event(trx,id,actor,'assigned',null,row);await reminder(trx,{...row,id});return view({...row,id});
  });
 },
 async requestChange(ctx,id,input){
  const kind=input?.kind,reason=reasonText(input?.reason);
  if(!['cancel','reschedule'].includes(kind))throw fail('VALIDATION_ERROR','Invalid change type');
  const range=kind==='reschedule'?normalizeInterval({starts_at:input.starts_at,ends_at:input.ends_at}):{starts_ms:null,ends_ms:null};
  return transaction(async trx=>{
   const actor=await participant(trx,ctx),s=await session(trx,id);
   if(![Number(s.student_id),Number(s.tutor_id)].includes(actor))throw fail('NOT_FOUND','Session not found');
   if(s.status!=='scheduled'||s.starts_ms<=clock())throw fail('CONFLICT','Session cannot change');
   if(await trx('session_change_requests').where({session_id:id,status:'pending'}).forUpdate().first())throw fail('CONFLICT','Change already pending');
   const [changeId]=await trx('session_change_requests').insert({session_id:id,actor_id:actor,kind,reason,status:'pending',...range,session_version:s.version,created_ms:clock()});
   await event(trx,id,actor,'change_requested',reason,{change_id:changeId,kind});return {id:changeId,status:'pending'};
  });
 },
 async reviewChange(ctx,id,changeId,input){
  if(!['approve','reject'].includes(input?.decision))throw fail('VALIDATION_ERROR','Invalid decision');
  const reason=reasonText(input.reason);
  return transaction(async trx=>{
   const actor=await admin(trx,ctx),s=await session(trx,id);
   const c=await trx('session_change_requests').where({id:requireId(changeId),session_id:id}).forUpdate().first();
   if(!c)throw fail('NOT_FOUND','Change not found');
   if(c.status!=='pending'||s.status!=='scheduled'||Number(c.session_version)!==Number(s.version)||s.starts_ms<=clock())throw fail('CONFLICT','Change no longer eligible');
   if(input.decision==='approve'){
    const next={...s,version:Number(s.version)+1};
    if(c.kind==='cancel')next.status='cancelled';else {next.starts_ms=Number(c.starts_ms);next.ends_ms=Number(c.ends_ms);await eligible(trx,next,id);}
    await trx('tutoring_sessions').where({id}).update({status:next.status,version:next.version,starts_ms:next.starts_ms,ends_ms:next.ends_ms});
    await reminder(trx,next);await event(trx,id,actor,c.kind==='cancel'?'cancelled':'rescheduled',reason,{change_id:changeId,previous:view(s),next:view(next)});
   }else await event(trx,id,actor,'change_rejected',reason,{change_id:changeId});
   await trx('session_change_requests').where({id:changeId}).update({status:input.decision==='approve'?'approved':'rejected'});
   return view(await session(trx,id));
  });
 },
 async complete(ctx,id,input){
  if(!['attended','student_absent','tutor_absent','both_absent'].includes(input?.attendance))throw fail('VALIDATION_ERROR','Invalid attendance');
  const reason=reasonText(input.reason);
  return transaction(async trx=>{
   const actor=await admin(trx,ctx),s=await session(trx,id);
   if(s.status!=='scheduled'||s.ends_ms>clock())throw fail('CONFLICT','Session not eligible for completion');
   const next={...s,status:'completed',version:Number(s.version)+1,attendance:input.attendance};
   await trx('tutoring_sessions').where({id}).update({status:next.status,version:next.version,attendance:next.attendance});
   await trx('session_change_requests').where({session_id:id,status:'pending'}).update({status:'superseded'});
   await reminder(trx,next);await event(trx,id,actor,'completed',reason,{attendance:next.attendance});return view(next);
  });
 }
 };
}

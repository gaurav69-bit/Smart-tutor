import {readSessionCookie,hashSessionToken} from './auth/session-token.js';
// Use the existing session digest, never a body-supplied identity. Lock order
// matches administrator status changes and Jahid's recent-auth adapter.
export function profileSessionContext(cookie){
  const token=readSessionCookie(cookie);
  return token?{sessionHash:hashSessionToken(token)}:null;
}
export async function authenticateProfileUser(trx,context){
  const id=context?.sessionHash;
  if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))return null;
  const candidate=await trx('sessions').where({id}).first('user_id');
  if(!candidate)return null;
  const user=await trx('users').where({id:candidate.user_id}).forUpdate().first();
  if(!user||!['student','tutor'].includes(user.role)||user.approval_status!=='approved'||!user.email_verified_at)return null;
  const session=await trx('sessions').where({id,user_id:user.id}).forUpdate().first();
  if(!session||session.revoked_at||!(new Date(session.expires_at).getTime()>Date.now()))return null;
  return {id:user.id};
}

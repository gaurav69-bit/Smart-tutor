// Week 6 administrative subject assignment is recorded by confirmed sessions.
// Pending requests and profile interests never grant file access.
export async function mayReadResourceFile(trx, actor, resource) {
 if(actor.role==='admin'||(actor.role==='tutor'&&actor.id===Number(resource.tutor_id)))return true;
 if(actor.role!=='student'||resource.status!=='published')return false;
 return Boolean(await trx('tutoring_sessions').where({student_id:actor.id,subject_id:resource.subject_id})
  .whereIn('status',['scheduled','completed']).first('id'));
}

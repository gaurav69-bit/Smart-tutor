// Explicit operator/scheduler command. Run with the approved service environment.
// One bounded batch per invocation; never log recipient addresses or message bodies.
// Interrupted sending claims require manual provider reconciliation.
import 'dotenv/config';
import {createDatabaseConnection} from '../src/database-connection.js';
import {createWeek5Runtime} from '../src/week5-runtime.js';
if(process.env.ACCOUNTS_ENABLED!=='true'||process.env.WEEK5_ENABLED!=='true')throw Error('Week 5 mail retry requires enabled accounts and runtime');
const db=createDatabaseConnection();
try{
 const runtime=createWeek5Runtime(db);
 const result=await runtime.dispatchPendingMail({limit:10});
 const stranded=await db('email_outbox').where({status:'sending'}).count({n:'*'}).first();
 console.log(JSON.stringify({...result,sending:Number(stranded.n)}));
 if(result.failed||Number(stranded.n))process.exitCode=1;
}catch{
 console.error('Week 5 mail retry unavailable');
 process.exitCode=1;
}finally{await db.destroy();}

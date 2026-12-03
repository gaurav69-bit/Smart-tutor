// Local-only runtime fixture: real HTTP/SQLite, injected capture transport,
// fixtureMail intentionally omitted. No manual queue draining or real provider.
import {once} from 'node:events';
import {createRequire} from 'node:module';
const knex=createRequire(new URL('../../apps/api/package.json',import.meta.url))('knex');
import {createApp} from '../../apps/api/src/app.js';
import {migrateMySQL} from '../../apps/api/src/mysql-migrations.js';
import {createWeek5Runtime} from '../../apps/api/src/week5-runtime.js';
export async function startAutomaticRuntime(origin) {
  const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
  const messages=[]; let offset=0,server;
  try {
    await migrateMySQL(db);
    await db('subjects').insert([{name:'Synthetic mathematics'},{name:'Synthetic English'}]);
    const runtime=createWeek5Runtime(db,{APP_URL:origin,OTP_HASH_SECRET:'synthetic-local-runtime-test-only',BOOTSTRAP_ADMIN_EMAIL:'automatic-admin@example.test'}, {
      clock:()=>Date.now()+offset,
      send:async message=>{messages.push(message);return {messageId:'synthetic-auto-'+messages.length};},
    });
    server=createApp(db,runtime).listen(3001,'127.0.0.1'); await once(server,'listening');
    return {db,runtime,advance:()=>{offset+=61000;},
      mail(subject,email){const i=messages.findIndex(m=>m.subject.includes(subject)&&m.to===email); if(i<0)throw Error('Expected automatically dispatched synthetic '+subject+' mail');return messages.splice(i,1)[0].textContent;},
      async close(){await new Promise(resolve=>server.close(resolve));await db.destroy();},
    };
  } catch(error) {if(server)await new Promise(resolve=>server.close(resolve));await db.destroy();throw error;}
}

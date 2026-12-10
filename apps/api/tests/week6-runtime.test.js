import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import knex from 'knex';
import {createWeek5Runtime} from '../src/week5-runtime.js';
import {createApp} from '../src/app.js';
import {migrateMySQL} from '../src/mysql-migrations.js';

test('runtime feature flag mounts authenticated Week 6 routes and keeps storage optional',async()=>{
 const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
 const env={APP_URL:'https://runtime.example.test',OTP_HASH_SECRET:'synthetic-runtime-hash-secret-32-chars'};
 try {
  await migrateMySQL(db);
  for(const enabled of [false,true]){
   const runtime=createWeek5Runtime(db,{...env,WEEK6_ENABLED:String(enabled)},{send:async()=>({messageId:'fixture'})});
   assert.equal(Boolean(runtime.week6Integration),enabled);
   const server=createApp(db,runtime).listen(0,'127.0.0.1');
   try {
    await once(server,'listening');
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/resources');
    assert.equal(response.status,enabled?401:404);
    if(enabled){
     assert.equal(response.headers.get('cache-control'),'no-store');
     assert.equal(runtime.week6Integration.inspectPdf(Buffer.from('unsafe')),false);
     assert.equal(runtime.week6Integration.storage,undefined);
    }
   } finally {server.closeAllConnections();await new Promise(r=>server.close(r));}
  }
 } finally {await db.destroy();}
});

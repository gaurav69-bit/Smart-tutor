import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createPrivateResourceStorage} from '../src/private-resource-storage.js';
import {validateResourceBytes} from '../src/resource-file-service.js';
const staging='staging/12345678-1234-1234-1234-123456789abc.pdf';
const privateKey=staging.replace('staging/','private/');
const hash='a'.repeat(64);
function fixture(response={}){
 const calls=[];
 class PutObjectCommand{constructor(input){this.input=input;}}
 class GetObjectCommand{constructor(input){this.input=input;}}
 class DeleteObjectCommand{constructor(input){this.input=input;}}
 const client={send:async c=>{calls.push(c);return response;}};
 const storage=createPrivateResourceStorage({client,bucket:'synthetic-private',commands:{PutObjectCommand,GetObjectCommand,DeleteObjectCommand},presign:async(_c,cmd,opts)=>{calls.push({cmd,opts});return 'https://example.invalid/synthetic';}});
 return {storage,calls};
}
test('ST-117 signed upload binds size, checksum, MIME and expiry',async()=>{
 const {storage,calls}=fixture();const result=await storage.signPut({key:staging,byteLength:4*1024*1024,sha256:hash,mime:'application/pdf',expiresIn:300});
 assert.equal(calls[0].cmd.input.ContentLength,4*1024*1024);
 assert.equal(calls[0].cmd.input.ChecksumSHA256,result.headers['x-amz-checksum-sha256']);
 assert.equal(calls[0].opts.expiresIn,300);
 assert.equal(calls[0].cmd.input.ACL,undefined);
 await assert.rejects(storage.signPut({key:privateKey,byteLength:4*1024*1024,sha256:hash,mime:'application/pdf',expiresIn:300}));
});
test('ST-117 bounded read rejects lying content length and oversized streams',async()=>{
 const {storage}=fixture({ContentLength:2,Body:Readable.from([Buffer.alloc(5)])});
 await assert.rejects(storage.readBounded({key:staging,maxBytes:4}));
 const ok=fixture({ContentLength:2,Body:Readable.from([Buffer.from('ok')])});
 assert.equal((await ok.storage.readBounded({key:staging,maxBytes:4})).toString(),'ok');
});
test('ST-117 private promotion and short attachment download',async()=>{
 const {storage,calls}=fixture();await storage.putPrivate({key:privateKey,data:Buffer.from('test'),mime:'application/pdf',sha256:hash});
 assert.equal(calls[0].input.IfNoneMatch,'*');
 assert.equal(calls[0].input.ACL,undefined);
 await storage.signGet({key:privateKey,mime:'application/pdf',disposition:'attachment',expiresIn:60});
 assert.equal(calls[1].opts.expiresIn,60);assert.equal(calls[1].cmd.input.ResponseContentDisposition,'attachment');
 await assert.rejects(storage.remove({key:privateKey}));
});
test('ST-117 malformed and oversized files rejected; PDF inspector fails closed',async()=>{
 await assert.rejects(validateResourceBytes(Buffer.from('fake'),'application/pdf'),{code:'INVALID_FILE'});
 await assert.rejects(validateResourceBytes(Buffer.alloc(3*1024*1024+1),'image/png'),{code:'INVALID_FILE'});
 await assert.rejects(validateResourceBytes(Buffer.from('fake'),'video/mp4'),{code:'INVALID_FILE'});
 const envelope=Buffer.from('%PDF-1.4\n%%EOF\n');
 await assert.rejects(validateResourceBytes(envelope,'application/pdf'),{code:'SERVICE_UNAVAILABLE'});
 await assert.rejects(validateResourceBytes(envelope,'application/pdf',{inspectPdf:async()=>false}),{code:'INVALID_FILE'});
});

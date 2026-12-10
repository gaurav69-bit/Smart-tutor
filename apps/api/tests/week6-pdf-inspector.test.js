import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStaticPdf} from '../src/pdf-inspector.js';
import {validateResourceBytes} from '../src/resource-file-service.js';
function pdf(extra='',pageExtra='',stream='q Q'){
 const objects=['<< /Type /Catalog /Pages 2 0 R '+extra+' >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R '+pageExtra+' >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream'];
 let s='%PDF-1.4\n';const offsets=[];
 for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(s));s+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';}
 const x=Buffer.byteLength(s);
 s+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+x+'\n%%EOF\n';
 return Buffer.from(s);
}
test('ST-117 static PDF gate accepts bounded classic one-page PDF',async()=>{
 const bytes=pdf();assert.equal(inspectStaticPdf(bytes),true);
 assert.deepEqual(await validateResourceBytes(bytes,'application/pdf',{inspectPdf:inspectStaticPdf}),{data:bytes,mime:'application/pdf'});
});
test('ST-117 static PDF gate rejects active content and encoded names',()=>{
 for(const name of ['/OpenAction 3 0 R','/JavaScript (test)','/EmbeddedFiles 3 0 R','/J#53 (test)','/AcroForm 3 0 R'])assert.equal(inspectStaticPdf(pdf(name)),false,name);
});
test('ST-117 static PDF gate rejects damaged xref, truncation and appended data',()=>{
 const bytes=pdf();
 assert.equal(inspectStaticPdf(Buffer.from(bytes.toString().replace(/startxref\n\d+/,'startxref\n9'))),false);
 assert.equal(inspectStaticPdf(bytes.subarray(0,bytes.length-8)),false);
 assert.equal(inspectStaticPdf(Buffer.concat([bytes,Buffer.from('extra')])),false);
 assert.equal(inspectStaticPdf(Buffer.from(bytes.toString().replace('/Length 3','/Length 8'))),false);
});

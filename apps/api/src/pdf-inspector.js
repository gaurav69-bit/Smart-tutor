// Conservative PDF subset for educational uploads. Reject unsupported
// constructs rather than claiming arbitrary PDFs are safe. No malware scan.
const MAX_OBJECTS=5000;
const forbidden=new Set(['JavaScript','JS','AA','OpenAction','Launch','EmbeddedFile','EmbeddedFiles','Filespec','RichMedia','XFA','AcroForm','Action','URI','SubmitForm','ImportData','GoToR','GoToE','Rendition','Movie','Sound','3D','Encrypt','ObjStm','XRef','Prev','XRefStm','F','FFilter','FDecodeParms','JBIG2Decode','JPXDecode']);
export function inspectStaticPdf(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<64||bytes.length>20*1024*1024)return false;
 const s=bytes.toString('latin1');
 // Only classic xref tables; no incremental updates or indirect stream lengths.
 const end=/startxref\s+(\d+)\s+%%EOF[\x09\x0a\x0c\x0d\x20]*$/.exec(s);
 if(!end||!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(s))return false;
 const x=Number(end[1]);if(!Number.isSafeInteger(x)||x<9||x>=end.index)return false;
 const tail=s.slice(x,end.index);
 const trailerAt=tail.indexOf('trailer');
 if(trailerAt<0||!/^xref\s/.test(tail))return false;
 const lines=tail.slice(4,trailerAt).trim().split(/\r\n|\n|\r/);
 const entries=new Map();let total=0;
 for(let i=0;i<lines.length;){
  const header=/^(\d+)\s+(\d+)$/.exec(lines[i++].trim());if(!header)return false;
  const first=Number(header[1]),count=Number(header[2]);
  if(!Number.isSafeInteger(first)||count<1||first+count>MAX_OBJECTS+1||total+count>MAX_OBJECTS+1)return false;
  total+=count;
  for(let j=0;j<count;j++){
   const m=/^(\d{10})\s(\d{5})\s([nf])\s*$/.exec(lines[i++]||'');if(!m)return false;
   const id=first+j;if(entries.has(id))return false;
   entries.set(id,{offset:Number(m[1]),generation:Number(m[2]),active:m[3]==='n'});
  }
 }
 const trailer=tail.slice(trailerAt+7).trim();
 // Restrict trailer to Size, Root and optional Info/ID; inspect name escapes.
 if(!/^<<[\s\S]*>>$/.test(trailer)||/#/.test(trailer))return false;
 const root=/\/Root\s+(\d+)\s+(\d+)\s+R\b/.exec(trailer),size=/\/Size\s+(\d+)\b/.exec(trailer);
 if(!root||!size||Number(size[1])!==entries.size||entries.get(0)?.active!==false)return false;
 for(const name of trailer.matchAll(/\/([A-Za-z][A-Za-z0-9]*)/g))if(!['Root','Size','Info','ID'].includes(name[1]))return false;
 const active=[...entries].filter(([,v])=>v.active).sort((a,b)=>a[1].offset-b[1].offset);
 if(!active.length||active.length>MAX_OBJECTS)return false;
 let catalog=false,pages=false,page=false;
 for(let i=0;i<active.length;i++){
  const [id,e]=active[i],next=active[i+1]?.[1].offset??x;
  if(id===0||e.offset<9||next<=e.offset||next>x)return false;
  const raw=s.slice(e.offset,next);
  const head=new RegExp('^'+id+'\\s+'+e.generation+'\\s+obj\\b').exec(raw);
  if(!head||! /endobj\s*$/.test(raw))return false;
  let body=raw.slice(head[0].length).replace(/endobj\s*$/,'').trim();
  const stream=/\bstream(?:\r\n|\n|\r)/.exec(body);
  if(stream){
   const dict=body.slice(0,stream.index).trim();
   const length=/\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
   if(!length||!dict.startsWith('<<')||!dict.endsWith('>>'))return false;
   const n=Number(length[1]),start=stream.index+stream[0].length;
   if(!Number.isSafeInteger(n)||n<0||n>bytes.length||!/^\s*endstream\s*$/.test(body.slice(start+n)))return false;
   // Only passive common compressed stream filters; no external stream sources.
   const filters=[...dict.matchAll(/\/Filter\s*(?:\/([A-Za-z0-9]+)|\[([^\]]*)\])/g)];
   if(/\/Filter\b/.test(dict)&&filters.length!==1)return false;
   for(const f of filters){const names=f[1]?[f[1]]:[...f[2].matchAll(/\/([A-Za-z0-9]+)/g)].map(m=>m[1]);if(!names.length||names.some(k=>!['FlateDecode','DCTDecode','ASCIIHexDecode','ASCII85Decode','RunLengthDecode'].includes(k)))return false;}
   body=dict;
  }
  // Reject encoded names, comments in object dictionaries and ambiguous object
  // boundaries. Conservative false positives are intentional.
  if(/#|%|\b(?:obj|endobj|stream|endstream|startxref|xref|trailer)\b/.test(body))return false;
  for(const m of body.matchAll(/\/([^\s()<>{}\[\]\/]+)/g))if(forbidden.has(m[1]))return false;
  if(id===Number(root[1])&&e.generation===Number(root[2])&&/\/Type\s*\/Catalog\b/.test(body))catalog=true;
  if(/\/Type\s*\/Pages\b/.test(body))pages=true;
  if(/\/Type\s*\/Page\b/.test(body))page=true;
 }
 // Unindexed data before the first object is not accepted except PDF header
 // and conventional binary marker comment.
 if(!/^%PDF-[^\r\n]+(?:\r\n|\n|\r)(?:%[^\r\n]*(?:\r\n|\n|\r))?\s*$/.test(s.slice(0,active[0][1].offset)))return false;
 return catalog&&pages&&page;
}

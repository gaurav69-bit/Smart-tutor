// Student activation adapted from Shuvo’s ST-113 integration at 5270637.
import React,{useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {serviceRequest,requireMessage} from '../api/services.js';
import {Field,Feedback} from './Account.jsx';
export default function StudentActivation(){
 const [params]=useSearchParams(),token=params.get('token')||'';
 const [busy,setBusy]=useState(false),[done,setDone]=useState(false),[error,setError]=useState('');
 const valid=/^[a-f0-9]{64}$/.test(token);
 async function submit(e){
  e.preventDefault();if(busy||!valid||done)return;
  const form=e.currentTarget,data=new FormData(form);
  if(data.get('password')!==data.get('confirm')){setError('Passwords do not match.');return;}
  setBusy(true);setError('');
  try{
   requireMessage(await serviceRequest('/auth/activate-student',{method:'POST',body:{token,password:data.get('password'),terms:data.get('terms')==='on'}}));
   form.reset();setDone(true);window.history.replaceState(null,'',window.location.pathname+'#/activate-student');
  }catch(err){setError(err.status===400?'This activation link may be invalid, expired or already used. Contact your administrator.':err.message);form.querySelectorAll('input[type=password]').forEach(i=>i.value='');}
  finally{setBusy(false);}
 }
 return <div className="container page narrow"><section className="panel"><h1>Activate your student account</h1>
 <p>Use the invitation sent to your email to choose your own password and accept the terms.</p>
 <Feedback error={error} message={done?'Student account activated. Sign in to continue.':''}/>
 {!done&&(valid?<form aria-label="Activate student account" onSubmit={submit}><fieldset disabled={busy}>
 <Field label="New password" name="password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required/>
 <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" minLength={10} maxLength={128} required/>
 <label><input type="checkbox" name="terms" required/> I accept the <Link to="/terms" target="_blank" rel="noopener noreferrer">terms</Link> and <Link to="/privacy" target="_blank" rel="noopener noreferrer">privacy policy</Link>.</label>
 <button className="btn" type="submit">{busy?'Activating…':'Activate account'}</button></fieldset></form>:<p role="alert">This activation link is missing or invalid. Contact your administrator.</p>)}
 <p><Link to="/login">Sign in</Link></p></section></div>;
}

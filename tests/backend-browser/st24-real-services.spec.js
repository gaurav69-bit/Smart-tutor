import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {startAutomaticRuntime} from './st24-auto-runtime.js';
const sharp=createRequire(new URL('../../apps/api/package.json',import.meta.url))('sharp');
const password='SyntheticPassword123!';
const link=body=>body.split(/\s+/).find(v=>/^http:\/\/127\.0\.0\.1/.test(v));

test('ST-24 candidate: automatic-runtime account, admin, tutor and profile acceptance', async ({page,browser,baseURL},info)=>{
  test.setTimeout(120000);
  page.setDefaultTimeout(10000);
  const runtime=await startAutomaticRuntime(baseURL),contexts=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const post=(tab,path,data)=>tab.request.post('/api'+path,{headers:{origin:baseURL},data});
  const patch=(tab,path,data)=>tab.request.patch('/api'+path,{headers:{origin:baseURL},data});
  const capture=async(tab,name)=>{
    for(const width of [390,768,1440]){
      await tab.setViewportSize({width,height:1000});
      expect(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await tab.getByRole('link',{name:'Skip to content',exact:true}).focus();
      await tab.keyboard.press('Enter');await expect(tab.locator('main')).toBeFocused();
      await tab.evaluate(()=>window.scrollTo(0,0));
      await tab.screenshot({path:info.outputPath(name+'-'+width+'.png'),fullPage:true});
    }
  };
  const newPage=async()=>{const context=await browser.newContext({baseURL});contexts.push(context);const tab=await context.newPage();tab.setDefaultTimeout(10000);tab.on('pageerror',error=>errors.push(error.message));return tab;};
  const verify=async(tab,email)=>{
    await tab.goto(link(runtime.mail('Verify',email)));
    await tab.getByRole('button',{name:'Verify my email'}).click();
    await expect(tab.getByRole('status').filter({hasText:'Email verified'})).toBeVisible();
  };
  const login=async(tab,email,secret=password,resend=false)=>{
    if(resend)await tab.clock.install();
    await tab.goto('/#/login');
    await tab.getByLabel('Email address',{exact:true}).fill(email);
    await tab.getByLabel('Password',{exact:true}).fill(secret);
    await tab.getByRole('button',{name:'Continue',exact:true}).click();
    await expect(tab).toHaveURL(/#\/otp$/);
    expect((await tab.request.get('/api/auth/me')).status()).toBe(401);
    let body=runtime.mail('sign-in code',email);
    if(resend){runtime.advance();await tab.clock.fastForward(61000);await tab.getByRole('button',{name:'Request another code',exact:true}).click();
      await expect(tab.getByRole('status').filter({hasText:'request was accepted'})).toBeVisible();body=runtime.mail('sign-in code',email);}
    await tab.getByLabel('Six-digit code').fill(body.match(/\d{6}$/)[0]);
    await tab.getByRole('button',{name:'Verify and sign in'}).click();
    await expect(tab).toHaveURL(/#\/dashboard$/);
  };
  const registerTutor=async(email,name,username)=>{
    const response=await post(page,'/auth/register',{name,username,email,password,role:'tutor',subject:'Synthetic mathematics',qualifications:'Synthetic qualification',bio:'Synthetic teaching profile',terms:true});
    expect(response.status()).toBe(201);
    const account=(await response.json()).account;
    expect((await post(page,'/auth/verify-email',{token:new URL(link(runtime.mail('Verify',email))).hash.split('token=')[1]})).status()).toBe(200);
    return account;
  };
  try {
    // Bootstrap is a fixture setup operation, using the actual runtime mail wrapper.
    expect(await runtime.runtime.bootstrapFirstAdmin()).toBe(true);
    await page.goto(link(runtime.mail('administrator invitation','automatic-admin@example.test')));
    for(const [label,value] of Object.entries({'Full name':'Synthetic Coordinator',Username:'automatic_admin','Invited email address':'automatic-admin@example.test',Password:password,'Confirm password':password}))await page.getByLabel(label,{exact:true}).fill(value);
    await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Accept invitation',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Invitation registration accepted'})).toBeVisible();
    await verify(page,'automatic-admin@example.test');await login(page,'automatic-admin@example.test');
    const tutor=await registerTutor('automatic-tutor@example.test','Automatic Tutor','automatic_tutor');
    const rejected=await registerTutor('rejected-tutor@example.test','Rejected Tutor','rejected_tutor');
    const tutorPage=await newPage();await tutorPage.goto('/#/tutors');
    await expect(tutorPage.getByText('No tutors match these filters.')).toBeVisible();
    // A sensitive UI action first requires reauthentication; no automatic replay.
    await page.goto('/#/dashboard/users');
    await page.getByRole('form',{name:'Approve Automatic Tutor',exact:true}).getByRole('button',{name:'Approve',exact:true}).click();
    const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
    await dialog.getByLabel('Current password').fill(password);await dialog.getByRole('button',{name:'Confirm identity',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    expect((await (await page.request.get('/api/admin/users')).json()).find(u=>u.id===tutor.id).status).toBe('pending');
    await page.getByRole('form',{name:'Approve Automatic Tutor',exact:true}).getByRole('button',{name:'Approve',exact:true}).click();
    await expect(page.getByRole('form',{name:'Approve Automatic Tutor',exact:true})).toHaveCount(0);
    await page.getByLabel('Reason for reject Rejected Tutor').fill('Synthetic rejection reason');
    await page.getByRole('form',{name:'Reject Rejected Tutor',exact:true}).getByRole('button',{name:'Reject',exact:true}).click();
    await expect(page.getByRole('form',{name:'Reject Rejected Tutor',exact:true})).toHaveCount(0);
    expect((await (await page.request.get('/api/admin/users')).json()).find(u=>u.id===rejected.id).status).toBe('rejected');
    await capture(page,'admin-approve-reject');
    await login(tutorPage,'automatic-tutor@example.test',password,true);
    expect((await tutorPage.request.get('/api/admin/users')).status()).toBe(403);
    await tutorPage.goto('/#/dashboard/users');await expect(tutorPage.getByRole('heading',{name:'Access unavailable'})).toBeVisible();
    await tutorPage.goto('/#/dashboard/profile');
    const form=tutorPage.getByRole('form',{name:'Edit profile'});
    await form.getByLabel('Full name').fill('Automatic Updated Tutor');
    await form.getByLabel('About you').fill('Actual local synthetic profile');
    await form.getByLabel('Subjects (choose one or more)').selectOption(['1','2']);
    await form.getByRole('button',{name:'Update profile'}).click();
    await expect(tutorPage.getByText('Profile changes accepted.',{exact:true})).toBeVisible();
    const upload=tutorPage.getByRole('form',{name:'Upload profile photo'});
    await upload.locator('input[type=file]').setInputFiles({name:'unsafe.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg/>')});
    await upload.getByRole('button',{name:'Upload photo'}).click();await expect(tutorPage.getByRole('alert')).toContainText('still JPEG');
    expect((await tutorPage.request.post('/api/profile/photo',{headers:{origin:baseURL},multipart:{file:{name:'invalid.png',mimeType:'image/png',buffer:Buffer.from('not-an-image')}}})).status()).toBe(400);
    const photo=await sharp({create:{width:32,height:32,channels:3,background:'#456789'}}).png().toBuffer();
    await upload.locator('input[type=file]').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:photo});
    await upload.getByRole('button',{name:'Upload photo'}).click();await expect(tutorPage.getByText('Photo upload accepted by the service.',{exact:true})).toBeVisible();
    const starts_at=new Date(Date.now()+86400000).toISOString(),ends_at=new Date(Date.now()+90000000).toISOString();
    expect((await post(tutorPage,'/profile/availability/availability',{starts_at,ends_at})).status()).toBe(201);
    expect((await tutorPage.request.get('/api/profile/availability?'+new URLSearchParams({starts_at,ends_at}))).status()).toBe(200);
    await tutorPage.goto('/#/tutors?q=Automatic%20Updated');
    await expect(tutorPage.getByRole('heading',{name:'Automatic Updated Tutor'})).toBeVisible();
    await tutorPage.getByRole('combobox',{name:'Subject',exact:true}).selectOption('2');
    await tutorPage.getByRole('link',{name:'Get to know Automatic'}).click();
    await expect(tutorPage.getByText('No availability published.')).toHaveCount(0);
    await expect(tutorPage.getByText('No reviews yet.',{exact:true})).toBeVisible();
    const image=tutorPage.getByRole('img',{name:'Automatic Updated Tutor',exact:true});
    await expect.poll(()=>image.evaluate(el=>el.naturalWidth)).toBeGreaterThan(0);
    await capture(tutorPage,'tutor-photo-availability');
    expect((await tutorPage.request.get('/api/tutors/'+tutor.id)).status()).toBe(200);
    expect((await tutorPage.request.get('/api/tutors/'+tutor.id+'/availability?'+new URLSearchParams({starts_at,ends_at}))).status()).toBe(200);
    // Extra approved directory entries are synthetic DB fixtures, not claimed registrations.
    for(let i=0;i<6;i++){
      const [id]=await runtime.db('users').insert({name:'Pagination Tutor '+i,email:'page'+i+'@example.test',role:'tutor',approval_status:'approved',email_verified_at:new Date()});
      await runtime.db('account_profiles').insert({user_id:id,bio:'Synthetic pagination fixture'});
      await runtime.db('profile_subjects').insert({user_id:id,subject_id:1});
    }
    await tutorPage.goto('/#/tutors?page=2');await tutorPage.reload();
    await expect(tutorPage.getByRole('status')).toContainText('Page 2 of 2');
    await expect(tutorPage.locator('.tutor-card')).toHaveCount(1);
    await tutorPage.getByRole('button',{name:'Previous page'}).click();
    await expect(tutorPage.locator('.tutor-card')).toHaveCount(6);
    await tutorPage.getByLabel('Search tutors').fill('NoSuchSyntheticTutor');
    await tutorPage.getByRole('button',{name:'Search',exact:true}).click();
    await expect(tutorPage.getByText('No tutors match these filters.')).toBeVisible();
    // Ordinary administrator invitation must dispatch automatically too.
    await page.goto('/#/dashboard/operations');await page.getByLabel('New administrator email').fill('second-admin@example.test');
    await page.getByRole('button',{name:'Email invitation',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Invitation request accepted'})).toBeVisible();
    expect(runtime.mail('administrator invitation','second-admin@example.test')).toContain('/#/accept-invitation?invite=');
    await page.goto('/#/dashboard/users');await page.getByText('Add a student account',{exact:true}).click();
    for(const [label,value] of Object.entries({'Student full name':'Automatic Student','Student username':'automatic_student','Student email':'automatic-student@example.test','Student date of birth':'2000-01-01','Student address':'Synthetic address'}))await page.getByLabel(label,{exact:true}).fill(value);
    await page.getByLabel('Enrollment subject').selectOption('1');await page.getByRole('button',{name:'Create student account',exact:true}).click();
    const issue=page.getByRole('button',{name:'Issue activation',exact:true});await expect(issue).toBeVisible();
    const issueActivation=async()=>{const response=page.waitForResponse(r=>r.url().endsWith('/activation')&&r.request().method()==='POST');await issue.click();expect((await response).status()).toBe(200);};
    await issueActivation();
    const cancelledLink=link(runtime.mail('Activate your Smart Tutor student account','automatic-student@example.test'));
    await page.getByRole('button',{name:'Cancel activation',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Activation invitation cancelled'})).toBeVisible();
    const student=await newPage();const cancelledToken=new URL(cancelledLink).hash.split('token=')[1];
    expect((await post(student,'/auth/activate-student',{token:cancelledToken,password,terms:true})).status()).toBe(400);
    runtime.advance();await issueActivation();const activation=link(runtime.mail('Activate your Smart Tutor student account','automatic-student@example.test'));
    const token=new URL(activation).hash.split('token=')[1];
    for(const length of [9,129])expect((await post(student,'/auth/activate-student',{token,password:'A'.repeat(length),terms:true})).status()).toBe(400);
    await student.goto(activation);await student.getByLabel('New password',{exact:true}).fill('Boundary10');await student.getByLabel('Confirm new password').fill('Boundary10');
    await student.getByRole('checkbox').check();await student.getByRole('button',{name:'Activate account',exact:true}).click();
    await expect(student.getByRole('status').filter({hasText:'Student account activated'})).toBeVisible();
    expect((await student.request.get('/api/auth/me')).status()).toBe(401);
    // API upper bound on a separate enrolment; invalid attempts did not consume tokens.
    expect((await post(page,'/admin/students',{name:'Upper Bound Student',username:'upper_bound_student',email:'upper-bound@example.test',dob:'2000-01-01',address:'Synthetic address',subjects:[1]})).status()).toBe(201);
    const upper=(await (await page.request.get('/api/admin/users')).json()).find(u=>u.email==='upper-bound@example.test');
    expect((await post(page,'/admin/students/'+upper.id+'/activation',{})).status()).toBe(200);
    const upperToken=new URL(link(runtime.mail('Activate your Smart Tutor student account','upper-bound@example.test'))).hash.split('token=')[1];
    expect((await post(student,'/auth/activate-student',{token:upperToken,password:'A'.repeat(128),terms:true})).status()).toBe(200);
    expect((await student.request.get('/api/auth/me')).status()).toBe(401);
    await login(student,'automatic-student@example.test','Boundary10');
    expect((await student.request.get('/api/admin/users')).status()).toBe(403);
    expect((await student.request.get('/api/users/'+tutor.id+'/photo')).status()).toBe(200);
    await student.goto('/#/dashboard/users');await expect(student.getByRole('heading',{name:'Access unavailable'})).toBeVisible();
    await student.goto('/#/dashboard/profile');const studentForm=student.getByRole('form',{name:'Edit profile'});await expect(studentForm).toBeVisible();
    await studentForm.getByLabel('Full name').fill('Automatic Student Updated');
    await studentForm.getByLabel('Home address (private)').fill('Updated synthetic address');
    await studentForm.getByRole('button',{name:'Update profile'}).click();
    await expect(student.getByText('Profile changes accepted.',{exact:true})).toBeVisible();
    const studentAccount=(await (await student.request.get('/api/auth/me')).json()).account;
    const studentUpload=student.getByRole('form',{name:'Upload profile photo'});
    await studentUpload.locator('input[type=file]').setInputFiles({name:'synthetic-student.png',mimeType:'image/png',buffer:photo});
    await studentUpload.getByRole('button',{name:'Upload photo',exact:true}).click();
    await expect(student.getByText('Photo upload accepted by the service.',{exact:true})).toBeVisible();
    for(const region of [student.getByRole('complementary'),student.locator('.portal-main')]) {
      await expect.poll(()=>region.getByRole('img',{name:'Automatic Student Updated',exact:true}).evaluate(el=>el.naturalWidth)).toBeGreaterThan(0);
    }
    expect((await student.request.get('/api/profile/photo')).status()).toBe(200);
    expect((await page.request.get('/api/users/'+studentAccount.id+'/photo')).status()).toBe(404);
    await capture(student,'student-profile-private-photo');
    expect((await post(student,'/profile/availability/availability',{starts_at,ends_at})).status()).toBe(403);
    // Real suspension invalidates an existing session and hides public photos.
    await page.goto('/#/dashboard/users');
    await page.getByLabel('Reason for suspend Automatic Updated Tutor').fill('Synthetic suspension reason');
    await page.getByRole('form',{name:'Suspend Automatic Updated Tutor',exact:true}).getByRole('button',{name:'Suspend',exact:true}).click();
    await expect(page.getByRole('form',{name:'Reactivate Automatic Updated Tutor',exact:true})).toBeVisible();
    expect((await tutorPage.request.get('/api/auth/me')).status()).toBe(401);
    expect((await student.request.get('/api/users/'+tutor.id+'/photo')).status()).toBe(404);
    await tutorPage.goto('/#/dashboard/profile');await tutorPage.reload();await expect(tutorPage).toHaveURL(/#\/login$/);
    await page.getByRole('form',{name:'Reactivate Automatic Updated Tutor',exact:true}).getByRole('button',{name:'Reactivate',exact:true}).click();
    await expect(page.getByRole('form',{name:'Suspend Automatic Updated Tutor',exact:true})).toBeVisible();
    // Reset uses the automatic runtime dispatch, not a fixture queue drain.
    await student.goto('/#/forgot-password');await student.getByLabel('Email address').fill('automatic-student@example.test');
    await student.getByRole('button',{name:'Send reset link'}).click();await expect(student.getByRole('status').filter({hasText:'If this address is eligible'})).toBeVisible();
    await student.goto(link(runtime.mail('Reset your Smart Tutor password','automatic-student@example.test')));
    await student.getByLabel('New password',{exact:true}).fill('A'.repeat(128));await student.getByLabel('Confirm new password').fill('A'.repeat(128));
    await student.getByRole('button',{name:'Update password',exact:true}).click();await expect(student.getByRole('status').filter({hasText:'Password updated'})).toBeVisible();
    expect((await student.request.get('/api/auth/me')).status()).toBe(401);
    await capture(student,'automatic-reset-no-session');
    // The pinned historical runtime still requires manual student approval.
    const publicStudent=await newPage();await publicStudent.goto('/#/register');
    for(const [label,value] of Object.entries({'Full name':'Public Student',Username:'public_student','Email address':'public-student@example.test','Confirm email':'public-student@example.test',Password:password,'Confirm password':password,Subject:'Synthetic mathematics','Date of birth':'2000-01-01','Home address (private)':'Synthetic address'}))
      await publicStudent.getByLabel(label,{exact:true}).fill(value);
    await publicStudent.getByRole('checkbox').check();await publicStudent.getByRole('button',{name:'Create account',exact:true}).click();
    await expect(publicStudent.getByRole('status')).toContainText(/created/i);
    await verify(publicStudent,'public-student@example.test');
    const publicRecord=(await (await page.request.get('/api/admin/users')).json()).find(u=>u.email==='public-student@example.test');
    expect(publicRecord.verified).toBe(true);
    expect(publicRecord.status).toBe(process.env.STUDENT_VERIFICATION_POLICY === 'historical' ? 'pending' : 'active');
    expect((await publicStudent.request.get('/api/auth/me')).status()).toBe(401);
    await capture(publicStudent,'public-student-verified');
    if (process.env.STUDENT_VERIFICATION_POLICY !== 'historical') {
      await login(publicStudent, 'public-student@example.test');
      await capture(publicStudent, 'public-student-signed-in');
    }
    // Expired persisted administrator session is refused independently of UI state.
    await runtime.db('sessions').update({expires_at:new Date(Date.now()-1000)});
    expect((await page.request.get('/api/admin/users')).status()).toBe(403);
    await page.goto('/#/dashboard/users');await page.reload();await expect(page).toHaveURL(/#\/login$/);
    expect(errors).toEqual([]);
    expect(Number((await runtime.db('email_outbox').where({status:'pending'}).count({n:'*'}).first()).n)).toBe(0);
  } finally {for(const context of contexts)await context.close();await runtime.close();}
});

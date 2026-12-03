import {test,expect} from '@playwright/test';
import {startBrowserAuthFixture} from '../../apps/api/test-support/browser-auth-fixture.js';
import {createRequire} from 'node:module';
const sharp=createRequire(new URL('../../apps/api/package.json',import.meta.url))('sharp');

test('ST-113 real local tutor profile photo and public availability',async({page,baseURL},info)=>{
 const fixture=await startBrowserAuthFixture(baseURL,{week5:true});
 const email='st113-tutor@example.test',password='SyntheticTutorPassword123!';
 const post=(path,data)=>page.request.post('/api'+path,{headers:{origin:baseURL},data});
 const capture=async(subject)=>{
  const {messages}=await fixture.dispatchVerificationMail();
  const message=messages.find(m=>m.subject.includes(subject));expect(Boolean(message)).toBe(true);return message.textContent;
 };
 try{
  expect((await post('/auth/register',{name:'Synthetic Tutor',username:'st113_tutor',email,password,role:'tutor',subject:'Synthetic mathematics',qualifications:'Synthetic qualification',bio:'Synthetic teaching profile',terms:true})).status()).toBe(201);
  const link=(await capture('Verify')).split(/\s+/).find(v=>v.startsWith(baseURL));
  await page.goto(link);await page.getByRole('button',{name:'Verify my email'}).click();
  await expect(page.getByRole('status')).toContainText('Email verified');
  await page.goto('/#/tutors');await expect(page.getByText('No tutors match these filters.')).toBeVisible();
  await fixture.approve(email);
  await page.goto('/#/login');await page.getByLabel('Email address',{exact:true}).fill(email);
  await page.getByLabel('Password',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Continue',exact:false}).click();
  await expect(page).toHaveURL(/#\/otp/);
  await page.getByLabel('Six-digit code').fill((await capture('sign-in code')).match(/\d{6}$/)[0]);
  await page.getByRole('button',{name:'Verify and sign in'}).click();
  await expect(page).toHaveURL(/#\/dashboard/);
  await page.goto('/#/dashboard/profile');
  const form=page.getByRole('form',{name:'Edit profile'});
  await form.getByLabel('Full name').fill('ST113 Visible Tutor');
  await form.getByLabel('About you').fill('Updated synthetic teaching profile');
  await form.getByRole('button',{name:'Update profile'}).click();
  await expect(page.getByText('Profile changes accepted.',{exact:true})).toBeVisible();
  const png=await sharp({create:{width:32,height:32,channels:3,background:'#456789'}}).png().toBuffer();
  const upload=page.getByRole('form',{name:'Upload profile photo'});
  await upload.locator('input[type=file]').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:png});
  await upload.getByRole('button',{name:'Upload photo'}).click();
  await expect(page.getByText('Photo upload accepted by the service.',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('st113-profile.png')});
  const starts_at=new Date(Date.now()+86400000).toISOString(),ends_at=new Date(Date.now()+90000000).toISOString();
  expect((await post('/profile/availability/availability',{starts_at,ends_at})).status()).toBe(201);
  await page.goto('/#/tutors');
  await page.getByLabel('Search tutors').fill('ST113 Visible Tutor');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await expect(page.getByRole('heading',{name:'ST113 Visible Tutor'})).toBeVisible();
  await page.getByRole('link',{name:'Get to know ST113'}).click();
  await expect(page.getByRole('heading',{name:'ST113 Visible Tutor'})).toBeVisible();
  await expect(page.getByText('No availability published.')).toHaveCount(0);
  await expect(page.getByText('Updated synthetic teaching profile')).toBeVisible();
  const photo=page.locator('img[alt="ST113 Visible Tutor"]').first();
  await expect(photo).toBeVisible();
  await expect.poll(()=>photo.evaluate(el=>el.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({path:info.outputPath('st113-public-tutor.png')});
 }finally{await fixture.close();}
});

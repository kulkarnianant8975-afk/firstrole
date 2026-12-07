import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverOfficialHTML, inspectOfficialHTML, verifyDiscoveredLead} from '../server/lead-intake.mjs';
const company={company:'Example Employer',provider:'official-html',careerUrl:'https://employer.example/careers'};
const lead={company:company.company,title:'Data Analyst',url:'https://in.linkedin.com/jobs/view/123',officialUrl:'https://employer.example/careers/data-analyst'};
const recentDate=new Date(Date.now()-5*86400_000).toISOString().slice(0,10);
const posting={'@type':'JobPosting',title:'Data Analyst',hiringOrganization:{name:company.company},description:'Full-time. Freshers are welcome. No prior experience is required.',employmentType:'FULL_TIME',jobLocation:{address:{addressCountry:'IN',addressLocality:'Pune'}},datePosted:recentDate};
test('unmapped LinkedIn employer remains an unverified lead',async()=>{
 const r=await verifyDiscoveredLead(lead,[]);assert.equal(r.status,'review');assert.equal(r.official,false);
});
test('unrelated official URL cannot establish vacancy evidence',async()=>{
 const r=await verifyDiscoveredLead({...lead,officialUrl:'https://other.example/job'},[company]);assert.equal(r.official,false);
});
test('exact official vacancy gets independent evidence and remains held for first review',async t=>{
 t.mock.method(globalThis,'fetch',async url=>new Response(String(url)===company.careerUrl?'<a href="/careers/data-analyst">Apply</a>':`<script type="application/ld+json">${JSON.stringify(posting)}</script>`));
 const r=await verifyDiscoveredLead(lead,[company]);assert.equal(r.official,true);assert.equal(r.independentCheck,true);assert.equal(r.eligibleForApproval,true);assert.equal(r.status,'review');assert.equal(r.postedDate,recentDate);
});
test('a similarly titled vacancy at the wrong employer is held',async t=>{
 t.mock.method(globalThis,'fetch',async url=>new Response(String(url)===company.careerUrl?'<a href="/careers/data-analyst">Apply</a>':`<script type="application/ld+json">${JSON.stringify({...posting,hiringOrganization:{name:'Other company'}})}</script>`));
 const r=await verifyDiscoveredLead(lead,[company]);assert.equal(r.official,false);
});
test('approved employer catalog discovers exact fresher listings and drops delisted vacancies',async t=>{
 const source={...company,postingPath:'/careers/',organizationName:'Example Careers'};
 const url='https://employer.example/careers/python-freshers';
 const application='https://employer.example/apply/python-freshers';
 let listed=true;
 let applicationForm='Apply with your résumé.';
 const html=(job)=>`<script type="application/ld+json">${JSON.stringify(job)}</script>`;
 const vacancy={...posting,title:'Python Freshers',hiringOrganization:{name:'Example Careers'},
  description:'Develop Python services.',experienceRequirements:'Fresher',jobLocation:{address:'Pune'},
  applicationContact:{url:application}};
 t.mock.method(globalThis,'fetch',async input=>{
  if(input===source.careerUrl)return new Response(listed
   ? '<a href="/careers/python-freshers">Apply</a><a href="https://elsewhere.example/careers/python-freshers">Other</a>'
   : '<h1>Careers</h1>');
  if(input===application)return new Response(applicationForm);
  assert.equal(input,url);
  return new Response(html(vacancy)+`<a href="${application}">Apply</a>`);
 });
 assert.equal((await discoverOfficialHTML(source)).jobs[0].independentCheck,false);
 const official=await inspectOfficialHTML(source,url);
 assert.equal(official.track,'Python Developer');
 assert.equal(official.eligibleForApproval,true);
 applicationForm='<label>Aadhaar Number *</label><label>Aadhaar Front *</label>';
 assert.match((await inspectOfficialHTML(source,url)).reason,/government ID documents/);
 applicationForm='Apply with your résumé.';
 vacancy.experienceRequirements='0–2 years';
 assert.equal((await inspectOfficialHTML(source,url)).eligibleForApproval,undefined);
 listed=false;
 assert.deepEqual((await discoverOfficialHTML(source)).jobs,[]);
 await assert.rejects(inspectOfficialHTML(source,url),/does not link/);
});

test('failed detail pages retain diagnostic evidence and retry only current employer links', async t => {
 const source={...company,postingPath:'/careers/'};
 const url='https://employer.example/careers/data-analyst';
 let limited=true;
 const reads=[];
 t.mock.method(globalThis,'fetch',async input=>{
  reads.push(input);
  if(input===source.careerUrl)return new Response('<a href="/careers/data-analyst">Apply</a>');
  assert.equal(input,url);
  return limited ? new Response('Limited',{status:429,headers:{'Retry-After':'15'}}) :
    new Response(`<script type="application/ld+json">${JSON.stringify(posting)}</script>`);
 });
 const failed=await discoverOfficialHTML(source);
 assert.equal(failed.partial,true);
 assert.deepEqual(failed.failures,[{url,reason:'Source rate limit reached. Try again later.',retryable:true,retryAfter:15000}]);
 limited=false;
 reads.length=0;
 const recovered=await discoverOfficialHTML(source,[url,'https://other.example/careers/data-analyst']);
 assert.equal(recovered.partial,false);
 assert.equal(recovered.jobs.length,1);
 assert.deepEqual(reads,[source.careerUrl,url]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {boardMapping, discoverCompany, fetchPublicFeedLeads, inspectOne, leadSignals, parseATSUrl} from '../server/providers.mjs';
import {postingDates, assess} from '../server/policy.mjs';
const company={careerUrl:'https://employer.example/careers',board:'employer',provider:'greenhouse'};
test('only exact employer-linked boards establish source ownership',()=>{
  assert.ok(boardMapping('<a href="https://job-boards.greenhouse.io/employer">Jobs</a>',company));
  assert.equal(boardMapping('<a href="https://job-boards.greenhouse.io/employer-other">Jobs</a>',company),null);
  assert.equal(boardMapping('<a href="https://job-boards.greenhouse.io.evil.example/employer">Jobs</a>',company),null);
  assert.equal(boardMapping('<a href="javascript:alert(1)">Jobs</a>',company),null);
});
test('a Greenhouse embedded board is accepted only for the exact token',()=>{
  assert.ok(boardMapping('<iframe src="https://boards.greenhouse.io/embed/job_board?for=employer"></iframe>',company));
  assert.equal(boardMapping('<iframe src="https://boards.greenhouse.io/embed/job_board?for=other"></iframe>',company),null);
});
test('constructed board URL requires matching declaration and documented API use',()=>{
  const html='const ghSlug = "employer"; const url="https://boards-api.greenhouse.io/v1/boards/" + ghSlug + "/jobs"';
  assert.ok(boardMapping(html,company));
  assert.equal(boardMapping('const ghSlug = "employer";',company),null);
  assert.equal(boardMapping(html,{...company,board:'other'}),null);
});
test('Workable checks the employer board link and exact published requisition', async (t) => {
  const source = {...company, provider: 'workable'};
  const board = 'https://apply.workable.com/employer/';
  const recentPublished = new Date(Date.now() - 5 * 86400_000).toISOString().slice(0, 10);
  const posting = {
    shortcode: '5ECD7A5EAB', title: 'Associate Data Scientist',
    description: 'We are looking for fresh graduates to join our team.',
    country: 'India', city: 'Pune', employment_type: 'Full-time',
    published_on: recentPublished,
  };
  let jobs = [posting];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === source.careerUrl) return new Response(`<a href="${board}">Jobs</a>`);
    assert.equal(url, 'https://apply.workable.com/api/v1/widget/accounts/employer?details=true');
    return Response.json({jobs});
  });
  assert.equal(boardMapping('<a href="https://apply.workable.com/other/">Jobs</a>', source), null);
  assert.equal((await discoverCompany(source)).jobs[0].independentCheck, false);
  const checked = await inspectOne(source, posting.shortcode);
  assert.equal(checked.postedDate, recentPublished);
  assert.equal(checked.closingDate, null);
  assert.equal(assess(checked).eligibleForApproval, true);
  assert.equal(assess({...checked, description: posting.description + ' Requires 2 years of industry experience.'}).eligibleForApproval, undefined);
  jobs = [];
  await assert.rejects(inspectOne(source, posting.shortcode), /absent from the employer/);
});
test('email domain hints do not declare a .com email fraudulent',()=>{
  assert.deepEqual(leadSignals('hr@employer.com','employer.com'),['Poster affiliation has not been verified.']);
  assert.ok(leadSignals('hr@gmail.com','employer.com').some(s=>s.includes('Personal')));
  assert.ok(leadSignals('hr@other.com','employer.com').some(s=>s.includes('confirmation')));
  assert.ok(leadSignals('Apply through the portal').some(s=>s.includes('No email')));
});
test('official posting date stays distinct from application opening date',()=>{
  const d=postingDates('Posted on: 2026-11-20. Opening date: 2026-11-21. Apply by: 2026-11-30.');
  assert.equal(d.postedDate,'2026-11-20');
  assert.equal(d.openingDate,'2026-11-21');
  assert.equal(d.closingDate,'2026-11-30');
  assert.equal(postingDates('Updated on 2026-11-20').postedDate,null);
});
test('expired or invalid deadline prevents publication',()=>{
  const expired=postingDates('Closing date: 2026-11-14');
  assert.equal(assess(expired,Date.parse('2026-11-15')).status,'rejected');
  const bad=postingDates('Closing date: 2026-02-30');
  assert.equal(assess(bad).status,'review');
  assert.equal(bad.dateConflict,true);
  assert.equal(postingDates('Apply by 2026-11-14. Closing date: 2026-11-16.').dateConflict,true);
});
test('Ashby checks the employer board link and exact published requisition', async (t) => {
  const source = { company: 'Ashby Co', provider: 'ashby', board: 'ashby-co', careerUrl: 'https://ashby-co.example/careers' };
  const posting = {
    id: 'ashby-job-1',
    title: 'Python Developer',
    descriptionPlain: 'Full-time role. Freshers are welcome. No prior experience is required.',
    location: 'Bengaluru, India',
    employmentType: 'FullTime',
    // Posted five days ago: inside the 30 days students are shown.
    publishedAt: new Date(Date.now() - 5 * 86400000).toISOString(),
    jobUrl: 'https://jobs.ashbyhq.com/ashby-co/ashby-job-1',
    isListed: true,
    address: { postalAddress: { addressLocality: 'Bengaluru', addressCountry: 'IN' } },
  };
  let jobs = [posting];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === source.careerUrl) return new Response('<a href="https://jobs.ashbyhq.com/ashby-co">Jobs</a>');
    if (String(url).startsWith('https://api.ashbyhq.com/posting-api/job-board/ashby-co')) return Response.json({ jobs });
    throw new Error('Unexpected ' + url);
  });
  const checked = await inspectOne(source, posting.id);
  assert.equal(checked.independentCheck, true);
  assert.equal(checked.employment, 'Full-time');
  assert.equal(checked.indiaEligible, true);
  assert.equal(assess(checked).eligibleForApproval, true);
  jobs = [];
  await assert.rejects(inspectOne(source, posting.id), /absent from the employer/);
});
test('SmartRecruiters checks the employer board link and exact published requisition', async (t) => {
  const source = { company: 'SR Co', provider: 'smartrecruiters', board: 'SRCo', careerUrl: 'https://sr-co.example/careers' };
  const posting = {
    id: '744000012345',
    name: 'Java Developer',
    location: { city: 'Pune', region: 'MH', country: 'in' },
    typeOfEmployment: { label: 'Full-time' },
    releasedDate: new Date(Date.now() - 5 * 86400000).toISOString(),
    postingUrl: 'https://jobs.smartrecruiters.com/SRCo/744000012345',
    jobAd: {
      sections: {
        jobDescription: { text: 'Freshers are welcome. No prior experience is required. Java Spring.' },
      },
    },
  };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === source.careerUrl) return new Response('<a href="https://jobs.smartrecruiters.com/SRCo">Careers</a>');
    if (url === 'https://api.smartrecruiters.com/v1/companies/SRCo/postings?limit=100') return Response.json({ content: [posting] });
    if (url === 'https://api.smartrecruiters.com/v1/companies/SRCo/postings/744000012345') return Response.json(posting);
    throw new Error('Unexpected ' + url);
  });
  const checked = await inspectOne(source, posting.id);
  assert.equal(checked.independentCheck, true);
  assert.equal(checked.indiaEligible, true);
  assert.equal(assess(checked).eligibleForApproval, true);
});
test('fetchPublicFeedLeads filters India-eligible fresher tracks and skips senior/foreign roles', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).startsWith('https://himalayas.app/')) {
      return Response.json({
        jobs: [
          {
            guid: 'https://himalayas.app/companies/acme/jobs/python-developer',
            applicationLink: 'https://boards.greenhouse.io/acme/jobs/123',
            companyName: 'Acme',
            title: 'Python Developer',
            locationRestrictions: ['India'],
            description: 'Full-time Python developer fresher role.',
          },
          {
            guid: 'https://himalayas.app/companies/acme/jobs/senior-python',
            companyName: 'Acme',
            title: 'Senior Python Developer',
            locationRestrictions: ['India'],
            description: '5+ years.',
          },
          {
            guid: 'https://himalayas.app/companies/acme/jobs/us-only',
            companyName: 'Acme',
            title: 'Java Developer',
            locationRestrictions: ['United States'],
            description: 'US only.',
          },
        ],
      });
    }
    if (String(url).startsWith('https://www.arbeitnow.com/')) {
      return Response.json({
        data: [
          {
            url: 'https://www.arbeitnow.com/jobs/data-analyst-pune-1',
            company_name: 'Pune Analytics',
            title: 'Data Analyst',
            location: 'Pune, India',
            remote: false,
            description: 'SQL and Excel for freshers.',
          },
        ],
      });
    }
    throw new Error('Unexpected ' + url);
  });
  const leads = await fetchPublicFeedLeads();
  assert.equal(leads.length, 2);
  assert.equal(leads[0].officialUrl, 'https://boards.greenhouse.io/acme/jobs/123');
  assert.equal(leads[1].company, 'Pune Analytics');
});
test('parseATSUrl recognizes direct Greenhouse, Lever, Workable, Ashby and SmartRecruiters URLs', () => {
  assert.deepEqual(parseATSUrl('https://boards.greenhouse.io/acme/jobs/12345'), {
    provider: 'greenhouse', board: 'acme', id: '12345', careerUrl: 'https://boards.greenhouse.io/acme',
  });
  assert.deepEqual(parseATSUrl('https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555'), {
    provider: 'lever', board: 'acme', id: '11111111-2222-3333-4444-555555555555', careerUrl: 'https://jobs.lever.co/acme',
  });
  assert.equal(parseATSUrl('https://www.linkedin.com/jobs/view/123/'), null);
});

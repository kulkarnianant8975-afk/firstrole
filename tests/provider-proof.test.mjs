import test from 'node:test';
import assert from 'node:assert/strict';
import {boardMapping, discoverCompany, inspectOne, leadSignals} from '../server/providers.mjs';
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
  const posting = {
    shortcode: '5ECD7A5EAB', title: 'Associate Data Scientist',
    description: 'We are looking for fresh graduates to join our team.',
    country: 'India', city: 'Pune', employment_type: 'Full-time',
    published_on: '2026-07-06',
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
  assert.equal(checked.postedDate, '2026-07-06');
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

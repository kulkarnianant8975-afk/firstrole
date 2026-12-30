export const POLICY_VERSION = "strict-fresher-2";
export const MAX_AGE = 24 * 60 * 60 * 1000;
// The tracks the owner cares about most: their leads, companies and page reads go first.
export const PRIORITY_TRACKS = ["Data Science", "Data Analyst"];
export const TRACKS = [
  "Java Developer",
  "Python Developer",
  "Data Science",
  "Data Analyst",
  // General software roles that name no language ("Associate Software Engineer").
  "Software Engineer",
  ".NET Developer",
  // Frontend and full-stack JavaScript: React, Angular, Vue, Node, MERN/MEAN.
  "Web Developer",
  // Manual and automation software testing, QA and SDET.
  "Software Tester",
];
// Developer students can apply for general software roles too.
const DEVELOPER_TRACKS = ["Java Developer", "Python Developer", ".NET Developer", "Web Developer"];
export function trackFits(jobTrack, preferredTrack) {
  if (!preferredTrack) return true;
  return jobTrack === preferredTrack ||
    (jobTrack === "Software Engineer" && DEVELOPER_TRACKS.includes(preferredTrack));
}
export function plain(html = "") {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    // Numeric codes such as "5&#43; years" (5+ years) must read as the character.
    .replace(/&#(\d{1,7});/g, (code, n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(Number(n)) : code))
    .replace(/&#x([0-9a-f]{1,6});/gi, (code, n) => (parseInt(n, 16) > 0 && parseInt(n, 16) <= 0x10ffff
      ? String.fromCodePoint(parseInt(n, 16)) : code))
    .replace(/\s+/g, " ")
    .trim();
}
// Titles that mention a track but are not engineering or analysis jobs.
const notTrackWork =
  /\b(?:recruit\w*|talent acquisition|trainer|instructor|faculty|teacher|tutor|mentor|writer|content|evangelist|advocate)\b/;
const notDeveloperWork =
  /\b(?:sales|marketing|support|customer success|business development|operations|ops)\b/;
// Developer and engineer titles that can fit a Java or Python fresher.
const softwareTitle =
  /\b(?:software|backend|back.end|full.?stack|application|web)\s+(?:developer|engineer|programmer|development engineer)\b|\bsde\b|\bprogrammer\b|\b(?:junior|jr\.?|trainee|associate|graduate|fresher|entry.level)\s+(?:software\s+)?(?:developer|engineer|programmer)\b|\b(?:developer|programmer|software)\s+(?:trainee|fresher)\b|\b(?:engineer\s+trainee|trainee\s+engineer|graduate\s+engineer)\b/;
// "Graduate Engineer Trainee" and "Associate Engineer" are mostly mechanical or
// civil jobs, so a title without a software word needs computer work in the text.
const softwareWord = /software|developer|programmer|\bsde\b|backend|back.end|full.?stack|\bweb\b|application/;
const computerWork =
  /\b(?:software|computer science|information technology|programming|coding|developer|java|python|sql|cse|mca|bca)\b|\bb\.?\s?(?:tech|e)\.?\s*\(?(?:cs|cse|it)\b/;
// The two data tracks are the owner's first priority (PRIORITY_TRACKS), so their
// titles are read widely. Data Science: data scientists, AI and ML engineering,
// data engineering. Data Analyst: analysis, BI, reporting and SQL work.
// "AI Security Engineer" and "AI Product ..." are not; neither is "Data Network Engineer".
const aiTitle =
  /\b(?:ai|ml|ai\s*\/\s*ml|ml\s*\/\s*ai|gen\s*ai|generative\s+ai|artificial\s+intelligence|deep\s+learning|nlp|llm|computer\s+vision|mlops)\s+(?:engineer|developer|trainee|associate|scientist|researcher|analyst|programmer)\b|\bprompt\s+engineer\b/;
// "Decision Scientist" is the entry title at analytics firms such as Mu Sigma.
const dataScienceTitle = /data\s*(?:scientist|science)|machine learning|\b(?:decision|applied)\s+scientist\b/;
const dataEngineerTitle = /\b(?:big\s+)?data\s+engineer(?:ing)?\b(?!\s*(?:team\s+)?(?:lead|manager))|\bbig\s+data\s+developer\b/;
// ETL, warehouse and Spark work is data engineering unless the title is another stack's ("Java ETL Developer").
const dataPlatformTitle = /\b(?:etl|data\s*warehouse|dwh|databricks|snowflake|pyspark|spark|hadoop)\s+(?:developer|engineer)\b/;
const namesAppStack = /\b(?:java|php|react|angular|node(?:\.?js)?|android|ios|full.?stack|c#)\b|\.net\b/;
const biTitle =
  /\bpower\s*bi\b|\btableau\b|\bqlik(?:view|sense)?\b|\blooker\b|\b(?:msbi|ssis|ssrs|ssas)\b|\bbi\s+(?:developer|analyst|engineer)\b|\bbusiness\s+data\s+analyst\b/;
// "Data Analytics Trainee", "Analytics Associate", "Trainee - Analytics", "Reporting
// Analyst", "Statistical Programmer".
const dataAnalystTitle =
  /data\s*analy(?:st|tics)|business intelligence|\banalytics\s+(?:analyst|engineer|associate|trainee|developer|fresher)\b|\b(?:trainee|associate|junior|jr\.?|graduate|fresher)\s*[-–,:]?\s*analytics\b|\b(?:reporting|insights?|product|database)\s+analyst\b|\bstatistic(?:ian|al\s+(?:analyst|programmer))\b/;
// SQL and database development is analyst work unless the title names another stack ("Java/SQL Developer").
const sqlTitle = /\b(?:pl\s*\/?\s*)?sql(?:\s+server)?\s+developer\b|\bdatabase\s+developer\b|\bsql\s+analyst\b/;
const namesAnotherStack = /\b(?:java|python|php|react|angular|node(?:\.?js)?|android|ios|full.?stack|web|software|c#|erp|sap|oracle\s+(?:ebs|apps|fusion))\b|\.net\b/;
// An "Analyst" (or MIS) title is a data job when the work is done with data tools.
// Two different tools must be named; these kinds of analyst are other work.
const otherAnalyst =
  /\b(?:programmer|systems?|technical|application|apps?|support|service|help\s?desk|security|soc|cyber|network|financial|finance|credit|equity|investment|compliance|quality|qa|test|hr|oracle|sap|salesforce|malware|threat|fraud|aml|kyc|claims|process|legal|tax|audit|accounts?)\b/;
const dataTools = [/\bsql\b/, /\bexcel\b/, /\bpower\s*bi\b/, /\btableau\b/, /\bpython\b/, /\bdashboards?\b/, /\bdata\s+(?:analysis|analytics|visuali[sz]ation|cleaning|modell?ing)\b/, /\bstatistic\w*\b/, /\breports?\b|\breporting\b/];
const usesDataTools = (text) => dataTools.filter((tool) => tool.test(text)).length >= 2;
// Our other stacks, by title. A role word is needed so "React course" is not a job.
const roleWord = /developer|engineer|programmer|fresher|trainee|associate|graduate|intern/;
const dotnetTitle = /(?:^|[^a-z])(?:\.net|dotnet|asp\.net|c#)(?![a-z])/;
const webTitle = /\b(?:react(?:\.?js)?|angular(?:js)?|vue(?:\.?js)?|javascript|typescript|node(?:\.?js)?|next\.?js|mern|mean|front.?end|ui developer|web developer|full.?stack)\b/;
const testingTitle = /\b(?:software\s+test\w*|qa|quality\s+assurance|quality\s+analyst|sdet|tester|testing|test\s+(?:engineer|analyst|automation|executive))\b/;
const softwareTesting = /\b(?:software|selenium|test cases?|manual testing|automation testing|jira|bugs?|defects?|sdlc|stlc|web|mobile app|api testing|postman|cypress|playwright)\b/;
// Titles and descriptions built on a stack we do not cover.
const otherStackTitle =
  /\b(?:php|laravel|\.net|dotnet|c#|asp|react|angular|vue|node(?:\.?js)?|mern|mean|flutter|android|ios|swift|kotlin|golang|go developer|ruby|rails|salesforce|sap|wordpress|shopify|magento|unity|unreal|drupal|servicenow|mainframe|cobol|test|tester|testing|qa|quality|automation|devops|cloud|network|security|sre|embedded|firmware|ui|ux|designer|frontend|front.end)\b/;
const otherStackText =
  /\b(?:php|laravel|\.net|c#|asp\.net|node\.?js|react(?:\.?js)?|angular|vue(?:\.?js)?|flutter|android|ios|swift|kotlin|golang|ruby on rails|salesforce|sap abap|wordpress|magento)\b/;
export function roleFor(title, description = "") {
  const s = title.toLowerCase(),
    d = description.toLowerCase();
  if (notTrackWork.test(s)) return null;
  if (dataScienceTitle.test(s) || aiTitle.test(s) || dataEngineerTitle.test(s) || (dataPlatformTitle.test(s) && !namesAppStack.test(s)))
    return "Data Science";
  if (dataAnalystTitle.test(s) || biTitle.test(s) || (sqlTitle.test(s) && !namesAnotherStack.test(s)))
    return "Data Analyst";
  // "Associate Business Analyst" is a data job when the work is SQL, Excel or BI.
  if (/\bbusiness\s+analyst\b/.test(s) && /\b(?:sql|excel|power\s*bi|tableau|python|dashboards?|data analysis)\b/.test(d))
    return "Data Analyst";
  // "Junior Analyst – Data Process": an analyst title whose work is data tools.
  if (/\banalyst\b/.test(s) && /\bdata\b/.test(s) && /\b(?:sql|excel|power\s*bi|tableau|python|dashboards?|reports?)\b/.test(d))
    return "Data Analyst";
  // "Analyst", "Research Analyst", "MIS Executive": data work when two data tools are named.
  if ((/\banalyst\b/.test(s) || /\bmis\b/.test(s)) && !otherAnalyst.test(s) && usesDataTools(d))
    return "Data Analyst";
  if (testingTitle.test(s) && !/\b(?:manufactur|automotive|mechanical|civil|electrical|pharma|food|textile|chemical|lab)\w*/.test(s) &&
      (/software|qa\b|sdet|manual|automation|selenium|web|app/.test(s) || softwareTesting.test(d)))
    return "Software Tester";
  if (notDeveloperWork.test(s)) return null;
  // Django, Flask and FastAPI are Python frameworks; Spring is Java's.
  if (/\b(?:python|django|flask|fastapi)\b/.test(s) && /developer|engineer|fresher|trainee|associate|graduate/.test(s))
    return "Python Developer";
  if (/\b(?:java|spring\s*boot)\b/.test(s) && /developer|engineer|fresher|trainee|associate|graduate/.test(s))
    return "Java Developer";
  if (dotnetTitle.test(s) && roleWord.test(s)) return ".NET Developer";
  if (webTitle.test(s) && roleWord.test(s) && !/\b(?:php|laravel|wordpress|shopify|magento|drupal)\b/.test(s) &&
      !(/full.?stack|web developer/.test(s) && /\b(?:php|laravel|wordpress)\b/.test(d))) {
    // A full-stack job built on Java or Python belongs to that track.
    if (/full.?stack/.test(s) && /\bjava\b/.test(d)) return "Java Developer";
    if (/full.?stack/.test(s) && /\bpython\b/.test(d)) return "Python Developer";
    return "Web Developer";
  }
  if (!softwareTitle.test(s)) return null;
  if (!softwareWord.test(s) && !computerWork.test(d)) return null;
  if (/\bjava\b/.test(d)) return "Java Developer";
  if (/\bpython\b/.test(d)) return "Python Developer";
  if (/(?:^|[^a-z])(?:\.net|asp\.net|c#)(?![a-z])/.test(d) && !otherStackTitle.test(s)) return ".NET Developer";
  if (/\b(?:react(?:\.?js)?|angular|vue(?:\.?js)?|node\.?js|javascript)\b/.test(d) && !otherStackTitle.test(s) &&
      !/\b(?:php|laravel|wordpress)\b/.test(d)) return "Web Developer";
  // Other stacks (PHP, mobile, Salesforce, SAP...) are not ours.
  if (otherStackTitle.test(s) || otherStackText.test(d)) return null;
  return "Software Engineer";
}

// Genuine employers do not charge freshers money or keep their documents, and a
// bond can tie a fresher to one company for years. Such jobs are never shown.
const candidatePays = new RegExp([
  String.raw`\b(?:registration|training|joining|placement|certification|security|interview|application|onboarding|documentation|verification|kit|laptop|refundable|caution)\s+(?:fees?|charges|deposit)\b`,
  String.raw`\b(?:candidates?|applicants?|you|students?|freshers?)\s+(?:will\s+)?(?:have to|must|need to|needs to|should|are required to|is required to)\s+(?:pay|deposit)\b`,
  String.raw`\bpay\s+(?:a\s+|an\s+|the\s+)?(?:one.time\s+|nominal\s+|small\s+|refundable\s+)?(?:fees?|deposit)\b`,
  String.raw`\b(?:submit|deposit|keep|retain|hold|surrender)\w*\s+(?:your\s+|the\s+|all\s+)?original\s+(?:certificates?|documents?|mark.?sheets?|degree)`,
].join("|"), "gi");
const bond =
  /\b(?:(?:service|employment|training)\s+bond|bond\s+(?:of|for)\s+(?:\d|one|two|three)|(?:\d+(?:\.\d+)?|one|two|three)\s*[-\s]?\s*(?:years?|yrs?|months?)\s+(?:service\s+)?bond|sign\s+(?:a\s+)?bond|bond\s+(?:agreement|amount|period)|bond\s*[:–-]\s*(?:\d|one|two|three)|service\s+agreement)\b/gi;
const denied = /\b(?:no|not|never|without|zero|nil|free of|don'?t|do not|does not|doesn'?t|won'?t|will not|neither|nor)\b[^.]{0,30}$/i;
const employerPays = /reimburs|paid by (?:the )?company|company (?:will )?(?:pays?|bears?|sponsors?)|sponsored|free of cost/i;
export function paymentDemand(text = "") {
  const t = String(text);
  for (const pattern of [candidatePays, bond]) {
    for (const match of t.matchAll(pattern)) {
      const start = match.index, end = start + match[0].length;
      const before = t.slice(Math.max(0, start - 50), start);
      const after = t.slice(end, end + 40);
      if (denied.test(before) || employerPays.test(before + match[0] + after) ||
          /^\s*[:\-–]?\s*(?:no|nil|none|not applicable|n\/a)\b/i.test(after))
        continue;
      return pattern === bond
        ? `The job asks for a bond or service agreement ("${match[0].trim()}"). 1St-Role does not list such jobs.`
        : `The job asks candidates to pay money or hand over original documents ("${match[0].trim()}"). Genuine employers do not charge freshers.`;
    }
  }
  return null;
}
// Each phrase must state fresher eligibility on its own. Bare mentions such as
// "new graduates" or "for freshers" also appear in senior and negated text.
const zero =
  /\b(?:freshers?\s+(?:are\s+)?(?:welcome|eligible|can apply|may apply)|(?:open to|ideal for|suitable for)\s+(?:freshers?|(?:fresh|recent|new)\s+graduates?)|fresher\s+candidates?|experience\s*:\s*freshers?(?!\s*(?:\/|or\b|and\b))\b|(?:looking for|seeking|hiring)\s+(?:[\w-]+\s+){0,6}(?:freshers|(?:fresh|recent)\s+graduates?)(?:\s+to join)?|if you are a recent graduate or in your final year|(?:fresh|recent|new)\s+graduates?\s+(?:or\s+[^.]{0,70}?\s+)?(?:are\s+)?(?:welcome|eligible|encouraged\s+to\s+apply|can\s+apply|may\s+apply)|graduate\s+(?:engineer\s+)?trainee|campus\s+(?:hire|hiring|drive|placement)|off[- ]campus\s+(?:hiring|drive)|202[4-7]\s*(?:batch|pass[- ]?outs?|graduates)|no\s+(?:prior\s+|professional\s+|work\s+)?experience\s+(?:is\s+)?(?:required|necessary|needed|mandatory)|zero\s+(?:years?\s+(?:of\s+)?)?(?:professional\s+|work\s+)?experience|0\s*(?:years?|yrs?)(?:\s+of)?\s*(?:(?:professional|work|industry)\s+)?experience|0\s*(?:[-–—]|to)\s*1\s*(?:years?|yrs?)|experience(?:\s+required)?\s*[:\-–]?\s*0\s*(?:[-–—]|to)\s*1(?!\d|\.\d))\b/i;
// Accept unambiguous calendar dates from official listing text only.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
// The ways career pages write a date: 2026-11-24, 24/11/2026, 11/24/2026, 24-11-2026,
// 24 Nov 2026, 24th November, 2026, November 24, 2026.
const DATE = String.raw`(\d{4}-\d{2}-\d{2}(?![\dT])|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+${MONTH},?\s+\d{4}|${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})`;
const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
// One written date as YYYY-MM-DD. "invalid" for impossible dates; null when the
// day and month cannot be told apart (05/06/2026).
function readDate(text) {
  const t = text.trim().toLowerCase();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  let value;
  if (m) value = iso(m[1], m[2], m[3]);
  else if ((m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a > 12 && b <= 12) value = iso(m[3], b, a);
    else if (b > 12 && a <= 12) value = iso(m[3], a, b);
    else if (a === b) value = iso(m[3], a, b);
    else return a > 12 && b > 12 ? "invalid" : null;
  } else {
    const month = MONTHS.findIndex((name) => t.includes(name)) + 1;
    const day = Number(t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b(?!\d)/)?.[1]);
    const year = t.match(/\b(\d{4})\b/)?.[1];
    if (!month || !day || !year) return null;
    value = iso(year, month, day);
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? value : "invalid";
}
// Every valid date written anywhere in the text, as YYYY-MM-DD.
// A date like 09/12/2026 counts as both 9 December and 12 September: this only
// checks that a date someone read off the page is really there.
export function datesIn(text = "") {
  const found = new Set();
  for (const [, written] of String(text).matchAll(new RegExp(DATE, "gi"))) {
    const value = readDate(written);
    const both = written.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    const options = value === null && both ? [iso(both[3], both[2], both[1]), iso(both[3], both[1], both[2])] : [value];
    for (const option of options)
      if (option && option !== "invalid" && new Date(Date.parse(option)).toISOString().slice(0, 10) === option) found.add(option);
  }
  return found;
}
export function postingDates(description) {
  function extract(label) {
    const written = Array.from(description.matchAll(
      new RegExp(label + String.raw`\s*[:\-–]?\s*` + DATE, "gi"),
    ), (match) => readDate(match[1]));
    const values = written.filter((value) => value !== null);
    if (!values.length) return { value: null, conflict: false };
    const value = values[0];
    const conflict = value === "invalid" || values.some((candidate) => candidate !== value);
    return { value: conflict ? null : value, conflict };
  }

  const opening = extract(String.raw`\b(?:applications open(?: on)?|opening date)`);
  const posted = extract(String.raw`\b(?:posted on|posting date|date posted|posted date|date opened|published on|posted)`);
  const closing = extract(String.raw`\b(?:apply by|application deadline|closing date|applications close(?: on)?|last date(?: to apply)?(?: is)?)`);
  return {
    postedDate: posted.value,
    openingDate: opening.value,
    closingDate: closing.value,
    dateConflict: posted.conflict || opening.conflict || closing.conflict ||
      Boolean(opening.value && closing.value && opening.value > closing.value),
  };
}

// "Posted 3 days ago", "Posted 1mo ago", "Reposted 2 weeks ago": how many days ago
// the page says the job was posted, or null when it does not say. Only a line
// about posting counts ("founded 5 years ago" does not). A month is 30 days and
// one more, so "a month ago" is already past the 30 days a job is shown; "30+
// days" and "over a week" count one day more than the number. A bare "3m" could
// be minutes or months and is not read. conflict: the text gives two different ages.
const POSTED_AGO = /\b(?:re-?posted|posted|published|listed|opened|added)\s*(?:on\s*)?[:\-–]?\s*(?:(?<more>over|more than)\s+|about\s+|around\s+|almost\s+)?(?:(?<word>today|just now|yesterday)|(?<count>\d{1,3}|an?|one|a few|few)\s*(?<plus>\+)?\s*(?<unit>seconds?|secs?|minutes?|mins?|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mths?|mos?|years?|yrs?|y)\s+ago)\b/gi;
export function relativePosted(text) {
  const ages = Array.from(String(text || "").matchAll(POSTED_AGO), ({ groups }) => {
    if (groups.word) return /yesterday/i.test(groups.word) ? 1 : 0;
    const count = /^\d/.test(groups.count) ? Number(groups.count) : /few/i.test(groups.count) ? 3 : 1;
    const unit = groups.unit.toLowerCase();
    const days = /^(?:s|h|mi)/.test(unit) ? 0 : /^d/.test(unit) ? count : /^w/.test(unit) ? count * 7
      : /^m/.test(unit) ? count * 30 + 1 : count * 365;
    return days + (groups.plus || groups.more ? 1 : 0);
  });
  if (!ages.length) return null;
  return { days: Math.max(...ages), conflict: new Set(ages).size > 1 };
}
// The India date that many days before now.
export const indiaDateDaysAgo = (days, now = Date.now()) =>
  new Date(now + 330 * 60_000 - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

// "0–1 years" is the usual Indian way to say freshers can apply. "0–2 years" and
// "0–3 years" also take freshers (the owner's decision of 30 Dec 2026: most
// entry-level data jobs are written as 0–3); students see those jobs marked with
// their range in their own section. Wider ranges (0–4 years and up) stay held.
const zeroToOne = /\b0\s*(?:[-–—]|to)\s*1\s*(?:years?|yrs?)\b/gi;
const zeroToTwo = /\b0\s*(?:[-–—]|to)\s*2\s*(?:years?|yrs?)\b/gi;
const zeroToThree = /\b0\s*(?:[-–—]|to)\s*3\s*(?:years?|yrs?)\b/gi;
// An upper limit on experience with no lower one takes freshers too: "up to 2
// years of experience", "less than 1 year of relevant experience". The word
// experience must follow, so "probation of up to 1 year" does not count.
const AT_MOST = String.raw`(?:up\s*to|less\s+than|under|below|at\s+most|not\s+more\s+than|max(?:imum)?(?:\s+of)?)`;
const atMostOne = new RegExp(String.raw`\b${AT_MOST}\s*(?:1|one)\s*(?:years?|yrs?)(?:\s+of)?\s+(?:[\w-]+\s+){0,2}?experience\b`, "i");
const atMostTwo = new RegExp(String.raw`\b${AT_MOST}\s*(?:2|two)\s*(?:years?|yrs?)(?:\s+of)?\s+(?:[\w-]+\s+){0,2}?experience\b`, "i");
const atMostThree = new RegExp(String.raw`\b${AT_MOST}\s*(?:3|three)\s*(?:years?|yrs?)(?:\s+of)?\s+(?:[\w-]+\s+){0,2}?experience\b`, "i");
// The widest range the text gives: "0-3", "0-2" or null (0–1 years, or none).
export function experienceBand(text = "") {
  const t = plain(text);
  if (/\b0\s*(?:[-–—]|to)\s*3\s*(?:years?|yrs?)\b/i.test(t) || atMostThree.test(t)) return "0-3";
  return /\b0\s*(?:[-–—]|to)\s*2\s*(?:years?|yrs?)\b/i.test(t) || atMostTwo.test(t) ? "0-2" : null;
}
// Jobs shown to students with their range marked.
export const WIDER_BANDS = ["0-2", "0-3"];
// The experience field a hiring system keeps apart from the description, as years:
// "0-02 Years" → {min:0,max:2}, "Fresher" → {min:0,max:0}, "3+ yrs" → {min:3,max:null},
// "6 months - 1 year" → {min:0.5,max:1}. null when it cannot be read.
export function experienceRange(value) {
  const text = String(value ?? "").toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const inYears = (number, unit, fallback) => /^month/.test(unit || fallback || "") ? Number(number) / 12 : Number(number);
  const unit = String.raw`(months?|years?|yrs?)?`;
  const range = text.match(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*${unit}\s*(?:-|to)\s*(\d+(?:\.\d+)?)\s*${unit}`));
  if (range) {
    const min = inYears(range[1], range[2], range[4]), max = inYears(range[3], range[4]);
    return min <= max && max <= 50 ? { min, max } : null;
  }
  const open = text.match(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*${unit}\s*(?:\+|plus|and above|or more|onwards)`)) ||
    text.match(new RegExp(String.raw`(?:minimum|min\.?|at least|above|more than)\s*(\d+(?:\.\d+)?)\s*${unit}`));
  if (open) return { min: inYears(open[1], open[2]), max: null };
  const one = text.match(new RegExp(String.raw`^(?:experience\s*:?\s*)?(\d+(?:\.\d+)?)\s*${unit}$`));
  if (one) return { min: inYears(one[1], one[2]), max: inYears(one[1], one[2]) };
  if (/\bfreshers?\b|\bno experience\b/.test(text) && !/\d/.test(text) && !/\bexp/.test(text.replace(/no experience/g, "")))
    return { min: 0, max: 0 };
  return null;
}
const years = (n) => `${Math.round(n * 10) / 10} ${n === 1 ? "year" : "years"}`;

// Fail closed on ranges, contradictory clauses, written numbers and months.
// Human review cannot override these rules.
// "Freshers with at least 6 months of relevant training are eligible": a training
// course is not work experience, and is what a fresher from an institute has.
// A few words may come between ("6 months of relevant Software Testing training"),
// but never a word that makes it work ("6 months of experience in training").
const trainingMonths = /\b\d{1,2}\s*months?\s+(?:of\s+)?(?:(?!experience|work|working|professional|industry|job)[\w-]+\s+){0,4}?(?:training|coaching|course(?:work)?)\b/gi;
// "Up to 1 year of experience" and "less than 1 year" are the same as 0–1 years;
// "up to 2 years" and "less than 2 years", 0–2; "up to 3 years", 0–3.
const upToOne = new RegExp(String.raw`\b${AT_MOST}\s*(?:1|one)\s*(?:years?|yrs?)\b`, "gi");
const upToTwo = new RegExp(String.raw`\b${AT_MOST}\s*(?:2|two)\s*(?:years?|yrs?)\b`, "gi");
const upToThree = new RegExp(String.raw`\b${AT_MOST}\s*(?:3|three)\s*(?:years?|yrs?)\b`, "gi");
export function experienceConflict(text) {
  const t = text.replace(zeroToOne, " zerotoone ").replace(zeroToTwo, " zerototwo ").replace(zeroToThree, " zerotothree ")
    .replace(upToOne, " zerotoone ").replace(upToTwo, " zerototwo ").replace(upToThree, " zerotothree ")
    .replace(trainingMonths, " training ");
  const numeric =
    /\b(?:[1-9]\d?(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|several|many|multiple)\s*(?:\+|-?\s*plus|[-–—]\s*\d+|or more)?\s*(?:years?|yrs?|months?)\b.{0,65}\b(?:experience|work|professional|industry|building|developing|working)\b|\bexperience\b.{0,35}\b(?:[1-9]\d?|one|two|three|four|five)\s*\+?\s*(?:years?|yrs?|months?)\b|\b0\s*\+\s*(?:years?|yrs?)|\b0\s*[-–—to]+\s*[1-9]\d?\s*(?:years?|yrs?|months?)|\b(?:past|last)\s+decade\b|\b(?:not\s+(?:[\w-]+\s+){0,3}(?:freshers?|(?:fresh|recent|new)\s+graduates?)|no\s+freshers|freshers?\s+(?:candidates?\s+)?(?:are\s+|need\s+|should\s+|will\s+)?(?:not|need not|cannot|can't)|campus\s+(?:hire|hiring|drive|placement)s?\s+(?:is|are)\s+not|lateral\s+(?:hires?|hiring|candidates)\s+only|experienced\s+(?:candidates|professionals|hires)\s+only)\b/gi;
  if (numeric.test(t))
    return "Experience requirements or a mixed range need review; hidden from students.";
  // "Freshers / Experienced" (however it is spelt) is one opening for everyone, not a fresher job.
  if (/\bfreshers?\s*(?:\/|\bor\b|&|\band\b|,)\s*(?:\w+\s+)?exp[a-z]*\b|\bexp[a-z]*(?:\s+candidates)?\s*(?:\/|\bor\b|&|\band\b|,)\s*freshers?\b/i.test(t))
    return "Open to freshers and experienced candidates alike; hidden from students.";
  const experienceText = t.replace(
    /\bno\s+(?:prior\s+|professional\s+|work\s+)?experience\s+(?:is\s+)?(?:required|necessary)\b/gi,
    "",
  );
  if (
    /\b(?:must|required|mandatory)\b.{0,50}\b(?:prior|previous|professional|industry|commercial|hands.on|internship)\s+experience\b|\b(?:prior|previous|professional|industry|commercial|internship)\s+experience\b.{0,40}\b(?:must|required|mandatory)\b/i.test(
      experienceText,
    )
  )
    return "A mandatory experience condition may conflict with fresher eligibility.";
  return null;
}

// Titles worth a staff check: IT work in or near our tracks, never
// mechanical, sales or hardware roles that share words like "engineer".
const itTitle =
  /\b(?:software|developer|programmer|sde|backend|back-end|full.?stack|python|java|data|analyst|analytics|machine learning|ml|ai|scientist|business intelligence|bi|power bi|tableau|sql|artificial intelligence|deep learning|nlp|llm|gen ai|data engineer|databricks|trainee|graduate engineer|associate engineer|dotnet|c#|react|angular|vue|javascript|node|frontend|front-end|mern|mean|web|qa|sdet|tester|testing|test engineer|quality assurance)\b|\.net\b/i;
const notItTitle =
  /\b(?:mechanical|civil|electrical|hvac|chassis|structural|automotive|piping|plumbing|cad|catia|solidworks|manufacturing|production|maintenance|site engineer|sales|account executive|marketing|clearance|handler|animator|artist|game|gpu|hardware|vlsi|rtl|emulation|embedded|firmware|asic|analog|rf|teacher|trainer|recruit\w*)\b/i;
export function outsideTracks(title = "") {
  return !itTitle.test(title) || notItTitle.test(title);
}

export const indiaPlace =
  /\b(?:india|bengaluru|bangalore|mumbai|pune|hyderabad|chennai|gurgaon|gurugram|noida|delhi|ncr|kolkata|ahmedabad|jaipur|kochi|cochin|indore|chandigarh|mohali|coimbatore|nagpur|nashik|aurangabad|thane|mysore|mysuru|bhubaneswar|lucknow|vadodara|surat|trivandrum|thiruvananthapuram|visakhapatnam|vizag|bhopal|goa|maharashtra|karnataka|telangana|tamil nadu|kerala|gujarat|haryana|uttar pradesh|west bengal|rajasthan|madhya pradesh|andhra pradesh|odisha|punjab|parbhani|nanded|latur|solapur|kolhapur)\b/i;
// A level above the first in a title: "Engineer II", "SDE-III", "Development Engineer 3".
// "Developer - 3 openings" is a count, not a level.
export const levelledTitle =
  /\b(?:engineer|developer|analyst|scientist|sde)\s*[-–]?\s*(?:ii|iii|iv|v|[2-9])\b(?!\s*(?:openings?|positions?|vacanc\w*|posts?|nos?\b|years?|yrs?))/i;
// Mid-level and senior markers in a title: "Staff", "Engineer II", "Development Engineer 3".
const experiencedTitle =
  /\b(?:senior|sr\.?|lead|leader|principal|manager|staff|architect|director|head|vp)\b/i;
// Search results for fresher keywords are often guides, salary pages and listicles.
const articleTitle =
  /\b(?:how to|salary|salaries|resume|cv format|interview questions|roadmap|guide|tips|training|course|certification|learning path|career path|become an?|what is|syllabus|companies hiring|top|vacancies|jobs\s+(?:in|for)|fresher jobs|skills (?:do|you)|^(?:what|which|why|where)|\d+\+?\s+(?:\w+\s+){0,3}jobs)\b|\?/i;
// A range above "0–1 years" written into the title, e.g. "0 to 2 years of experience".
const experienceInTitle = /\b(?:0\s*(?:[-–—]|to)\s*(?:[2-9]|1\d)|[1-9]\d*\s*\+?\s*(?:[-–—]|to)?\s*\d*)\s*(?:years?|yrs?)\b/i;
// Why a lead from a job alert or web search should not reach the staff queue.
// Job-advertising platforms and staffing firms post vacancies for other, unnamed
// employers, so their name is not the employer's.
export const recruiterCompany = /\b(?:joveo|appcast|recruitics|pandologic|talent\.com|jobget|ziprecruiter|careerbuilder|randstad|adecco|teamlease|quess\s+corp|manpowergroup|kelly\s+services|allegis|teksystems|careernet|ciel\s+hr|staffing|recruitment|recruiters|placements?\s+(?:services|consultants?|consultancy|agency)|hr\s+(?:solutions|services|consultants?|consultancy)|manpower\s+(?:services|consultants?|consultancy|solutions))\b/i;

export function leadExclusion({ title = "", location = "", company = "" } = {}) {
  if (recruiterCompany.test(company || ""))
    return "Posted by a job-advertising or staffing company, not the employer.";
  if (experiencedTitle.test(title) || levelledTitle.test(title) || /\b(?:intern|internship)\b/i.test(title))
    return "Alert title indicates an experienced role or internship.";
  if (articleTitle.test(title)) return "This is an article or course page, not a vacancy.";
  if (experienceInTitle.test(title.replace(zeroToOne, " ").replace(zeroToTwo, " ").replace(zeroToThree, " "))) return "The title asks for work experience (not a 0–1, 0–2 or 0–3 year range).";
  if (outsideTracks(title)) return "The title is outside our IT tracks.";
  const place = location.trim();
  if (place && !indiaPlace.test(place) && !/^(?:remote|hybrid|on-?site|location to confirm|india eligibility to confirm)$/i.test(place))
    return "The alert location is outside India.";
  return null;
}

export const LEAD_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

// Only openings posted in the last few days are collected (FIRSTROLE_NEW_JOB_DAYS,
// default 4). Jobs found earlier are kept and rechecked as before.
const DAY_MS = 24 * 60 * 60 * 1000;
// Students see a job for at most this many days after the employer posted it.
export const MAX_POSTED_DAYS = 30;
export function newJobDays(env = {}) {
  const days = Number(env.FIRSTROLE_NEW_JOB_DAYS);
  return Number.isFinite(days) && days > 0 ? days : 4;
}
// True when the employer's posted date is before that window (India dates). A job
// without a posted date is not counted as old.
export function postedTooLongAgo(job, env = {}, now = Date.now()) {
  const posted = Date.parse(String(job?.postedDate || "").slice(0, 10));
  if (!Number.isFinite(posted)) return false;
  const cutoff = new Date(now + 330 * 60_000 - newJobDays(env) * DAY_MS).toISOString().slice(0, 10);
  return posted < Date.parse(cutoff);
}
// A lead from an alert or web search counts from the last time it arrived.
export function leadTooOld(lead, env = {}, now = Date.now()) {
  return postedTooLongAgo(lead, env, now) ||
    (Number.isFinite(lead.checkedAt) && now - lead.checkedAt > newJobDays(env) * DAY_MS);
}
const LEAD_CHECKS = ["linkOpen", "companyReal", "fresher", "india"];
// Jobs from LinkedIn, Naukri and similar sites have no official board to
// recheck, so a staff member confirms them by hand and the check lasts 7 days.
function staffCheckedLead(job, t, now) {
  if (!LEAD_CHECKS.every((check) => job.leadChecks?.[check] === true))
    return { status: "review", reason: "Staff must confirm the link, company, fresher eligibility and India location." };
  if (!/^https:\/\//.test(job.discoveryUrl || ""))
    return { status: "review", reason: "A working job link is required." };
  if (!Number.isFinite(job.staffCheckedAt) || now - job.staffCheckedAt > LEAD_MAX_AGE ||
      job.staffCheckedAt > now + 60000)
    return { status: "review", reason: "The staff check is older than 7 days. Open the job link again and re-approve." };
  if (!TRACKS.includes(job.track))
    return { status: "rejected", reason: "The role is outside our IT tracks." };
  // Students apply on the company's own page, or on LinkedIn when the company's own
  // careers page sends applicants there.
  if (job.applyRoute === "linkedin") {
    if (!linkedInJobUrl(job.discoveryUrl) || !companyLink(job.companyCareersUrl))
      return { status: "review", reason: "Give the company's own careers page that sends applicants to LinkedIn, then approve again." };
  } else if (!companyLink(job.companyApplyUrl))
    return { status: "review", reason: "Add the job's link on the company's own website, then approve again." };
  const conflict = t && experienceConflict(t);
  if (conflict) return { status: "review", reason: conflict };
  return {
    status: "verified",
    reviewTier: "staff-checked",
    experienceBand: experienceBand(t),
    reason: job.reviewedBy === "claude-agent"
      ? "Checked by 1St-Role's research agent: the company's own website is real and links to its LinkedIn, the job title says it is for freshers, and it is in India. Read the full job on LinkedIn before applying."
      : job.applyRoute === "linkedin"
        ? "Checked by the 1St-Role team: link open, real company, fresher-friendly, India. The company takes applications through LinkedIn."
        : "Checked by the 1St-Role team: link open, real company, fresher-friendly, India.",
  };
}

// A LinkedIn job page: https://www.linkedin.com/jobs/view/123/
export function linkedInJobUrl(url) {
  try {
    const { protocol, hostname, pathname } = new URL(url);
    return protocol === "https:" && /^(?:www\.)?linkedin\.com$/i.test(hostname) && /^\/jobs\/view\/\d+\/?$/.test(pathname);
  } catch {
    return false;
  }
}

// Where a student applies: the employer's page, or for a job checked by staff the
// company's own link (or LinkedIn, when the company takes applications there).
// The same rule is in src/student/shared.js.
export function studentApplyUrl(job) {
  if (validHTTPS(job.officialUrl)) return job.officialUrl;
  if (job.reviewTier !== "staff-checked") return null;
  if (job.applyRoute === "linkedin") return linkedInJobUrl(job.discoveryUrl) ? job.discoveryUrl : null;
  return companyLink(job.companyApplyUrl) ? job.companyApplyUrl : null;
}

// Job sites, social networks and link shorteners: never the company's own page.
const jobSiteHost =
  /(?:^|\.)(?:linkedin\.com|lnkd\.in|naukri\.com|indeed\.[a-z.]+|glassdoor\.[a-z.]+|foundit\.in|internshala\.com|shine\.com|timesjobs\.com|monster\.[a-z.]+|apna\.co|cutshort\.io|instahyre\.com|wellfound\.com|angel\.co|hirist\.(?:tech|com)|iimjobs\.com|freshersworld\.com|jobaaj\.com|simplyhired\.[a-z.]+|jooble\.org|careerjet\.[a-z.]+|adzuna\.[a-z.]+|freshersnow\.com|fresherslive\.com|offcampusjobs4u\.com|workindia\.in|placementindia\.com|quikr\.com|ambitionbox\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|youtube\.com|whatsapp\.com|t\.me|telegram\.me|bit\.ly|tinyurl\.com|cutt\.ly|rb\.gy)$/i;
// True for an https link that is not on a job site: the company's own page or
// its own hiring system.
export function companyLink(url) {
  return validHTTPS(url) && !jobSiteHost.test(new URL(url).hostname);
}
// "Permanent" is how many Indian companies say full-time.
const fullTime = /\bfull.?time\b|\bpermanent\b(?!\s+(?:resident|residency|address|account))|\bon.?roll\b/i;
export const FULL_TIME_UNSTATED = "Full-time employment is not explicit in the source.";
// A staff member confirmed full-time for exactly this evidence; a changed page
// (new hash) cancels it.
const fullTimeByStaff = (job) =>
  Boolean(job.fullTimeConfirmed?.by && job.hash && job.fullTimeConfirmed.hash === job.hash);
// Keeps a staff full-time confirmation on a re-read job whose evidence did not change.
export function keepFullTime(old, fresh) {
  if (old?.fullTimeConfirmed && old.fullTimeConfirmed.hash === fresh.hash && fresh.hash)
    return { ...fresh, fullTimeConfirmed: old.fullTimeConfirmed };
  const { fullTimeConfirmed, ...rest } = fresh;
  return rest;
}
// True when the only thing holding an official job is that its page never says
// full-time: every other check, fresher eligibility included, passes. Evidence
// age is ignored because approving re-reads the page.
export function heldOnlyForFullTime(job, now = Date.now()) {
  if (!job.official || job.status === "rejected" || !job.hash || fullTimeByStaff(job)) return false;
  const current = { ...job, checkedAt: now };
  if (assess(current, now).reason !== FULL_TIME_UNSTATED) return false;
  const confirmed = { ...current, staffReviewed: false, fullTimeConfirmed: { by: "check", hash: job.hash } };
  return assess(confirmed, now).eligibleForApproval === true;
}
// Every rule passes, but the company itself has not been confirmed as an employer.
export const EMPLOYER_UNCONFIRMED =
  "New company: every check passed. Its jobs are shown once the research agent or a member of staff confirms this is the employer's own site.";
// True when the only thing holding an official job is that its company has not
// been confirmed as an employer. Evidence age is ignored because approving
// re-reads the page.
export function heldOnlyForEmployerCheck(job, now = Date.now()) {
  if (!job.official || job.status === "rejected" || !job.employerUnconfirmed) return false;
  const { employerUnconfirmed, ...open } = job;
  return assess({ ...open, checkedAt: now, staffReviewed: false }, now).eligibleForApproval === true;
}
export function assess(job, now = Date.now()) {
  const t = plain(job.description),
    title = job.title || "";
  if (/\b(senior|sr\.?|lead|principal|manager|staff|architect)\b/i.test(title) || levelledTitle.test(title))
    return {
      status: "rejected",
      reason: "The title indicates an experienced position.",
    };
  if (
    /\b(internship|intern|contract|freelance|part.time)\b/i.test(
      title + " " + job.employment,
    )
  )
    return {
      status: "rejected",
      reason: "This workspace is for full-time fresher roles.",
    };
  const demand = paymentDemand(t);
  if (demand) return { status: "rejected", reason: demand };
  // The hiring system's own experience field, when it has one, is the employer's plain statement.
  const range = job.experienceRange && Number.isFinite(job.experienceRange.min) ? job.experienceRange : null;
  if (range && range.min >= 1)
    return { status: "rejected", reason: `The employer asks for at least ${years(range.min)} of experience.` };
  if (job.duplicateOf)
    return { status: "review", reason: "The same job is already shown to students from another address." };
  if (job.dateConflict)
    return { status: "review", reason: "Official posting dates conflict or are invalid." };
  const today = new Date(now + 330 * 60_000).toISOString().slice(0, 10);
  if (job.postedDate && String(job.postedDate).slice(0, 10) > today)
    return { status: "review", reason: "The employer's posted date is in the future." };
  // Fresher openings fill fast: a posting older than this is not shown, even
  // when its deadline is later.
  if (job.postedDate) {
    const postedMs = Date.parse(String(job.postedDate).slice(0, 10));
    if (Number.isFinite(postedMs) && Date.parse(today) - postedMs > MAX_POSTED_DAYS * DAY_MS)
      return { status: "review", reason: `The employer posted this job on ${String(job.postedDate).slice(0, 10)}, more than ${MAX_POSTED_DAYS} days ago.` };
  }
  // A page with no posted date counts from when 1St-Role first found the job. So
  // does a page that only says "posted 3 days ago": it can go on saying that for months.
  if ((!job.postedDate || job.postedDateFrom === "relative") && Number.isFinite(job.firstFoundAt) &&
      now - job.firstFoundAt > MAX_POSTED_DAYS * DAY_MS)
    return { status: "review", reason: job.postedDate
      ? `The page only says how long ago the job was posted, and 1St-Role first found this job more than ${MAX_POSTED_DAYS} days ago.`
      : `The page gives no posted date and 1St-Role first found this job more than ${MAX_POSTED_DAYS} days ago.` };
  if (job.closingDate && job.closingDate < today)
    return { status: "rejected", reason: "The published application deadline has passed." };
  if (job.openingDate && job.openingDate > today)
    return { status: "review", reason: "Applications have not opened yet." };
  if (!job.official && job.reviewTier === "staff-checked")
    return staffCheckedLead(job, t, now);
  if (
    !job.official ||
    !job.sourceLinked ||
    !job.independentCheck ||
    !job.active
  )
    return {
      status: "review",
      reason:
        "An active official vacancy and a second source check are required.",
    };
  if (
    !t ||
    !Number.isFinite(job.checkedAt) ||
    now - job.checkedAt > MAX_AGE ||
    job.checkedAt > now + 60000
  )
    return {
      status: "review",
      reason: "Official evidence is missing or older than 24 hours.",
    };
  if (!TRACKS.includes(job.track))
    return {
      status: "rejected",
      reason: "The role is outside our IT tracks.",
    };
  if (!job.indiaEligible)
    return {
      status: "review",
      reason: "Eligibility to work from India needs confirmation.",
    };
  if (job.applicationConcern)
    return { status: "review", reason: job.applicationConcern };
  if (!fullTime.test(job.employment + " " + t) && !fullTimeByStaff(job))
    return { status: "review", reason: FULL_TIME_UNSTATED };
  if (range && range.min > 0)
    return { status: "review", reason: `The employer asks for at least ${Math.round(range.min * 12)} months of experience.` };
  if (range && (range.max === null || range.max > 3))
    return { status: "review", reason: `The employer's experience range is 0–${range.max ?? "any"} years; ranges wider than 0–3 years are held.` };
  const conflict = experienceConflict(t);
  if (conflict) return { status: "review", reason: conflict };
  // "Python Developer – Fresher" in the title is an explicit statement too.
  const freshTitle = /\bfreshers?\b/i.test(title) && !/\bexperienced\b|\/\s*exp/i.test(title) ? title : null;
  const textBand = experienceBand(t), rangeBand = range && range.max > 2 ? "0-3" : range && range.max > 1 ? "0-2" : null;
  const band = textBand === "0-3" || rangeBand === "0-3" ? "0-3" : textBand || rangeBand;
  const match = t.match(zero)?.[0] || freshTitle ||
    (/^freshers?(?: only)?$/i.test(job.experienceRequirements || "") ? job.experienceRequirements : null) ||
    // A structured range of 0–1, 0–2 or 0–3 years (or "Fresher") is explicit too.
    (range ? `Experience: ${String(job.experienceRequirements || `0–${range.max} years`).trim()}` : null) ||
    t.match(atMostOne)?.[0] ||
    (band ? (t.match(/\b0\s*(?:[-–—]|to)\s*[23]\s*(?:years?|yrs?)\b[^.;]{0,60}/i) || t.match(atMostThree) || t.match(atMostTwo))?.[0].trim() || null : null);
  if (!match)
    return {
      status: "review",
      reason: "Explicit zero-experience or fresher eligibility was not found.",
    };
  // A site 1St-Role found by itself shows nothing until the research agent or a
  // member of staff has confirmed, once, that it is the employer's own site.
  if (job.employerUnconfirmed)
    return { status: "review", reason: EMPLOYER_UNCONFIRMED, quote: match, experienceBand: band };
  if (!job.staffReviewed)
    return {
      status: "review",
      reason:
        "Official checks passed. Staff must review all requirements before publication.",
      eligibleForApproval: true,
      quote: match,
      experienceBand: band,
    };
  return {
    status: "verified",
    reason: fullTimeByStaff(job) && !fullTime.test(job.employment + " " + t)
      ? "Explicit fresher eligibility, official source and staff review confirmed; staff confirmed it is full-time."
      : "Explicit fresher eligibility, official source and staff review confirmed.",
    quote: match,
    experienceBand: band,
  };
}
// What 1St-Role itself knows about a job survives every re-read of its page: who
// found it, when it was first found, and whether it repeats a job already shown.
// Without this the "30 days from when we first found it" rule would restart at
// every re-read.
export function carryOver(before, fresh, now = Date.now()) {
  if (!before) return { ...fresh, firstFoundAt: fresh.firstFoundAt || now };
  return {
    ...fresh,
    firstFoundAt: before.firstFoundAt || fresh.firstFoundAt || now,
    ...(before.foundBy && !fresh.foundBy ? { foundBy: before.foundBy } : {}),
    ...(before.origin && !fresh.origin ? { origin: before.origin } : {}),
    ...(before.duplicateOf ? { duplicateOf: before.duplicateOf } : {}),
    // Only confirming the company lifts this; a re-read of the page does not.
    ...(before.employerUnconfirmed && fresh.employerUnconfirmed === undefined ? { employerUnconfirmed: true } : {}),
    ...(before.companyId && !fresh.companyId ? { companyId: before.companyId } : {}),
  };
}

// The same vacancy reached by two addresses (www and non-www, a list page and its
// own page) is one job: same company, same title, same place.
const jobWords = (text) => String(text || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
export function sameJobKey(job) {
  const company = jobWords(job.company).split(" ")
    .filter((word) => !["pvt", "private", "ltd", "limited", "llp", "inc", "the", "india", "technologies", "technology", "solutions", "software", "systems", "services"].includes(word)).join(" ");
  // "Coimbatore (On-site)", "Pune City, Maharashtra, India" and "Pune District" name a city.
  const place = jobWords(String(job.location || "").split(/[,/|(]/)[0])
    .replace(/\b(?:on site|onsite|remote|hybrid|wfo|wfh|city|district|division|area|greater|india|location to confirm|location not specified)\b/g, " ")
    .replace(/\bbangalore\b/, "bengaluru").replace(/\s+/g, " ").trim();
  return [company || jobWords(job.company), jobWords(job.title), place].join("|");
}
// True when two jobs are one vacancy: same company and title, and the same place
// (one may add a state or country code), or one of them names no place, or they
// are the same page with and without "www".
export function sameJob(a, b) {
  const [companyA, titleA, placeA] = sameJobKey(a).split("|"), [companyB, titleB, placeB] = sameJobKey(b).split("|");
  if (companyA !== companyB || titleA !== titleB) return false;
  const address = (job) => String(job.officialUrl || job.discoveryUrl || "").toLowerCase().replace(/^https:\/\/www\./, "https://").replace(/[#?].*$/, "").replace(/\/+$/, "");
  // "Tamil Nadu TN India" and "Tamil Nadu, (IN) India" are one place: the list page
  // and the job's own page often write it with and without a state or country code.
  const samePlace = placeA === placeB || placeA.startsWith(placeB + " ") || placeB.startsWith(placeA + " ");
  return samePlace || !placeA || !placeB || (Boolean(address(a)) && address(a) === address(b));
}

// The job with the rules applied afresh: nothing an earlier judgement left behind
// (an old "eligible" flag, an old quote) survives.
export function judged(job, now = Date.now()) {
  const { eligibleForApproval, quote, experienceBand: band, ...rest } = job;
  return { ...rest, ...assess(rest, now) };
}

export function visible(job, now = Date.now()) {
  return job.status === "verified" && assess(job, now).status === "verified";
}
export async function digest(value) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
export function validHTTPS(value) {
  try {
    const u = new URL(value);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      u.hostname.includes(".") &&
      !/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
        u.hostname,
      ) &&
      !u.hostname.endsWith(".local") &&
      !u.hostname.includes(":")
    );
  } catch {
    return false;
  }
}

export const tracks = [
  "Java Developer",
  "Python Developer",
  "Data Science",
  "Data Analyst",
  "Software Engineer",
];

function words(value) {
  return String(value ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

export function matchesJobSearch(job, query) {
  const terms = words(query);
  if (!terms.length) return true;
  const searchable = words([
    job.title, job.track, job.company, ...(job.skills || []), job.description,
  ].join(" "));
  return terms.every((term) => searchable.some((word) =>
    term === "java" ? word === term : word.startsWith(term)));
}

export const blank = {
  jobs: [],
  review: [],
  saved: [],
  runs: [],
  contacts: [],
  referrals: [],
  connections: [],
  canSearch: false,
};

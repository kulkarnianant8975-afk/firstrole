import {readFile} from 'node:fs/promises';
import {adapter} from './local-db.mjs';
// This local registry contains public employer URLs. Credentials stay in .env.
const sources = await readFile(new URL('../config/company-sources.json', import.meta.url), 'utf8');
export const env = {
  ...process.env,
  DB: adapter,
  COMPANY_SOURCES: process.env.COMPANY_SOURCES || sources,
  FIRSTROLE_STAFF_IDS: process.env.FIRSTROLE_STAFF_IDS ||
    (process.env.FIRSTROLE_ALLOW_LOCAL_PREVIEW === '1' ? 'local-preview-owner' : ''),
};

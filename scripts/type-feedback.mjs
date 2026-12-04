// Type feedback for porffor: what a training run's property reads returned, by site, for the next build to compile
// from (vendor/porffor's codegen.js, siteTypes). A training build is made with PORF_TYPE_PROFILE=<prefix> (porffor
// writes the build's site names to <prefix>.sites.json) and run with PORTH_TYPE_PROFILE=<seconds to skip>
// PORTH_TYPE_PROFILE_OUT=<counts file>. This joins the two into <feedback.json>, merging with what is already there,
// as { "<unit>:<source offset>": [ type mask, reads ] }; a build with PORF_TYPE_FEEDBACK=<feedback.json> reads it.
//   node scripts/type-feedback.mjs <prefix>.sites.json <counts file> <feedback.json>
import fs from 'node:fs';

const [ sitesFile, countsFile, outFile ] = process.argv.slice(2);
if (!sitesFile || !countsFile || !outFile) {
  console.error('usage: node scripts/type-feedback.mjs <prefix>.sites.json <counts file> <feedback.json>');
  process.exit(1);
}

const sites = JSON.parse(fs.readFileSync(sitesFile, 'utf8'));
const feedback = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : {};
let joined = 0, missing = 0;
for (const line of fs.readFileSync(countsFile, 'utf8').split('\n')) {
  const [ id, mask, count ] = line.trim().split(/\s+/).map(Number);
  if (!id) continue;
  const key = sites[id - 1];
  if (key == null) {
    missing++;
    continue;
  }
  const before = feedback[key] ?? [ 0, 0 ];
  feedback[key] = [ before[0] | mask, before[1] + count ];
  joined++;
}
fs.writeFileSync(outFile, JSON.stringify(feedback));

const entries = Object.values(feedback);
const numberOnly = entries.filter(([ mask ]) => mask === 2);
const reads = entries.reduce((s, [ , n ]) => s + n, 0), numberReads = numberOnly.reduce((s, [ , n ]) => s + n, 0);
console.log(`type feedback: ${joined} sites joined${missing ? `, ${missing} not in the build's names` : ''}; ${entries.length} sites in ${outFile}, ${numberOnly.length} number-only (${(100 * numberReads / Math.max(1, reads)).toFixed(1)}% of reads)`);

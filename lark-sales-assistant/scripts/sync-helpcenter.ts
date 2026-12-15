/** Manual run of the Help Center sync (the bot also does this daily by itself). Run: npm run sync-helpcenter */
import 'dotenv/config';
import { syncAllHelpCenters } from '../src/helpcenter.js';
for (const r of await syncAllHelpCenters()) console.log(`${r.platform}: ${r.mode}, ${r.written} articles written, ${r.removed} removed${r.note ? ' — ' + r.note : ''}`);

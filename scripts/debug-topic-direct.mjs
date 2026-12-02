import pg from 'pg'; import fs from 'fs';
const env=Object.fromEntries(fs.readFileSync('.env','utf8').split(/\r?\n/).filter(Boolean).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1)]}));
process.env.DATABASE_URL = process.env.DATABASE_URL || env.DATABASE_URL;
const { createTopic } = await import('../lib/assembly/topics.ts');
try {
  const r = await createTopic({forumId:6, title:'Debug direct '+Date.now(), body:'<p>body</p>', userId:2, topicType:'normal'});
  console.log('ok', r?.id, r?.slug);
} catch(e) {
  console.error('err', e.message);
  console.error(e.stack);
}
process.exit(0);

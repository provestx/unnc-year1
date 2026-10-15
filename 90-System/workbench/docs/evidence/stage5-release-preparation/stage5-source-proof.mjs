import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const sha=x=>createHash('sha256').update(x).digest('hex');
const paths=git('ls-files','app','components','cloud','lib','hooks','scripts','tests','build','package.json','package-lock.json','tsconfig.json','vite.config.ts','wrangler.jsonc').split('\n').filter(p=>fs.existsSync(p)&&fs.statSync(p).isFile());
const sources=Object.fromEntries(paths.map(p=>[p,sha(fs.readFileSync(p))]));
const deps=Object.fromEntries(['miniflare','workerd','wrangler','esbuild','zod','pdfjs-dist','playwright','typescript','prettier','eslint','react','vite','vinext'].map(n=>{const b=fs.readFileSync('node_modules/'+n+'/package.json');return [n,{version:JSON.parse(b).version,packageSha256:sha(b)}]}));
fs.writeFileSync(process.argv[2], JSON.stringify({head:git('rev-parse','HEAD'),status:git('status','--porcelain'),time:new Date().toISOString(),node:process.version,npm:execFileSync('npm',['--version'],{encoding:'utf8'}).trim(),sources,sourceSha256:sha(JSON.stringify(sources)),deps,installedLockSha256:sha(fs.readFileSync('node_modules/.package-lock.json')),lockSha256:sha(fs.readFileSync('package-lock.json'))},null,2)+'\n');

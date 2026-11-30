import {readdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
async function check(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=dir+'/'+e.name;if(e.isDirectory()){if(!['node_modules','data','dist'].includes(e.name))await check(p);}else if(/\.(js|mjs|cjs)$/.test(e.name)){if(spawnSync(process.execPath,['--check',p],{stdio:'inherit'}).status!==0)process.exitCode=1;}}}
for(const d of ['src','scripts','test','integration','test-support'])await check(d);

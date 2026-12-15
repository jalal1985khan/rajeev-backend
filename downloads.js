'use strict';

const {constants, promises:fs} = require('node:fs');
const {join} = require('node:path');
const {pipeline} = require('node:stream/promises');

// Public before sign-in. Only these exact filenames can be served.
const releases = [
  ['Windows', 'Intel / AMD x64', '1.0.21', 'x64.exe'],
  ['Windows', 'ARM64', '1.0.21', 'arm64.exe'],
  ['Mac', 'Apple silicon', '1.0.21', 'mac-arm64.zip'],
  ['Mac', 'Intel', '1.0.21', 'mac-x64.zip'],
  ['Android', 'Debug APK', '1.0.8', 'debug.apk'],
].map(([platform,variant,version,suffix])=>({
  platform,variant,version,file:'Gecko.v2-Build-'+version+'-'+suffix
}));

async function openRelease(dir,item) {
  if(!item) return;
  let handle;
  try {
    handle=await fs.open(join(dir,item.file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=await handle.stat();
    if(stat.isFile() && stat.size>0) return {handle,size:stat.size};
  } catch(e) {
    if(!['ENOENT','ELOOP','EACCES'].includes(e.code)) throw e;
  }
  await handle?.close();
}

async function downloadLinks(dir) {
  const links=[];
  for(const item of releases) {
    const release=await openRelease(dir,item);
    if(!release) continue;
    await release.handle.close();
    const mb=(release.size/1048576).toFixed(1);
    links.push(`<a download href="/downloads/${item.file}">
      <span>${item.platform} · ${item.variant}<small>v${item.version} · ${mb} MB</small></span>
      <span class="action">Download ↓</span></a>`);
  }
  return links.join('') || '<p class="hint">No builds are available yet.</p>';
}

async function serveDownload(req,res,dir,pathname) {
  const item=releases.find(r=>pathname==='/downloads/'+r.file);
  const release=await openRelease(dir,item);
  if(!release) return res.writeHead(404).end();
  const {handle,size}=release;
  try {
    res.writeHead(200,{
      'Content-Type':'application/octet-stream',
      'Content-Disposition':'attachment; filename="'+item.file+'"',
      'Content-Length':size,
      'X-Content-Type-Options':'nosniff'
    });
    if(req.method==='HEAD') return res.end();
    await pipeline(handle.createReadStream(),res);
  } catch(error) {
    if(!res.destroyed) res.destroy(error);
  } finally { await handle.close(); }
}
module.exports={downloadLinks,serveDownload,releases};

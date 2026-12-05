// Disposable loopback HTTPS termination; keep the browser's origin unchanged.
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';

const [certPath,keyPath,apiPort = "3200"]=process.argv.slice(2);
createServer({cert:readFileSync(certPath),key:readFileSync(keyPath)}, (req,res)=>{
  const path=req.url;
  if(!path?.startsWith('/') || path.startsWith('//')) {res.writeHead(400).end();return;}
  if(apiPort==="13200" && req.method==='GET' && /^\/companion\/(?:assets\/[A-Za-z0-9_-]+\.(?:js|css))?$/.test(path)) {
    const file=path.slice('/companion/'.length)||'index.html';
    try {
      const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html';
      const data=readFileSync(`dist-companion/${file}`);
      res.writeHead(200,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff'}).end(data);
    } catch { res.writeHead(404).end(); }
    return;
  }
  if(process.env.RELAY_SERVE_MAIN_BUILD === '1' && ['GET','HEAD'].includes(req.method) && (path === '/' || /^\/assets\/[A-Za-z0-9_-]+\.(?:js|css|woff2)$/.test(path))) {
    const file=path === '/' ? 'index.html' : path.slice(1);
    const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.woff2')?'font/woff2':'text/html';
    try {
      const data=readFileSync(`dist/${file}`);
      res.writeHead(200,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff'}).end(req.method === 'HEAD' ? undefined : data);
    } catch { res.writeHead(404).end(); }
    return;
  }
  const upstream=request({hostname:'127.0.0.1',port:path.startsWith('/api/')?Number(apiPort):4173,path,method:req.method,headers:{...req.headers,host:'127.0.0.1'}}, reply=>{
    res.writeHead(reply.statusCode??502,reply.headers);
    reply.pipe(res);
  });
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
  req.on('aborted',()=>upstream.destroy());
  res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});
  req.pipe(upstream);
}).listen(4443,'127.0.0.1');

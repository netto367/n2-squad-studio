import http from 'node:http';
import {stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.mp4':'video/mp4','.jpg':'image/jpeg','.png':'image/png'};
const aliases={'/':'sharing/preview/index.html','/demo.mp4':'sharing/preview/demo.mp4','/demo.jpg':'sharing/preview/demo.jpg','/web/brand.png':'sharing/web/brand.png'};
export async function preview(req,res){
  try{
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'});res.end();return;}
    const pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
    const relative=aliases[pathname]||pathname.slice(1);
    if(!/^sharing\/(preview|web)\/[^/]+\.(html|css|js|mp4|jpg|png)$/.test(relative))throw Error();
    const file=path.resolve(root,relative);if(!file.startsWith(root+path.sep))throw Error();
    const size=(await stat(file)).size;
    const headers={'Content-Type':types[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes'};
    let start=0,end=size-1,status=200;
    if(req.headers.range){
      const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if(range&&(range[1]||range[2])){
        start=range[1]?Number(range[1]):Math.max(0,size-Number(range[2]));
        end=range[1]?(range[2]?Math.min(Number(range[2]),size-1):size-1):size-1;
      }else start=size;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||end<start){res.writeHead(416,{...headers,'Content-Range':`bytes */${size}`});res.end();return;}
      headers['Content-Range']=`bytes ${start}-${end}/${size}`;status=206;
    }
    res.writeHead(status,{...headers,'Content-Length':end-start+1});
    if(req.method==='HEAD'){res.end();return;}
    const stream=createReadStream(file,{start,end});
    stream.on('error',()=>res.destroy());stream.pipe(res);
    res.on('close',()=>stream.destroy());
  }catch{if(!res.headersSent)res.writeHead(404);res.end('Preview indisponível.');}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  http.createServer(preview).listen(4318,'127.0.0.1',()=>console.log('Preview fictício: http://127.0.0.1:4318 · nenhuma nuvem conectada'));
}

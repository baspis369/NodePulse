const cache='nodepulse-shell-BUILD_ID';
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const c=await caches.open(cache),r=await fetch('/',{cache:'reload'});
  if(!r.ok)throw Error('Offline shell unavailable');
  const assets=/* generated assets */ [];
  await c.addAll([...assets,'/icon.svg','/manifest.webmanifest','/icon-192.png','/icon-512.png']);await c.put('/',r);await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('nodepulse-shell-')&&k!==cache)await caches.delete(k);await clients.claim();})()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/'))return;
  e.respondWith(e.request.mode==='navigate'?fetch(e.request).catch(()=>caches.match('/')):caches.match(e.request).then(r=>r||fetch(e.request)));
});

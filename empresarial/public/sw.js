// Cache only static application resources, never authentication, company data or API results.
const CACHE='jornada-empresarial-shell-v4';
const SHELL=['/','/app.js','/style.css','/punch-queue.js','/statement-export.js','/reminders.js'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL))));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('jornada-empresarial-shell-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin||url.search||!SHELL.includes(url.pathname))return;
  event.respondWith(fetch(event.request).then(response=>{
    if(response.ok){const cloned=response.clone();event.waitUntil(caches.open(CACHE).then(cache=>cache.put(url.pathname,cloned)));}
    return response;
  }).catch(()=>caches.match(url.pathname).then(r=>r??Response.error())));
});

self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(clients=>clients[0]?clients[0].focus():self.clients.openWindow('/')));});

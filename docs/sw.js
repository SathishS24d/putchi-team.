self.addEventListener('install',function(e){self.skipWaiting()});
self.addEventListener('activate',function(e){e.waitUntil(self.clients.claim())});
self.addEventListener('push',function(e){var d={};try{d=e.data.json()}catch(x){d={title:'Putchi Team',body:e.data?e.data.text():''}}
e.waitUntil(self.registration.showNotification(d.title||'Putchi Team',{body:d.body||'',icon:'https://tnnfzwzwpunjpjqtxpbf.supabase.co/storage/v1/object/public/web/icon-180.png',badge:'https://tnnfzwzwpunjpjqtxpbf.supabase.co/storage/v1/object/public/web/icon-180.png',tag:d.tag,renotify:!!(d.renotify&&d.tag),data:{kind:d.kind,ref:d.ref}}))});
self.addEventListener('notificationclick',function(e){e.notification.close();var dt=e.notification.data||{};e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(function(cs){for(var i=0;i<cs.length;i++){if('focus' in cs[i]){cs[i].postMessage({type:'notif',kind:dt.kind,ref:dt.ref});return cs[i].focus()}}return self.clients.openWindow('./')}))});

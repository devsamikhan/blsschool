// Firebase Cloud Messaging Background Service Worker for BLS School Management
importScripts('https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js');

const firebaseConfig = {
  apiKey: "AIzaSyCoNJPjoJo0dQIGfEzHou_z10CZdtRVQ-A",
  authDomain: "bls-school-system.firebaseapp.com",
  databaseURL: "https://bls-school-system-default-rtdb.firebaseio.com",
  projectId: "bls-school-system",
  storageBucket: "bls-school-system.firebasestorage.app",
  messagingSenderId: "587609206479",
  appId: "1:587609206479:web:cab6269476c653293d91ba"
};

firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  console.log('[FCM SW] Received background push notification:', payload);

  const notificationTitle = payload.notification?.title || payload.data?.title || 'BLS School Notice';
  const targetUrl = payload.data?.url || '/parent/dashboard';
  const notificationOptions = {
    body: payload.notification?.body || payload.data?.body || 'New update available in BLS School.',
    icon: '/android-chrome-192x192.png',
    badge: '/android-chrome-192x192.png',
    tag: payload.data?.tag || 'bls-school-alert',
    renotify: true,
    vibrate: [200, 100, 200],
    requireInteraction: payload.data?.urgent === 'true',
    data: { ...(payload.data || {}), url: targetUrl },
  };

  self.registration.showNotification(notificationTitle, notificationOptions);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/parent/dashboard';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client) {
            return client.navigate(targetUrl);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

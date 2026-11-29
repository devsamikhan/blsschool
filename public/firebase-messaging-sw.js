// Firebase Cloud Messaging Background Service Worker for BLS School Management
importScripts('https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js');

const firebaseConfig = {
  apiKey: "AIzaSyBLSSchoolConfigKeyPlaceholder",
  authDomain: "bls-school.firebaseapp.com",
  projectId: "bls-school",
  storageBucket: "bls-school.appspot.com",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:abcdef123456"
};

firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  console.log('[FCM SW] Received background push notification:', payload);

  const notificationTitle = payload.notification?.title || 'BLS School Notice';
  const notificationOptions = {
    body: payload.notification?.body || 'New message received in School Messenger',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: payload.data
  };

  self.registration.showNotification(notificationTitle, notificationOptions);
});

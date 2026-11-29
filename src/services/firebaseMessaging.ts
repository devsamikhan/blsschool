import { initializeApp } from 'firebase/app';
import { getMessaging, getToken, onMessage } from 'firebase/messaging';

const firebaseConfig = {
  apiKey: "AIzaSyBLSSchoolConfigKeyPlaceholder",
  authDomain: "bls-school.firebaseapp.com",
  projectId: "bls-school",
  storageBucket: "bls-school.appspot.com",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:abcdef123456"
};

const app = initializeApp(firebaseConfig);
const messaging = typeof window !== 'undefined' ? getMessaging(app) : null;

export const requestNotificationPermission = async (): Promise<string | null> => {
  if (!messaging || !('Notification' in window)) {
    console.warn('[FCM] Notification API not supported in this browser environment');
    return null;
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      const currentToken = await getToken(messaging, {
        vapidKey: 'BLS_VAPID_KEY_PLACEHOLDER'
      });
      if (currentToken) {
        console.log('[FCM] Device registered for push notifications:', currentToken);
        return currentToken;
      }
    } else {
      console.warn('[FCM] Notification permission denied by user');
    }
  } catch (err) {
    console.error('[FCM] Error requesting notification token:', err);
  }
  return null;
};

export const onForegroundMessage = (callback: (payload: any) => void) => {
  if (messaging) {
    return onMessage(messaging, (payload) => {
      console.log('[FCM] Foreground notification received:', payload);
      callback(payload);
    });
  }
  return () => {};
};

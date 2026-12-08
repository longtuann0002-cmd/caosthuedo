import { initializeApp, getApps, getApp } from 'firebase/app';
import { getMessaging, getToken, onMessage, Messaging } from 'firebase/messaging';
import { 
  getFirestore, 
  collection, 
  addDoc, 
  onSnapshot, 
  query, 
  orderBy, 
  limit, 
  doc, 
  setDoc 
} from 'firebase/firestore';
import { syncToSupabase, fetchFromSupabase, isSupabaseConfigured } from './supabase';
import { isIOS, isStandalone, isNotificationSupported } from './pushNotification';

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId: string;
  appId: string;
  vapidKey?: string;
}

// Dedicated config shared with Tiệm Nhà Caos verified Firebase infrastructure
export const DEFAULT_FIREBASE_CONFIG: FirebaseConfig = {
  apiKey: "AIzaSyA33_97jLHcuEz2TGHBpOeo2RS3y1VAnAE",
  authDomain: "tiem-anh-nha-caos-d827f.firebaseapp.com",
  projectId: "tiem-anh-nha-caos-d827f",
  storageBucket: "tiem-anh-nha-caos-d827f.firebasestorage.app",
  messagingSenderId: "449788423673",
  appId: "1:449788423673:web:64a2cab6bb9768608d2128",
  vapidKey: "BKE-FrK50bX5zz885rkfzoWYKO_Jtun5MR2Qdg_H3KsGcVOesZdIswAIh5wGRYQggbt6sKWCL9ZGOmH-dV4VUp0"
};

const STORAGE_KEY_CONFIG = 'thuedo_firebase_config';
const STORAGE_KEY_TOKEN = 'thuedo_fcm_device_token';
const STORAGE_KEY_ALL_TOKENS = 'thuedo_all_device_tokens';

// Default pre-stored or active config
export function getFirebaseConfig(): FirebaseConfig {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_CONFIG);
    if (stored) {
      const parsed = JSON.parse(stored);
      // NẾU CÒN LƯU DỰ ÁN CŨ caos-thue-do THÌ XÓA NGAY VÀ RESET VỀ TIỆM ẢNH NHÀ CAOS
      if (parsed.projectId === 'caos-thue-do' || parsed.messagingSenderId === '569940659255') {
        localStorage.removeItem(STORAGE_KEY_CONFIG);
        localStorage.removeItem(STORAGE_KEY_TOKEN);
        return DEFAULT_FIREBASE_CONFIG;
      }
      if (parsed.apiKey && parsed.projectId) {
        return parsed;
      }
    }
  } catch (e) {
    console.error('Failed to parse Firebase config from localStorage:', e);
  }

  // Fallback to import.meta.env if provided
  const env = (import.meta as any).env || {};
  if (env.VITE_FIREBASE_API_KEY && env.VITE_FIREBASE_PROJECT_ID) {
    return {
      apiKey: env.VITE_FIREBASE_API_KEY,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || `${env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com`,
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || `${env.VITE_FIREBASE_PROJECT_ID}.appspot.com`,
      messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
      appId: env.VITE_FIREBASE_APP_ID || '',
      vapidKey: env.VITE_FIREBASE_VAPID_KEY || DEFAULT_FIREBASE_CONFIG.vapidKey
    };
  }

  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1'
  ) {
    return {
      ...DEFAULT_FIREBASE_CONFIG,
      authDomain: window.location.host
    };
  }

  return DEFAULT_FIREBASE_CONFIG;
}

export function saveFirebaseConfig(config: FirebaseConfig): void {
  localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(config));
  if (isSupabaseConfigured) {
    syncToSupabase('system_firebase_config', config);
  }
}

// Check if Firebase is configured
export function isFirebaseConfigured(): boolean {
  const config = getFirebaseConfig();
  return !!(config && config.apiKey && config.projectId && config.messagingSenderId && config.appId);
}

// Initialize Firebase Messaging safely
let messagingInstance: Messaging | null = null;

export function initFirebaseMessaging(): Messaging | null {
  if (typeof window === 'undefined' || !isNotificationSupported()) return null;
  const config = getFirebaseConfig();
  if (!config) return null;

  try {
    const app = getApps().length > 0 ? getApp() : initializeApp(config);
    if (!messagingInstance) {
      messagingInstance = getMessaging(app);
      
      // Setup foreground message listener
      onMessage(messagingInstance, (payload) => {
        console.log('[FCM foreground] Received push:', payload.notification?.title || payload.data?.title);
      });
    }
    return messagingInstance;
  } catch (err) {
    console.warn('Firebase Messaging init failed:', err);
    return null;
  }
}

// Register device and obtain FCM Token
export async function registerDeviceFCMToken(): Promise<{
  success: boolean;
  token?: string;
  error?: string;
}> {
  if (!isNotificationSupported()) {
    if (isIOS() && !isStandalone()) {
      return {
        success: false,
        error: 'Trên iPhone, bạn cần "Thêm vào Màn hình chính" trước khi bật thông báo!'
      };
    }
    return { success: false, error: 'Thiết bị không hỗ trợ thông báo đẩy.' };
  }

  const config = getFirebaseConfig();
  if (!config) {
    return { 
      success: false, 
      error: 'Chưa cấu hình Firebase Project riêng cho ứng dụng này.' 
    };
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return { success: false, error: 'Quyền thông báo bị từ chối trên thiết bị này.' };
    }

    const messaging = initFirebaseMessaging();
    if (!messaging) {
      return { success: false, error: 'Không thể khởi tạo Firebase Messaging.' };
    }

    const registration = await navigator.serviceWorker.ready;
    const token = await getToken(messaging, {
      vapidKey: config.vapidKey || undefined,
      serviceWorkerRegistration: registration
    });

    if (token) {
      localStorage.setItem(STORAGE_KEY_TOKEN, token);
      await saveTokenToSharedRegistry(token);
      return { success: true, token };
    } else {
      return { success: false, error: 'Không lấy được FCM Token từ Firebase.' };
    }
  } catch (err: any) {
    console.error('Error getting FCM Token:', err);
    return { success: false, error: err?.message || 'Lỗi khi đăng ký FCM Token.' };
  }
}

// Get saved token of this device
export function getCurrentDeviceToken(): string | null {
  return localStorage.getItem(STORAGE_KEY_TOKEN);
}

// Save device token to shared cloud database (Supabase or cloud store)
async function saveTokenToSharedRegistry(token: string): Promise<void> {
  try {
    const deviceType = isIOS() ? 'iOS (iPhone/iPad)' : /Android/.test(navigator.userAgent) ? 'Android' : 'Desktop/Web';
    const deviceRecord = {
      token,
      deviceType,
      updatedAt: new Date().toISOString()
    };

    // 1. Save to local list
    const currentTokensStr = localStorage.getItem(STORAGE_KEY_ALL_TOKENS);
    let tokens: any[] = [];
    if (currentTokensStr) {
      try { tokens = JSON.parse(currentTokensStr); } catch (e) {}
    }
    tokens = tokens.filter(t => t.token !== token);
    tokens.push(deviceRecord);
    localStorage.setItem(STORAGE_KEY_ALL_TOKENS, JSON.stringify(tokens));

    // 2. Sync to Supabase if configured
    if (isSupabaseConfigured) {
      const cloudTokens = await fetchFromSupabase('fcm_registered_devices') || [];
      const updated = Array.isArray(cloudTokens) 
        ? [...cloudTokens.filter((t: any) => t.token !== token), deviceRecord]
        : [deviceRecord];
      await syncToSupabase('fcm_registered_devices', updated);
    }

    // 3. Register to Serverless Push Service (for waking up closed phones)
    try {
      fetch('/api/register-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, deviceType })
      }).catch(() => {});
    } catch (e) {}
  } catch (err) {
    console.warn('Failed to save device token to shared registry:', err);
  }
}

const CLIENT_SESSION_ID = 'sess_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now();

// Broadcast notification across all devices
// (Uses Multi-Channel: Supabase Cloud Broadcast + BroadcastChannel locally + Server Push)
export async function broadcastToAllDevices(
  title: string, 
  body: string, 
  data?: Record<string, any>
): Promise<boolean> {
  let anyDelivered = false;

  // 1. SUPABASE CLOUD (ƯU TIÊN SỐ 1 - 100% ĐỒNG BỘ GIỮA CÁC THIẾT BỊ)
  try {
    const ok = await syncToSupabase('thuedo_latest_push_event', {
      title,
      body,
      data: data || {},
      senderSessionId: CLIENT_SESSION_ID,
      timestamp: Date.now()
    });
    if (ok) anyDelivered = true;
  } catch (e) {
    console.warn('Supabase broadcast error:', e);
  }

  // 2. BroadcastChannel (Delivers instantly to all active tabs/windows on the same machine)
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('thuedo_cross_device_notifications');
      channel.postMessage({
        title,
        body,
        data: data || {},
        senderSessionId: CLIENT_SESSION_ID,
        timestamp: Date.now()
      });
      anyDelivered = true;
    }
  } catch (e) {}

  // 3. Storage event fallback (for tabs that don't support BroadcastChannel)
  try {
    localStorage.setItem('thuedo_latest_broadcast_alert', JSON.stringify({
      title,
      body,
      data: data || {},
      senderSessionId: CLIENT_SESSION_ID,
      timestamp: Date.now()
    }));
    anyDelivered = true;
  } catch (e) {}

  // 4. Server-Side Push via Vercel (nếu có cấu hình)
  const config = getFirebaseConfig();
  if (config) {
    try {
      fetch('/api/send-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body, data })
      }).catch(() => {});
    } catch (e) {}
  }

  return anyDelivered;
}

// Listen for cross-device broadcast notifications
export function listenToCrossDeviceAlerts(
  onAlert: (alert: { title: string; body: string; data?: any }) => void
): () => void {
  const listenStartTime = Date.now();
  let unsubscribeFirestore: (() => void) | null = null;
  let isFirstSnapshot = true;

  // 1. Listen via Firebase Firestore (only if dedicated Firebase is configured)
  const config = getFirebaseConfig();
  if (config) {
    try {
      const app = getApps().length > 0 ? getApp() : initializeApp(config);
      const db = getFirestore(app);
      const q = query(
        collection(db, 'thuedo_cloud_alerts'),
        orderBy('timestamp', 'desc'),
        limit(5)
      );
      unsubscribeFirestore = onSnapshot(q, (snapshot) => {
        if (isFirstSnapshot) {
          isFirstSnapshot = false;
          return;
        }

        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const alertData = change.doc.data();
            if (
              alertData &&
              alertData.timestamp &&
              alertData.timestamp > listenStartTime &&
              Date.now() - alertData.timestamp < 60000 &&
              alertData.senderSessionId !== CLIENT_SESSION_ID
            ) {
              onAlert({
                title: alertData.title,
                body: alertData.body,
                data: alertData.data
              });
            }
          }
        });
      }, (err) => {
        if (err.code === 'permission-denied' || (err.message && err.message.toLowerCase().includes('permissions'))) {
          return;
        }
        console.warn('Firestore subscription status:', err.message);
      });
    } catch (e) {
      console.warn('Firestore listen init error:', e);
    }
  }

  // 2. Listen via BroadcastChannel (local machine)
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel('thuedo_cross_device_notifications');
      channel.onmessage = (event) => {
        if (event.data && event.data.title) {
          onAlert(event.data);
        }
      };
    } catch (e) {}
  }

  // 3. Listen via storage event (cross-tab sync)
  const storageListener = (e: StorageEvent) => {
    if (e.key === 'thuedo_latest_broadcast_alert' && e.newValue) {
      try {
        const parsed = JSON.parse(e.newValue);
        if (parsed && parsed.title) {
          onAlert(parsed);
        }
      } catch (err) {}
    }
  };
  window.addEventListener('storage', storageListener);

  // 4. Listen via Supabase Cloud (đảm bảo 100% đồng bộ giữa PC và điện thoại)
  let supabaseInterval: any = null;
  let lastProcessedSupabaseTime = Date.now() - 3000;

  supabaseInterval = setInterval(async () => {
    try {
      const latestEvent = await fetchFromSupabase('thuedo_latest_push_event');
      if (
        latestEvent &&
        latestEvent.timestamp &&
        latestEvent.timestamp > lastProcessedSupabaseTime &&
        Math.abs(Date.now() - latestEvent.timestamp) < 180000 &&
        latestEvent.senderSessionId !== CLIENT_SESSION_ID
      ) {
        lastProcessedSupabaseTime = latestEvent.timestamp;
        onAlert({
          title: latestEvent.title,
          body: latestEvent.body,
          data: latestEvent.data
        });
      }
    } catch (e) {}
  }, 2000);

  return () => {
    if (unsubscribeFirestore) unsubscribeFirestore();
    if (channel) channel.close();
    window.removeEventListener('storage', storageListener);
    if (supabaseInterval) clearInterval(supabaseInterval);
  };
}

// Play notification chime sound via Web Audio API
export function playNotificationSound() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now); // D5
    gain1.gain.setValueAtTime(0.3, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.35);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(880, now + 0.15); // A5
    gain2.gain.setValueAtTime(0.35, now + 0.15);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.15);
    osc2.stop(now + 0.6);
  } catch (e) {}
}

// Sync lightweight contracts to Firestore cloud doc so Vercel 9AM Cron Job can read them
export async function syncContractsToCloud(contracts: any[]): Promise<void> {
  const config = getFirebaseConfig();
  if (!config) return;

  try {
    const app = getApps().length > 0 ? getApp() : initializeApp(config);
    const db = getFirestore(app);
    const lightweight = (contracts || []).map(c => ({
      id: c.id,
      customerName: c.customerName,
      customerPhone: c.customerPhone,
      startDate: c.startDate,
      endDate: c.endDate,
      status: c.status,
      startTime: c.startTime,
      returnTime: c.returnTime
    }));
    await setDoc(doc(db, 'thuedo_cloud_data', 'contracts'), {
      data: JSON.stringify(lightweight),
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.warn('Sync contracts to cloud doc failed:', err);
  }
}

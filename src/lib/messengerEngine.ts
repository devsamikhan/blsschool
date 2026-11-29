/**
 * messengerEngine.ts
 * ============================================================
 * INSTITUTIONAL P2P MESSENGER & VOICE NOTE ENGINE
 * Offline-first, Zero-Internet LAN Mesh Chat, Audio Notes,
 * and Role-Guarded Classroom Channels.
 * ============================================================
 */

import { ChatMessage, ChatChannel } from '@/types/messenger';
import { reactiveStore } from './reactiveStore';
import { User, Class } from '@/types';
import { dispatchCustomEvent } from './events';

const MESSENGER_EVENT = 'bls_messenger_update';

class MessengerEngine {
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private recordingTimer: any = null;

  // ─────────────────────────────────────────
  // DEFAULT CHANNELS FACTORY FOR USER
  // ─────────────────────────────────────────
  public getChannelsForUser(user: User, classes: Class[]): ChatChannel[] {
    const channels: ChatChannel[] = [
      {
        id: 'chan-global-announcements',
        name: '📢 School-Wide Announcements',
        description: 'Official announcements and notices from Administration.',
        type: 'announcement',
        allowedRoles: ['admin', 'principal', 'teacher', 'student', 'accountant', 'parent'],
        unreadCount: 0,
      },
    ];

    // Faculty Staff Lounge (Only for staff)
    if (['admin', 'principal', 'teacher', 'accountant'].includes(user.role)) {
      channels.push({
        id: 'chan-faculty-lounge',
        name: '☕ Faculty & Staff Lounge',
        description: 'Private faculty coordination and teacher discussions.',
        type: 'faculty',
        allowedRoles: ['admin', 'principal', 'teacher', 'accountant'],
        unreadCount: 0,
      });
    }

    // Classroom Channels
    classes.forEach((cls) => {
      // Include if user is admin/principal OR student in that class OR teacher assigned
      const isEnrolledStudent = user.role === 'student' && user.classId === cls.id;
      const isTeacherOrAdmin = ['admin', 'principal', 'teacher'].includes(user.role);

      if (isEnrolledStudent || isTeacherOrAdmin) {
        channels.push({
          id: `chan-class-${cls.id}`,
          name: `📚 ${cls.name} (${cls.section}) Academic Desk`,
          description: `Classroom discussions, homework queries, and lecture notes.`,
          type: 'classroom',
          classId: cls.id,
          allowedRoles: ['admin', 'principal', 'teacher', 'student', 'parent'],
          unreadCount: 0,
        });
      }
    });

    return channels;
  }

  // ─────────────────────────────────────────
  // MESSAGE RETRIEVAL & FILTERING
  // ─────────────────────────────────────────
  public getMessagesForChannel(channelId: string): ChatMessage[] {
    const all = reactiveStore.getCollection<ChatMessage>('messages');
    return all
      .filter((m) => m.channelId === channelId)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  }

  public getDirectMessagesBetween(userAId: string, userBId: string): ChatMessage[] {
    const all = reactiveStore.getCollection<ChatMessage>('messages');
    return all
      .filter(
        (m) =>
          (m.senderId === userAId && m.recipientId === userBId) ||
          (m.senderId === userBId && m.recipientId === userAId)
      )
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  }

  // ─────────────────────────────────────────
  // SEND MESSAGE MUTATORS
  // ─────────────────────────────────────────
  public sendTextMessage(params: {
    channelId: string;
    sender: User;
    content: string;
    recipientId?: string;
  }): ChatMessage {
    const newMsg: ChatMessage = {
      id: `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      channelId: params.channelId,
      senderId: params.sender.id,
      senderName: params.sender.name,
      senderRole: params.sender.role,
      content: params.content.trim(),
      type: 'text',
      status: 'delivered',
      timestamp: new Date().toISOString(),
      recipientId: params.recipientId,
    };

    const saved = reactiveStore.mutate('messages', 'INSERT', newMsg);
    dispatchCustomEvent(MESSENGER_EVENT);
    return saved;
  }

  public sendVoiceNote(params: {
    channelId: string;
    sender: User;
    audioBase64: string;
    durationSeconds: number;
    recipientId?: string;
  }): ChatMessage {
    const newMsg: ChatMessage = {
      id: `voice-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      channelId: params.channelId,
      senderId: params.sender.id,
      senderName: params.sender.name,
      senderRole: params.sender.role,
      content: '🎙️ Voice Note',
      type: 'voice',
      audioBase64: params.audioBase64,
      audioDurationSeconds: params.durationSeconds,
      status: 'delivered',
      timestamp: new Date().toISOString(),
      recipientId: params.recipientId,
    };

    const saved = reactiveStore.mutate('messages', 'INSERT', newMsg);
    dispatchCustomEvent(MESSENGER_EVENT);
    return saved;
  }

  // ─────────────────────────────────────────
  // AUDIO RECORDING UTILITIES
  // ─────────────────────────────────────────
  public async startAudioRecording(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaRecorder = new MediaRecorder(stream);
      this.audioChunks = [];

      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          this.audioChunks.push(event.data);
        }
      };

      this.mediaRecorder.start(200);
      return true;
    } catch (e) {
      console.warn('[MessengerEngine] Microphone permission denied or unavailable:', e);
      return false;
    }
  }

  public stopAudioRecording(): Promise<{ audioBase64: string; duration: number }> {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder) {
        reject(new Error('Recorder not initialized'));
        return;
      }

      this.mediaRecorder.onstop = () => {
        const audioBlob = new Blob(this.audioChunks, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64 = reader.result as string;
          resolve({
            audioBase64: base64,
            duration: Math.max(1, Math.round(this.audioChunks.length * 0.2)),
          });
        };
        reader.onerror = reject;
        reader.readAsDataURL(audioBlob);

        // Stop all audio tracks to release microphone
        this.mediaRecorder?.stream.getTracks().forEach((track) => track.stop());
      };

      this.mediaRecorder.stop();
    });
  }

  public cancelAudioRecording() {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
      this.mediaRecorder.stream.getTracks().forEach((track) => track.stop());
    }
    this.audioChunks = [];
  }
}

export const messengerEngine = new MessengerEngine();
export { MESSENGER_EVENT };

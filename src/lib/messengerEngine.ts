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
import { getActiveTenantId, normalizeTenantId } from './saas/tenantManager';

const MESSENGER_EVENT = 'bls_messenger_update';
const MAX_TEXT_LENGTH = 4000;
const MAX_MEDIA_BASE64_LENGTH = 7 * 1024 * 1024; // ~5MB binary

export const ALLOWED_IMAGE_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
export const ALLOWED_AUDIO_DATA_URI_RE = /^data:audio\/(webm|mp3|ogg|mp4|mpeg|wav|aac)(?:;codecs=[a-zA-Z0-9._-]+)?;base64,[A-Za-z0-9+/=]+$/i;

export function sanitizeMessageText(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
}

export function isValidAudioDataUri(uri: string): boolean {
  return (
    typeof uri === 'string' &&
    uri.length <= MAX_MEDIA_BASE64_LENGTH &&
    ALLOWED_AUDIO_DATA_URI_RE.test(uri)
  );
}

export function isValidImageDataUri(uri: string): boolean {
  return (
    typeof uri === 'string' &&
    uri.length <= MAX_MEDIA_BASE64_LENGTH &&
    ALLOWED_IMAGE_DATA_URI_RE.test(uri)
  );
}

function resolveTenantId(tenantId?: string): string {
  return normalizeTenantId(tenantId || getActiveTenantId());
}

function scopeChannelId(channelId: string, tenantId: string): string {
  const resolved = resolveTenantId(tenantId);
  const prefix = `${resolved}::`;
  return channelId.startsWith(prefix) ? channelId : `${prefix}${channelId}`;
}

function stripChannelScope(channelId: string): string {
  const idx = channelId.indexOf('::');
  return idx >= 0 ? channelId.slice(idx + 2) : channelId;
}

function assertSenderCanAccessChannel(
  channelId: string,
  sender: User,
  teacherClasses?: Array<{ teacherId?: string; classId?: string }>
): void {
  const baseId = stripChannelScope(channelId);
  if (baseId === 'chan-faculty-lounge') {
    if (!['admin', 'principal', 'vice_principal', 'teacher', 'accountant'].includes(sender.role)) {
      throw new Error(`Unauthorized: role "${sender.role}" cannot access the Faculty Lounge.`);
    }
    return;
  }

  if (baseId === 'chan-global-announcements') {
    if (!['admin', 'principal', 'vice_principal', 'teacher', 'student', 'accountant', 'parent'].includes(sender.role)) {
      throw new Error(`Unauthorized: role "${sender.role}" cannot send to this channel.`);
    }
    return;
  }

  if (baseId.startsWith('chan-class-')) {
    const targetClassId = baseId.slice('chan-class-'.length);
    if (sender.role === 'admin' || sender.role === 'principal' || sender.role === 'vice_principal') {
      return;
    }
    if (sender.role === 'student') {
      if (sender.classId !== targetClassId) {
        throw new Error('Unauthorized: students can only message their own classroom channel.');
      }
      return;
    }
    if (sender.role === 'teacher') {
      if (teacherClasses && teacherClasses.length > 0) {
        const isAssigned = teacherClasses.some(
          (tc) =>
            (tc.teacherId === sender.id || tc.teacherId === sender.schoolId) &&
            tc.classId === targetClassId
        );
        if (!isAssigned && sender.classId !== targetClassId) {
          throw new Error('Unauthorized: teacher is not assigned to this classroom channel.');
        }
      }
      return;
    }
    if (sender.role === 'parent') {
      const tenantId = resolveTenantId(sender.tenantId);
      const childIds = Array.isArray(sender.studentIds) ? sender.studentIds : [];
      if (childIds.length > 0) {
        const users = reactiveStore.getCollection<User>('users', tenantId);
        const hasChildInClass = users.some(
          (u) => childIds.includes(u.id) && u.classId === targetClassId && !u.isArchived
        );
        if (hasChildInClass) return;
      }
      throw new Error('Unauthorized: parents can only access channels for their enrolled children.');
    }
    throw new Error(`Unauthorized: role "${sender.role}" cannot send to this classroom channel.`);
  }

  if (!['admin', 'principal', 'vice_principal', 'teacher', 'student', 'accountant', 'parent'].includes(sender.role)) {
    throw new Error(`Unauthorized: role "${sender.role}" cannot send to this channel.`);
  }
}

class MessengerEngine {
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private recordingTimer: ReturnType<typeof setInterval> | null = null;

  // ─────────────────────────────────────────
  // DEFAULT CHANNELS FACTORY FOR USER
  // ─────────────────────────────────────────
  public getChannelsForUser(user: User, classes: Class[]): ChatChannel[] {
    const tenantId = resolveTenantId(user.tenantId);
    const channels: ChatChannel[] = [
      {
        id: scopeChannelId('chan-global-announcements', tenantId),
        name: '📢 School-Wide Announcements',
        description: 'Official announcements and notices from Administration.',
        type: 'announcement',
        allowedRoles: ['admin', 'principal', 'vice_principal', 'teacher', 'student', 'accountant', 'parent'],
        unreadCount: 0,
      },
    ];

    // Faculty Staff Lounge (Only for staff)
    if (['admin', 'principal', 'vice_principal', 'teacher', 'accountant'].includes(user.role)) {
      channels.push({
        id: scopeChannelId('chan-faculty-lounge', tenantId),
        name: '☕ Faculty & Staff Lounge',
        description: 'Private faculty coordination and teacher discussions.',
        type: 'faculty',
        allowedRoles: ['admin', 'principal', 'vice_principal', 'teacher', 'accountant'],
        unreadCount: 0,
      });
    }

    // Classroom Channels (tenant-scoped)
    classes.forEach((cls) => {
      if (cls.tenantId && normalizeTenantId(cls.tenantId) !== tenantId) {
        return;
      }
      // Include if user is admin/principal OR student in that class OR teacher assigned
      const isEnrolledStudent = user.role === 'student' && user.classId === cls.id;
      const isTeacherOrAdmin = ['admin', 'principal', 'vice_principal', 'teacher'].includes(user.role);

      if (isEnrolledStudent || isTeacherOrAdmin) {
        channels.push({
          id: scopeChannelId(`chan-class-${cls.id}`, tenantId),
          name: `📚 ${cls.name} (${cls.section}) Academic Desk`,
          description: `Classroom discussions, homework queries, and lecture notes.`,
          type: 'classroom',
          classId: cls.id,
          allowedRoles: ['admin', 'principal', 'vice_principal', 'teacher', 'student', 'parent'],
          unreadCount: 0,
        });
      }
    });

    return channels;
  }

  // ─────────────────────────────────────────
  // MESSAGE RETRIEVAL & FILTERING
  // ─────────────────────────────────────────
  public getMessagesForChannel(channelId: string, tenantId?: string, viewerRole?: string): ChatMessage[] {
    const baseId = stripChannelScope(channelId);
    if (baseId === 'chan-faculty-lounge' && viewerRole && !['admin', 'principal', 'vice_principal', 'teacher', 'accountant'].includes(viewerRole)) {
      return [];
    }
    const resolvedTenantId = resolveTenantId(tenantId);
    const scopedId = scopeChannelId(channelId, resolvedTenantId);
    const all = reactiveStore.getCollection<ChatMessage & { tenantId?: string }>('messages', resolvedTenantId);
    return all
      .filter((m) => {
        if (m.tenantId && normalizeTenantId(m.tenantId) !== resolvedTenantId) return false;
        return m.channelId === scopedId || m.channelId === baseId;
      })
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  }

  public getDirectMessagesBetween(userAId: string, userBId: string, tenantId?: string): ChatMessage[] {
    const resolvedTenantId = resolveTenantId(tenantId);
    const all = reactiveStore.getCollection<ChatMessage & { tenantId?: string }>('messages', resolvedTenantId);
    return all
      .filter(
        (m) =>
          (!m.tenantId || normalizeTenantId(m.tenantId) === resolvedTenantId) &&
          ((m.senderId === userAId && m.recipientId === userBId) ||
            (m.senderId === userBId && m.recipientId === userAId))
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
    channel?: ChatChannel;
    teacherClasses?: Array<{ teacherId?: string; classId?: string }>;
    tenantId?: string;
  }): ChatMessage {
    assertSenderCanAccessChannel(params.channelId, params.sender, params.teacherClasses);

    const sanitizedContent = sanitizeMessageText(params.content);
    if (!sanitizedContent) {
      throw new Error('Message content cannot be empty.');
    }

    const resolvedTenantId = resolveTenantId(params.tenantId || params.sender.tenantId);
    const scopedChannelId = scopeChannelId(params.channelId, resolvedTenantId);

    const newMsg: ChatMessage & { tenantId?: string } = {
      id: `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      channelId: scopedChannelId,
      senderId: params.sender.id,
      senderName: sanitizeMessageText(params.sender.name) || params.sender.name,
      senderRole: params.sender.role,
      content: sanitizedContent,
      type: 'text',
      status: 'delivered',
      timestamp: new Date().toISOString(),
      recipientId: params.recipientId,
      tenantId: resolvedTenantId,
    };

    const saved = reactiveStore.mutate('messages', 'INSERT', newMsg, resolvedTenantId);
    dispatchCustomEvent(MESSENGER_EVENT);
    return saved;
  }

  public sendVoiceNote(params: {
    channelId: string;
    sender: User;
    audioBase64: string;
    durationSeconds: number;
    recipientId?: string;
    channel?: ChatChannel;
    teacherClasses?: Array<{ teacherId?: string; classId?: string }>;
    tenantId?: string;
  }): ChatMessage {
    assertSenderCanAccessChannel(params.channelId, params.sender, params.teacherClasses);

    if (!isValidAudioDataUri(params.audioBase64)) {
      throw new Error('Invalid or oversized voice note audio payload.');
    }

    const resolvedTenantId = resolveTenantId(params.tenantId || params.sender.tenantId);
    const scopedChannelId = scopeChannelId(params.channelId, resolvedTenantId);

    const newMsg: ChatMessage & { tenantId?: string } = {
      id: `voice-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      channelId: scopedChannelId,
      senderId: params.sender.id,
      senderName: sanitizeMessageText(params.sender.name) || params.sender.name,
      senderRole: params.sender.role,
      content: '🎙️ Voice Note',
      type: 'voice',
      audioBase64: params.audioBase64,
      audioDurationSeconds: params.durationSeconds,
      status: 'delivered',
      timestamp: new Date().toISOString(),
      recipientId: params.recipientId,
      tenantId: resolvedTenantId,
    };

    const saved = reactiveStore.mutate('messages', 'INSERT', newMsg, resolvedTenantId);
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

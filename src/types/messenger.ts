export type MessageType = 'text' | 'voice' | 'file' | 'announcement';

export interface ChatMessage {
  id: string;
  channelId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  content: string;
  type: MessageType;
  audioBase64?: string;
  audioDurationSeconds?: number;
  attachmentName?: string;
  attachmentSize?: string;
  attachmentBase64?: string;
  status: 'sent' | 'delivered' | 'read';
  timestamp: string;
  recipientId?: string;
}

export interface ChatChannel {
  id: string;
  name: string;
  description: string;
  type: 'announcement' | 'faculty' | 'classroom' | 'direct';
  classId?: string;
  allowedRoles: string[];
  lastMessage?: string;
  lastMessageTime?: string;
  unreadCount: number;
}

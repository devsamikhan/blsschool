import { openDB, DBSchema, IDBPDatabase } from 'idb';

export interface LocalMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  recipient_id: string;
  content: string;
  timestamp: string;
  status: 'sending' | 'sent' | 'delivered' | 'read';
  is_mine: boolean;
  media_url?: string;
  media_type?: string;
}

export interface LocalConversation {
  id: string; // peer user_id
  peer_name: string;
  peer_role: string;
  last_message: string;
  updated_at: string;
  unread_count: number;
}

interface SchoolChatDBSchema extends DBSchema {
  conversations: {
    key: string;
    value: LocalConversation;
    indexes: { 'by-updated': string };
  };
  messages: {
    key: string;
    value: LocalMessage;
    indexes: { 'by-conversation': string; 'by-timestamp': string };
  };
  keys: {
    key: string;
    value: { id: string; keyData: any };
  };
}

const DB_NAME = 'BLSSchoolChatDB';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<SchoolChatDBSchema>> | null = null;

function getDB() {
  if (!dbPromise) {
    dbPromise = openDB<SchoolChatDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('conversations')) {
          const convStore = db.createObjectStore('conversations', { keyPath: 'id' });
          convStore.createIndex('by-updated', 'updated_at');
        }
        if (!db.objectStoreNames.contains('messages')) {
          const msgStore = db.createObjectStore('messages', { keyPath: 'id' });
          msgStore.createIndex('by-conversation', 'conversation_id');
          msgStore.createIndex('by-timestamp', 'timestamp');
        }
        if (!db.objectStoreNames.contains('keys')) {
          db.createObjectStore('keys', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

export const localChatDb = {
  async saveMessage(msg: LocalMessage) {
    const db = await getDB();
    await db.put('messages', msg);

    // Update conversation summary
    const peerId = msg.is_mine ? msg.recipient_id : msg.sender_id;
    const existingConv = await db.get('conversations', peerId);

    const updatedConv: LocalConversation = {
      id: peerId,
      peer_name: existingConv?.peer_name || 'User',
      peer_role: existingConv?.peer_role || 'Member',
      last_message: msg.content,
      updated_at: msg.timestamp,
      unread_count: !msg.is_mine && msg.status !== 'read' 
        ? (existingConv?.unread_count || 0) + 1 
        : (existingConv?.unread_count || 0),
    };

    await db.put('conversations', updatedConv);
  },

  async getMessages(conversationId: string): Promise<LocalMessage[]> {
    const db = await getDB();
    const allMsgs = await db.getAllFromIndex('messages', 'by-conversation', conversationId);
    return allMsgs.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  },

  async getConversations(): Promise<LocalConversation[]> {
    const db = await getDB();
    const convs = await db.getAll('conversations');
    return convs.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
  },

  async updateMessageStatus(messageId: string, status: 'sending' | 'sent' | 'delivered' | 'read') {
    const db = await getDB();
    const msg = await db.get('messages', messageId);
    if (msg) {
      msg.status = status;
      await db.put('messages', msg);
    }
  },

  async clearUnread(conversationId: string) {
    const db = await getDB();
    const conv = await db.get('conversations', conversationId);
    if (conv) {
      conv.unread_count = 0;
      await db.put('conversations', conv);
    }
  },

  async saveKeyPair(id: string, keyData: any) {
    const db = await getDB();
    await db.put('keys', { id, keyData });
  },

  async getKeyPair(id: string) {
    const db = await getDB();
    const record = await db.get('keys', id);
    return record?.keyData || null;
  }
};

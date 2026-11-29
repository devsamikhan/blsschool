import { useEffect, useState } from 'react';
import { wsService } from '../services/wsService';

export function usePresence() {
  const [onlineUsers, setOnlineUsers] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const unsubscribe = wsService.subscribePresence((userId, status) => {
      setOnlineUsers(prev => ({
        ...prev,
        [userId]: status === 'online'
      }));
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const isUserOnline = (userId: string) => !!onlineUsers[userId];

  return { onlineUsers, isUserOnline };
}

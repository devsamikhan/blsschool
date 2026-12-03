import React, { useState, useEffect, useRef } from 'react';
import { 
  MessageSquare, Send, Lock, Check, CheckCheck, Clock, 
  Search, X, Megaphone, Mic, Square, Trash2, Paperclip, Volume2,
  ChevronLeft, Play, Pause
} from 'lucide-react';
import { wsService, SignalMessage } from '../../services/wsService';
import { localChatDb, LocalMessage, LocalConversation } from '../../services/localChatDb';
import { usePresence } from '../../hooks/usePresence';
import { voiceRecorder } from '../../services/voiceRecorder';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useLocation } from 'react-router-dom';
import { isValidAudioDataUri, isValidImageDataUri, sanitizeMessageText } from '../../lib/messengerEngine';
import { toast } from 'sonner';

interface SchoolMessengerProps {
  currentUserId?: string;
  currentUserName?: string;
  currentUserRole?: string;
}

export const SchoolMessenger: React.FC<SchoolMessengerProps> = ({
  currentUserId,
  currentUserName: _currentUserName,
  currentUserRole: _currentUserRole
}) => {
  const { user } = useAuth();
  const location = useLocation();
  const resolvedUserId = user?.id || currentUserId || '';
  const resolvedTenantId = user?.tenantId;

  const [isOpen, setIsOpen] = useState(false);
  const [conversations, setConversations] = useState<LocalConversation[]>([]);
  const [activePeerId, setActivePeerId] = useState<string | null>(null);
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [totalUnread, setTotalUnread] = useState(0);

  // Voice recording & playback state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);

  const { isUserOnline } = usePresence();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      audioPlayerRef.current?.pause();
    };
  }, []);

  const handlePlayAudio = (msgId: string, audioUrl: string) => {
    if (!isValidAudioDataUri(audioUrl)) {
      toast.error('Blocked invalid or untrusted audio attachment.');
      return;
    }

    if (playingAudioId === msgId) {
      audioPlayerRef.current?.pause();
      setPlayingAudioId(null);
      return;
    }

    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
    }

    const audio = new Audio(audioUrl);
    audioPlayerRef.current = audio;
    setPlayingAudioId(msgId);

    audio.onended = () => setPlayingAudioId(null);
    audio.onerror = () => setPlayingAudioId(null);
    audio.play().catch(() => setPlayingAudioId(null));
  };

  const demoContacts: LocalConversation[] = [
    { id: 'parent_101', peer_name: 'Muhammad Ali (Parent)', peer_role: 'Parent', last_message: 'Assalam-o-Alaikum, is the fee voucher issued?', updated_at: new Date().toISOString(), unread_count: 1 },
    { id: 'teacher_201', peer_name: 'Sir Usman (Maths Teacher)', peer_role: 'Teacher', last_message: 'Class 5-A homework submitted.', updated_at: new Date().toISOString(), unread_count: 0 },
    { id: 'class_5a_broadcast', peer_name: '📢 Class 5-A Broadcast Channel', peer_role: 'Broadcast', last_message: 'Notice: Parent-Teacher Meeting tomorrow.', updated_at: new Date().toISOString(), unread_count: 0 },
  ];

  const loadConversations = async () => {
    if (!resolvedUserId) return;
    const localConvs = await localChatDb.getConversations(resolvedTenantId);
    if (localConvs.length === 0) {
      for (const c of demoContacts) {
        const seedMsg: LocalMessage = {
          id: `seed_${c.id}`,
          conversation_id: c.id,
          sender_id: c.id,
          recipient_id: resolvedUserId,
          content: c.last_message,
          timestamp: c.updated_at,
          status: 'read',
          is_mine: false,
        };
        await localChatDb.saveMessage(seedMsg, resolvedTenantId);
      }
      setConversations(demoContacts);
    } else {
      setConversations(localConvs);
    }

    const unreadSum = localConvs.reduce((acc, c) => acc + (c.unread_count || 0), 0);
    setTotalUnread(unreadSum);
  };

  const loadMessages = async (peerId: string) => {
    const msgs = await localChatDb.getMessages(peerId, resolvedTenantId);
    setMessages(msgs);
    await localChatDb.clearUnread(peerId, resolvedTenantId);
    await loadConversations();
  };

  useEffect(() => {
    if (!user || location.pathname === '/login') return;

    loadConversations();

    const unsubscribeMsgs = wsService.subscribeMessages(async (_signal: SignalMessage) => {
      if (activePeerId) {
        await loadMessages(activePeerId);
      } else {
        await loadConversations();
      }
    });

    return () => {
      unsubscribeMsgs();
    };
  }, [activePeerId, user, location.pathname]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // If user is not logged in or on the login page, DO NOT render the messenger button
  if (!user || location.pathname === '/login') {
    return null;
  }

  const handleSelectPeer = (peerId: string) => {
    setActivePeerId(peerId);
    loadMessages(peerId);
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const textToSend = sanitizeMessageText(inputText);
    if (!textToSend || !activePeerId || !resolvedUserId) return;

    setInputText('');

    await wsService.relayPayload(activePeerId, { text: textToSend }, resolvedUserId);
    await loadMessages(activePeerId);
  };

  // Voice Note Recording Logic
  const handleStartRecording = async () => {
    const success = await voiceRecorder.startRecording();
    if (success) {
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds(prev => prev + 1);
      }, 1000);
    }
  };

  const handleStopRecordingAndSend = async () => {
    if (!recordingTimerRef.current) return;
    clearInterval(recordingTimerRef.current);
    setIsRecording(false);

    const audioBlob = await voiceRecorder.stopRecording();
    if (audioBlob && activePeerId && resolvedUserId) {
      const reader = new FileReader();
      reader.readAsDataURL(audioBlob);
      reader.onloadend = async () => {
        const base64Audio = reader.result as string;
        if (!isValidAudioDataUri(base64Audio)) {
          toast.error('Invalid or oversized voice note.');
          return;
        }
        await wsService.relayPayload(
          activePeerId,
          {
            text: '🎤 Voice Note',
            media_url: base64Audio,
            media_type: 'audio'
          },
          resolvedUserId
        );
        await loadMessages(activePeerId);
      };
    }
  };

  const handleCancelRecording = () => {
    if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
    voiceRecorder.cancelRecording();
    setIsRecording(false);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activePeerId || !resolvedUserId) return;

    const allowedImageMimes = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
    if (!allowedImageMimes.has(file.type)) {
      toast.error('Only PNG, JPEG, WEBP, and GIF images are allowed.');
      e.target.value = '';
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('Attachment exceeds 5MB limit.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onloadend = async () => {
      const base64Data = reader.result as string;
      if (!isValidImageDataUri(base64Data)) {
        toast.error('Blocked invalid image payload.');
        return;
      }
      await wsService.relayPayload(
        activePeerId,
        {
          text: '📷 Image Attachment',
          media_url: base64Data,
          media_type: 'image'
        },
        resolvedUserId
      );
      await loadMessages(activePeerId);
    };
  };

  const handleQuickTemplate = (template: string) => {
    setInputText(template);
  };

  const activePeer = conversations.find(c => c.id === activePeerId);
  const filteredConversations = conversations.filter(c => 
    c.peer_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    c.peer_role.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <>
      {/* Sleek, Professional Floating Launcher Button */}
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-6 right-4 lg:right-6 z-40 min-h-[44px] min-w-[44px] flex items-center justify-center gap-2 bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-700/60 dark:border-slate-300 font-semibold px-3.5 py-2.5 rounded-full shadow-2xl hover:scale-105 active:scale-95 transition-all text-xs"
        title="Open School Messenger"
      >
        <MessageSquare className="w-4 h-4 text-emerald-400 dark:text-emerald-600 shrink-0" />
        <span className="hidden sm:inline">School Messenger</span>
        {totalUnread > 0 && (
          <span className="bg-rose-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center shrink-0">
            {totalUnread}
          </span>
        )}
      </button>

      {/* Modern Professional Chat Drawer */}
      {isOpen && (
        <div className="fixed inset-0 z-[99999] flex justify-end bg-slate-950/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="w-full max-w-3xl bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 h-[100dvh] pt-safe pb-safe pl-safe pr-safe flex flex-col shadow-2xl">
            
            {/* Top Bar Header */}
            <div className="min-h-[56px] border-b border-slate-200 dark:border-slate-800 px-3 sm:px-5 py-2 flex items-center justify-between gap-2 bg-slate-50/80 dark:bg-slate-900/80 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="p-1.5 rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 shrink-0">
                  <MessageSquare className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2 min-w-0">
                    <span className="truncate">School Messenger</span>
                    <span className="text-[9px] bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.2 rounded font-mono uppercase shrink-0">
                      Encrypted P2P
                    </span>
                  </h2>
                  <p className="text-[10px] text-slate-400 truncate">Zero Server Logging &bull; Direct Peer Sync</p>
                </div>
              </div>
              
              <button
                type="button"
                onClick={() => {
                  audioPlayerRef.current?.pause();
                  setPlayingAudioId(null);
                  setIsOpen(false);
                }}
                aria-label="Close Messenger"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-slate-800 transition-colors shrink-0"
                title="Close Messenger"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Layout Container: <md single-pane toggle, md+ side-by-side */}
            <div className="flex-1 flex overflow-hidden min-h-0">
              
              {/* Sidebar: Conversations List */}
              <div
                className={`${
                  activePeerId ? 'hidden md:flex' : 'flex'
                } w-full md:w-72 md:border-r border-slate-200 dark:border-slate-800 flex-col bg-slate-50/50 dark:bg-slate-950/30 shrink-0 min-h-0`}
              >
                <div className="p-2.5 border-b border-slate-200 dark:border-slate-800">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      type="text"
                      placeholder="Search contacts..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full min-w-0 min-h-[44px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
                  {filteredConversations.map((c) => {
                    const online = isUserOnline(c.id);
                    const isActive = activePeerId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleSelectPeer(c.id)}
                        className={`w-full text-left min-h-[44px] p-3 cursor-pointer transition-colors flex items-start gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-800/50 ${
                          isActive ? 'bg-slate-100 dark:bg-slate-800 border-l-2 border-indigo-600' : ''
                        }`}
                      >
                        <div className="relative shrink-0">
                          <div className="w-8 h-8 rounded-lg bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-300 font-bold text-xs">
                            {c.peer_role === 'Broadcast' ? (
                              <Megaphone className="w-4 h-4 text-indigo-500" />
                            ) : (
                              c.peer_name.charAt(0)
                            )}
                          </div>
                          {online && (
                            <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 bg-emerald-500 border border-white dark:border-slate-900 rounded-full"></span>
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <h4 className="text-xs font-bold text-slate-900 dark:text-white truncate">{c.peer_name}</h4>
                            <span className="text-[9px] text-slate-400 font-mono shrink-0">
                              {new Date(c.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 truncate mt-0.5">{c.last_message}</p>
                        </div>

                        {c.unread_count > 0 && (
                          <span className="bg-rose-500 text-white font-bold text-[9px] w-4 h-4 rounded-full flex items-center justify-center shrink-0">
                            {c.unread_count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Main Chat Pane */}
              <div
                className={`${
                  activePeerId ? 'flex' : 'hidden md:flex'
                } flex-1 flex-col bg-white dark:bg-slate-900 min-w-0 min-h-0`}
              >
                {activePeerId && activePeer ? (
                  <>
                    <div className="min-h-[48px] border-b border-slate-200 dark:border-slate-800 px-3 sm:px-4 py-1.5 flex items-center justify-between gap-2 bg-slate-50/40 dark:bg-slate-900/40 shrink-0">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => setActivePeerId(null)}
                          aria-label="Back to conversations"
                          className="md:hidden min-h-[44px] min-w-[44px] -ml-1.5 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                        >
                          <ChevronLeft className="w-5 h-5" />
                        </button>
                        <div className="relative shrink-0">
                          <div className="w-7 h-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800">
                            {activePeer.peer_name.charAt(0)}
                          </div>
                          {isUserOnline(activePeer.id) && (
                            <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 bg-emerald-500 border border-white dark:border-slate-900 rounded-full"></span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-xs font-bold text-slate-900 dark:text-white truncate">{activePeer.peer_name}</h3>
                          <p className="text-[10px] text-slate-400 flex items-center gap-1 truncate">
                            {isUserOnline(activePeer.id) ? (
                              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Online</span>
                            ) : (
                              <span>Offline</span>
                            )}
                            &bull; <Lock className="w-2.5 h-2.5 text-emerald-500 inline shrink-0" /> Encrypted
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Messages Scroll Area */}
                    <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 bg-slate-50/30 dark:bg-slate-950/20 min-h-0">
                      {messages.map((m) => {
                        const isMine = m.is_mine;
                        const isAudio = (m.media_type === 'audio' || (m.media_url && m.media_url.startsWith('data:audio'))) && isValidAudioDataUri(m.media_url || '');
                        const isImage = (m.media_type === 'image' || (m.media_url && m.media_url.startsWith('data:image'))) && isValidImageDataUri(m.media_url || '');

                        return (
                          <div
                            key={m.id}
                            className={`flex flex-col min-w-0 ${isMine ? 'items-end' : 'items-start'}`}
                          >
                            <div
                              className={`max-w-[85%] sm:max-w-[80%] min-w-0 rounded-xl px-3.5 py-2 text-xs shadow-2xs ${
                                isMine
                                  ? 'bg-indigo-600 text-white rounded-tr-none'
                                  : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-tl-none border border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              <p className="whitespace-pre-wrap break-words leading-relaxed">{m.content}</p>

                              {isAudio && m.media_url && (
                                <div className="mt-2 pt-2 border-t border-current/15 flex items-center gap-2.5 min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => handlePlayAudio(m.id, m.media_url!)}
                                    aria-label={playingAudioId === m.id ? 'Pause voice note' : 'Play voice note'}
                                    className={`min-h-[44px] min-w-[44px] w-11 h-11 rounded-full flex items-center justify-center shrink-0 transition shadow-sm ${
                                      isMine
                                        ? 'bg-white text-indigo-600 hover:bg-indigo-50'
                                        : 'bg-indigo-600 text-white hover:bg-indigo-700'
                                    }`}
                                  >
                                    {playingAudioId === m.id ? (
                                      <Pause className="w-4 h-4" />
                                    ) : (
                                      <Play className="w-4 h-4 ml-0.5" />
                                    )}
                                  </button>
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="text-[11px] font-semibold flex items-center gap-1 truncate">
                                      <Volume2 className="w-3.5 h-3.5 shrink-0 opacity-80" />
                                      <span className="truncate">
                                        {playingAudioId === m.id ? 'Playing Voice Note...' : 'Voice Note'}
                                      </span>
                                    </div>
                                    <div className="w-full max-w-[140px] h-1.5 bg-black/15 dark:bg-white/20 rounded-full overflow-hidden">
                                      <div
                                        className={`h-full rounded-full transition-all duration-300 ${
                                          isMine ? 'bg-white' : 'bg-indigo-600'
                                        } ${playingAudioId === m.id ? 'w-full animate-pulse' : 'w-1/3'}`}
                                      />
                                    </div>
                                  </div>
                                </div>
                              )}

                              {isImage && m.media_url && (
                                <div className="mt-2 rounded-lg overflow-hidden border border-white/20">
                                  <img src={m.media_url} alt="Attachment" className="max-h-40 w-auto max-w-full object-cover rounded" />
                                </div>
                              )}
                              
                              <div className="flex items-center justify-end gap-1 mt-1 text-[9px] opacity-70">
                                <span>
                                  {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>

                                {isMine && (
                                  <span>
                                    {m.status === 'sending' && <Clock className="w-2.5 h-2.5 animate-spin" />}
                                    {m.status === 'sent' && <Check className="w-2.5 h-2.5" />}
                                    {m.status === 'delivered' && <CheckCheck className="w-2.5 h-2.5" />}
                                    {m.status === 'read' && <CheckCheck className="w-2.5 h-2.5 text-sky-200 font-bold" />}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                      <div ref={messagesEndRef} />
                    </div>

                    {/* Quick Templates */}
                    <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-950/40 border-t border-slate-200 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto text-xs shrink-0">
                      <span className="text-slate-400 font-mono text-[10px] whitespace-nowrap">Templates:</span>
                      <button
                        type="button"
                        onClick={() => handleQuickTemplate("Notice: Dear Parent, kindly review the monthly academic update.")}
                        className="min-h-[44px] sm:min-h-[32px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 px-2.5 py-1 rounded-lg text-[11px] whitespace-nowrap hover:border-indigo-400 shrink-0"
                      >
                        Academic Notice
                      </button>
                      <button
                        type="button"
                        onClick={() => handleQuickTemplate("Notice: Class homework assigned for today. Please review.")}
                        className="min-h-[44px] sm:min-h-[32px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 px-2.5 py-1 rounded-lg text-[11px] whitespace-nowrap hover:border-indigo-400 shrink-0"
                      >
                        Homework Alert
                      </button>
                    </div>

                    {/* Input Bar & Recording UI */}
                    <div className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-1.5 shrink-0">
                      {isRecording ? (
                        <div className="flex-1 flex flex-wrap items-center justify-between gap-2 bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800 rounded-xl px-3 py-1.5 text-rose-600 dark:text-rose-400 text-xs min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping shrink-0"></span>
                            <span className="font-mono text-xs truncate">Recording... ({recordingSeconds}s)</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button 
                              type="button" 
                              onClick={handleCancelRecording}
                              aria-label="Cancel recording"
                              className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-rose-100 dark:hover:bg-rose-900/40 rounded-lg text-rose-500"
                              title="Cancel"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                            <button 
                              type="button" 
                              onClick={handleStopRecordingAndSend}
                              aria-label="Send recording"
                              className="min-h-[44px] min-w-[44px] flex items-center justify-center bg-rose-600 text-white rounded-lg hover:bg-rose-500"
                              title="Send"
                            >
                              <Square className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      ) : (
                        <form onSubmit={handleSendMessage} className="flex-1 flex items-center gap-1.5 min-w-0">
                          <input 
                            type="file" 
                            ref={fileInputRef} 
                            onChange={handleFileUpload} 
                            className="hidden" 
                          />
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            aria-label="Attach File"
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                            title="Attach File"
                          >
                            <Paperclip className="w-4 h-4" />
                          </button>

                          <input
                            type="text"
                            placeholder="Type message..."
                            value={inputText}
                            onChange={(e) => setInputText(e.target.value)}
                            className="flex-1 min-w-0 min-h-[44px] bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-indigo-500 text-slate-900 dark:text-white"
                          />

                          <button
                            type="button"
                            onClick={handleStartRecording}
                            aria-label="Record Voice Note"
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                            title="Record Voice Note"
                          >
                            <Mic className="w-4 h-4" />
                          </button>

                          <button
                            type="submit"
                            aria-label="Send message"
                            disabled={!inputText.trim()}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white transition-colors shrink-0"
                          >
                            <Send className="w-4 h-4" />
                          </button>
                        </form>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-400">
                    <MessageSquare className="w-10 h-10 mb-2 opacity-40" />
                    <h3 className="text-xs font-bold text-slate-600 dark:text-slate-300">Select a Conversation</h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Choose a teacher, parent, or broadcast group to start messaging.
                    </p>
                  </div>
                )}
              </div>

            </div>
          </div>
        </div>
      )}
    </>
  );
};

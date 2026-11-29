import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { ChatMessage, ChatChannel } from '@/types/messenger';
import { messengerEngine, MESSENGER_EVENT } from '@/lib/messengerEngine';
import { getAllClasses, getAllUsers } from '@/lib/api';
import { Class, User } from '@/types';
import { 
  MessageSquare, X, Send, Mic, Square, Play, Pause, 
  Volume2, Users, Search, Radio, ChevronLeft, ShieldCheck, 
  Sparkles, CheckCheck
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

export function InstitutionalMessenger() {
  const { user } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [activeChannelId, setActiveChannelId] = useState<string>('chan-global-announcements');
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  
  // Voice Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recordingIntervalRef = useRef<any>(null);

  // Audio Playback State
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  // ─────────────────────────────────────────
  // LOAD CHANNELS & DATA
  // ─────────────────────────────────────────
  const fetchMetadata = async () => {
    if (!user) return;
    try {
      const [c, u] = await Promise.all([getAllClasses(), getAllUsers()]);
      setClasses(c);
      setAllUsers(u);
      const userChannels = messengerEngine.getChannelsForUser(user, c);
      setChannels(userChannels);
    } catch {
      // ignore
    }
  };

  const fetchMessages = () => {
    if (!activeChannelId) return;
    const msgs = messengerEngine.getMessagesForChannel(activeChannelId);
    setMessages(msgs);
  };

  useEffect(() => {
    fetchMetadata();
  }, [user]);

  useEffect(() => {
    fetchMessages();
  }, [activeChannelId]);

  useEffect(() => {
    const handleUpdate = () => {
      fetchMessages();
      if (user) {
        setChannels(messengerEngine.getChannelsForUser(user, classes));
      }
    };
    window.addEventListener(MESSENGER_EVENT, handleUpdate);
    window.addEventListener('bls_reactive_store_mesh', handleUpdate);
    return () => {
      window.removeEventListener(MESSENGER_EVENT, handleUpdate);
      window.removeEventListener('bls_reactive_store_mesh', handleUpdate);
    };
  }, [activeChannelId, user, classes]);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  // ─────────────────────────────────────────
  // AUDIO CONTROLS
  // ─────────────────────────────────────────
  const handleStartRecording = async () => {
    const started = await messengerEngine.startAudioRecording();
    if (started) {
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingIntervalRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } else {
      toast.error('Microphone permission required for voice notes.');
    }
  };

  const handleStopAndSendVoice = async () => {
    if (!user) return;
    clearInterval(recordingIntervalRef.current);
    setIsRecording(false);
    try {
      const { audioBase64, duration } = await messengerEngine.stopAudioRecording();
      messengerEngine.sendVoiceNote({
        channelId: activeChannelId,
        sender: user,
        audioBase64,
        durationSeconds: duration,
      });
      toast.success('🎙️ Voice note sent to channel');
    } catch {
      toast.error('Failed to encode voice note.');
    }
  };

  const handleCancelRecording = () => {
    clearInterval(recordingIntervalRef.current);
    setIsRecording(false);
    setRecordingSeconds(0);
    messengerEngine.cancelAudioRecording();
  };

  const handlePlayAudio = (msgId: string, audioBase64: string) => {
    if (playingAudioId === msgId) {
      audioPlayerRef.current?.pause();
      setPlayingAudioId(null);
      return;
    }

    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
    }

    const audio = new Audio(audioBase64);
    audioPlayerRef.current = audio;
    setPlayingAudioId(msgId);

    audio.onended = () => setPlayingAudioId(null);
    audio.onerror = () => setPlayingAudioId(null);
    audio.play();
  };

  // ─────────────────────────────────────────
  // SEND TEXT MESSAGE
  // ─────────────────────────────────────────
  const handleSendMessage = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputText.trim() || !user) return;

    messengerEngine.sendTextMessage({
      channelId: activeChannelId,
      sender: user,
      content: inputText,
    });

    setInputText('');
  };

  const activeChannel = useMemo(() => {
    return channels.find((c) => c.id === activeChannelId) || channels[0];
  }, [channels, activeChannelId]);

  const filteredChannels = useMemo(() => {
    if (!searchQuery.trim()) return channels;
    return channels.filter((c) =>
      c.name.toLowerCase().includes(searchQuery.toLowerCase())
    );
  }, [channels, searchQuery]);

  const unreadTotal = useMemo(() => {
    return channels.reduce((acc, c) => acc + c.unreadCount, 0);
  }, [channels]);

  if (!user) return null;

  return (
    <>
      {/* FLOATING TRIGGER BUTTON */}
      <div className="fixed bottom-6 right-6 z-50">
        <button
          onClick={() => setIsOpen(!isOpen)}
          className={cn(
            "relative flex items-center gap-2.5 px-4 py-3 rounded-full shadow-2xl transition-all duration-300 font-medium text-sm",
            "bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 active:scale-95",
            "border border-white/20 backdrop-blur-md"
          )}
          title="Institutional Messenger"
        >
          <div className="relative">
            <MessageSquare className="w-5 h-5" />
            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-emerald-400 rounded-full ring-2 ring-indigo-600 animate-pulse" />
          </div>
          <span className="hidden sm:inline font-semibold">Campus Mesh</span>
          {unreadTotal > 0 && (
            <span className="px-1.5 py-0.5 text-xs font-bold bg-rose-500 text-white rounded-full">
              {unreadTotal}
            </span>
          )}
        </button>
      </div>

      {/* MESSENGER SLIDE-OVER WINDOW */}
      {isOpen && (
        <div className="fixed bottom-20 right-4 sm:right-6 z-50 w-[94vw] sm:w-[500px] h-[600px] max-h-[85vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-bottom-5 duration-200">
          
          {/* TOP HEADER */}
          <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-indigo-500/20 text-indigo-400 rounded-xl border border-indigo-500/30">
                <Radio className="w-4 h-4 text-emerald-400 animate-pulse" />
              </div>
              <div>
                <h3 className="font-bold text-sm text-slate-100 flex items-center gap-1.5">
                  BLS Campus Messenger
                  <span className="px-1.5 py-0.2 text-[10px] bg-emerald-500/20 text-emerald-300 rounded font-mono">
                    LAN Mesh
                  </span>
                </h3>
                <p className="text-xs text-slate-400">Zero-Internet Encrypted Network</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setIsOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* MAIN BODY: 2-COLUMN LAYOUT */}
          <div className="flex-1 flex overflow-hidden">
            
            {/* CHANNELS SIDEBAR */}
            <div className="w-44 sm:w-48 bg-slate-50 dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 flex flex-col p-2 gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Filter channels..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>

              <div className="flex-1 overflow-y-auto space-y-1">
                {filteredChannels.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setActiveChannelId(c.id)}
                    className={cn(
                      "w-full text-left p-2 rounded-xl text-xs transition-all flex flex-col gap-0.5",
                      activeChannelId === c.id
                        ? "bg-indigo-600 text-white font-semibold shadow-sm"
                        : "text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/60"
                    )}
                  >
                    <span className="truncate font-medium">{c.name}</span>
                    <span className={cn("text-[10px] truncate", activeChannelId === c.id ? "text-indigo-200" : "text-slate-400")}>
                      {c.type === 'classroom' ? 'Class Channel' : 'Institutional'}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* CHAT THREAD & COMPOSER */}
            <div className="flex-1 flex flex-col bg-white dark:bg-slate-900">
              
              {/* CHANNEL HEADER */}
              <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-900/50 flex items-center justify-between">
                <div>
                  <h4 className="font-semibold text-xs text-slate-900 dark:text-slate-100 truncate max-w-[200px]">
                    {activeChannel?.name || 'Class Channel'}
                  </h4>
                  <p className="text-[10px] text-slate-400 truncate max-w-[200px]">
                    {activeChannel?.description}
                  </p>
                </div>
                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-mono">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  Live Sync
                </span>
              </div>

              {/* MESSAGE FEED */}
              <div className="flex-1 p-4 overflow-y-auto space-y-3">
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 p-4">
                    <Sparkles className="w-8 h-8 text-indigo-400 mb-2 opacity-50" />
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Channel conversation started
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Send a message or voice note to collaborate over local Wi-Fi.
                    </p>
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isMe = msg.senderId === user.id;
                    return (
                      <div
                        key={msg.id}
                        className={cn("flex flex-col", isMe ? "items-end" : "items-start")}
                      >
                        <div className="flex items-center gap-1.5 mb-1 text-[10px] text-slate-400">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            {isMe ? 'You' : msg.senderName}
                          </span>
                          <span className="px-1 py-0.2 bg-slate-100 dark:bg-slate-800 rounded uppercase font-mono text-[9px]">
                            {msg.senderRole}
                          </span>
                        </div>

                        <div
                          className={cn(
                            "max-w-[85%] rounded-2xl p-3 text-xs leading-relaxed shadow-sm",
                            isMe
                              ? "bg-indigo-600 text-white rounded-br-none"
                              : "bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-bl-none"
                          )}
                        >
                          {msg.type === 'voice' && msg.audioBase64 ? (
                            <div className="flex items-center gap-3 py-0.5">
                              <button
                                onClick={() => handlePlayAudio(msg.id, msg.audioBase64!)}
                                className={cn(
                                  "w-8 h-8 rounded-full flex items-center justify-center transition shadow-sm",
                                  isMe
                                    ? "bg-white text-indigo-600 hover:bg-indigo-50"
                                    : "bg-indigo-600 text-white hover:bg-indigo-700"
                                )}
                              >
                                {playingAudioId === msg.id ? (
                                  <Pause className="w-4 h-4" />
                                ) : (
                                  <Play className="w-4 h-4 ml-0.5" />
                                )}
                              </button>
                              <div className="space-y-0.5">
                                <div className="text-[11px] font-semibold flex items-center gap-1">
                                  <Volume2 className="w-3.5 h-3.5 opacity-70" />
                                  Voice Memo ({msg.audioDurationSeconds || 2}s)
                                </div>
                                <div className="w-24 h-1 bg-black/10 dark:bg-white/20 rounded-full overflow-hidden">
                                  <div
                                    className={cn(
                                      "h-full rounded-full transition-all duration-300",
                                      isMe ? "bg-white" : "bg-indigo-600",
                                      playingAudioId === msg.id ? "w-full animate-pulse" : "w-1/3"
                                    )}
                                  />
                                </div>
                              </div>
                            </div>
                          ) : (
                            <p className="whitespace-pre-wrap">{msg.content}</p>
                          )}

                          <div className={cn("mt-1 text-[9px] flex items-center justify-end gap-1 opacity-70")}>
                            <span>
                              {new Date(msg.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                            {isMe && <CheckCheck className="w-3 h-3 text-emerald-300" />}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* COMPOSER */}
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                {isRecording ? (
                  <div className="flex items-center justify-between bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-2xl px-4 py-2 animate-pulse">
                    <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400 font-mono text-xs font-semibold">
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-ping" />
                      Recording Voice Note... ({recordingSeconds}s)
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={handleCancelRecording}
                        className="text-xs text-slate-500 hover:text-slate-700 h-7"
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        onClick={handleStopAndSendVoice}
                        className="bg-rose-600 hover:bg-rose-700 text-white text-xs h-7 gap-1"
                      >
                        <Send className="w-3 h-3" />
                        Send Note
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleSendMessage} className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder={`Message ${activeChannel?.name || 'Class'}...`}
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      className="flex-1 px-3.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                    />

                    <button
                      type="button"
                      onClick={handleStartRecording}
                      title="Record Voice Note"
                      className="p-2 bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl hover:bg-slate-300 dark:hover:bg-slate-700 transition"
                    >
                      <Mic className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    </button>

                    <Button
                      type="submit"
                      disabled={!inputText.trim()}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl px-3 py-2 h-auto"
                    >
                      <Send className="w-4 h-4" />
                    </Button>
                  </form>
                )}
              </div>

            </div>
          </div>

        </div>
      )}
    </>
  );
}

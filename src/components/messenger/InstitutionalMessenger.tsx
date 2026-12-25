import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { ChatMessage, ChatChannel } from '@/types/messenger';
import { messengerEngine, MESSENGER_EVENT, isValidAudioDataUri } from '@/lib/messengerEngine';
import { getAllClasses } from '@/lib/api';
import { Class } from '@/types';
import { 
  MessageSquare, X, Send, Mic, Play, Pause, 
  Volume2, Radio, ChevronLeft, CheckCheck
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SearchBar } from '@/components/common/SearchBar';
import { matchesSmartSearch } from '@/lib/search/smartSearch';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

export function InstitutionalMessenger() {
  const { user } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [activeChannelId, setActiveChannelId] = useState<string>('chan-global-announcements');
  const [mobileShowThread, setMobileShowThread] = useState(false);
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  
  // Voice Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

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
      const c = await getAllClasses();
      setClasses(c);
      const userChannels = messengerEngine.getChannelsForUser(user, c);
      setChannels(userChannels);
    } catch {
      // ignore
    }
  };

  const fetchMessages = () => {
    if (!activeChannelId) return;
    const msgs = messengerEngine.getMessagesForChannel(activeChannelId, user?.tenantId, user?.role);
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
    return () => {
      window.removeEventListener(MESSENGER_EVENT, handleUpdate);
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
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    setIsRecording(false);
    try {
      const { audioBase64, duration } = await messengerEngine.stopAudioRecording();
      messengerEngine.sendVoiceNote({
        channelId: activeChannelId,
        sender: user,
        audioBase64,
        durationSeconds: duration,
      });
      toast.success('Voice note sent');
    } catch {
      toast.error('Failed to encode voice note.');
    }
  };

  const handleCancelRecording = () => {
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    setIsRecording(false);
    setRecordingSeconds(0);
    messengerEngine.cancelAudioRecording();
  };

  const handlePlayAudio = (msgId: string, audioBase64: string) => {
    if (!isValidAudioDataUri(audioBase64)) {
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

    const audio = new Audio(audioBase64);
    audioPlayerRef.current = audio;
    setPlayingAudioId(msgId);

    audio.onended = () => setPlayingAudioId(null);
    audio.onerror = () => setPlayingAudioId(null);
    audio.play().catch(() => setPlayingAudioId(null));
  };

  // ─────────────────────────────────────────
  // SEND TEXT MESSAGE
  // ─────────────────────────────────────────
  const handleSendMessage = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputText.trim() || !user) return;

    try {
      messengerEngine.sendTextMessage({
        channelId: activeChannelId,
        sender: user,
        content: inputText,
      });
      setInputText('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to send message.');
    }
  };

  const activeChannel = useMemo(() => {
    return channels.find((c) => c.id === activeChannelId) || channels[0];
  }, [channels, activeChannelId]);

  const filteredChannels = useMemo(() => {
    if (!searchQuery.trim()) return channels;
    return channels.filter((c) =>
      matchesSmartSearch(
        [
          { value: c.name, weight: 1.4 },
          c.description,
          c.type,
          c.lastMessage,
        ],
        searchQuery
      )
    );
  }, [channels, searchQuery]);

  const unreadTotal = useMemo(() => {
    return channels.reduce((acc, c) => acc + c.unreadCount, 0);
  }, [channels]);

  if (!user) return null;

  return (
    <>
      {/* FLOATING TRIGGER BUTTON */}
      <div className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-6 right-4 lg:right-6 z-40">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          aria-label="Open Campus Messenger"
          className={cn(
            "relative min-h-[44px] min-w-[44px] flex items-center justify-center gap-2 px-3.5 sm:px-4 py-2.5 rounded-full shadow-lg transition-all duration-200 font-semibold text-xs",
            "bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95",
            "border border-indigo-500/40"
          )}
          title="Campus Messenger"
        >
          <div className="relative shrink-0">
            <MessageSquare className="w-4 h-4" />
            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 bg-emerald-400 rounded-full ring-2 ring-indigo-600" />
          </div>
          <span className="hidden sm:inline">Messenger</span>
          {unreadTotal > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 flex items-center justify-center text-[10px] font-bold bg-rose-500 text-white rounded-full tabular-nums">
              {unreadTotal}
            </span>
          )}
        </button>
      </div>

      {/* MESSENGER SLIDE-OVER WINDOW */}
      {isOpen && (
        <div className="fixed inset-0 h-[100dvh] w-full rounded-none pt-safe pb-safe pl-safe pr-safe sm:inset-auto sm:bottom-20 sm:right-6 sm:w-[500px] sm:h-[600px] sm:max-h-[85dvh] sm:rounded-2xl sm:p-0 z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-bottom-5 duration-200 min-w-0">
          
          {/* TOP HEADER */}
          <div className="px-4 py-3 bg-slate-900 dark:bg-slate-950 text-white flex items-center justify-between gap-2 border-b border-slate-800 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="p-1.5 bg-indigo-500/20 text-indigo-300 rounded-lg border border-indigo-500/30 shrink-0">
                <Radio className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold text-sm text-slate-100 truncate">
                  Campus Messenger
                </h3>
                <p className="text-[11px] text-slate-400 truncate">Local network</p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close Campus Messenger"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* MAIN BODY: <sm Single-Pane Toggle -> sm+ 2-COLUMN LAYOUT */}
          <div className="flex-1 flex overflow-hidden min-h-0 min-w-0">
            
            {/* CHANNELS SIDEBAR */}
            <div
              className={cn(
                mobileShowThread ? 'hidden sm:flex' : 'flex',
                'w-full sm:w-52 bg-slate-50 dark:bg-slate-950 sm:border-r border-slate-200 dark:border-slate-800 flex-col p-2.5 sm:p-2 gap-2 min-h-0 shrink-0'
              )}
            >
              <SearchBar
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Filter channels..."
                ariaLabel="Filter channels"
                showResultCount={false}
              />

              <div className="flex-1 overflow-y-auto overscroll-y-contain space-y-1 min-h-0">
                {filteredChannels.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setActiveChannelId(c.id);
                      setMobileShowThread(true);
                    }}
                    className={cn(
                      "w-full min-h-[44px] text-left p-2.5 sm:p-2 rounded-xl text-xs transition-all flex flex-col justify-center gap-0.5 min-w-0",
                      activeChannelId === c.id
                        ? "bg-indigo-600 text-white font-semibold shadow-sm"
                        : "text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70"
                    )}
                  >
                    <span className="truncate font-medium w-full">{c.name}</span>
                    <span className={cn("text-[10px] truncate w-full", activeChannelId === c.id ? "text-indigo-100" : "text-slate-500 dark:text-slate-400")}>
                      {c.type === 'classroom' ? 'Class' : 'School'}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* CHAT THREAD & COMPOSER */}
            <div
              className={cn(
                mobileShowThread ? 'flex' : 'hidden sm:flex',
                'flex-1 flex-col bg-white dark:bg-slate-900 min-w-0 min-h-0'
              )}
            >
              
              {/* CHANNEL HEADER */}
              <div className="px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setMobileShowThread(false)}
                    aria-label="Back to channels"
                    className="sm:hidden min-h-[44px] min-w-[44px] -ml-1.5 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <div className="min-w-0 flex-1">
                    <h4 className="font-semibold text-xs text-slate-900 dark:text-slate-100 truncate">
                      {activeChannel?.name || 'Channel'}
                    </h4>
                    {activeChannel?.description && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {activeChannel.description}
                      </p>
                    )}
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                  Live
                </span>
              </div>

              {/* MESSAGE FEED */}
              <div className="flex-1 p-3 sm:p-4 overflow-y-auto overscroll-y-contain space-y-3 min-h-0">
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center text-slate-500 dark:text-slate-400 p-4">
                    <MessageSquare className="w-8 h-8 mb-2 opacity-35" />
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      No messages yet
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Send a message or voice note.
                    </p>
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isMe = msg.senderId === user.id;
                    return (
                      <div
                        key={msg.id}
                        className={cn("flex flex-col min-w-0", isMe ? "items-end" : "items-start")}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 mb-1 text-[10px] text-slate-500 dark:text-slate-400 max-w-full">
                          <span className="font-semibold text-slate-700 dark:text-slate-300 truncate max-w-[160px]">
                            {isMe ? 'You' : msg.senderName}
                          </span>
                          <span className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 rounded uppercase font-mono text-[9px] shrink-0">
                            {msg.senderRole}
                          </span>
                        </div>

                        <div
                          className={cn(
                            "max-w-[85%] min-w-0 rounded-2xl p-3 text-xs leading-relaxed shadow-sm",
                            isMe
                              ? "bg-indigo-600 text-white rounded-br-none"
                              : "bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-bl-none"
                          )}
                        >
                          {msg.type === 'voice' && msg.audioBase64 ? (
                            <div className="flex items-center gap-2.5 py-0.5 min-w-0">
                              <button
                                type="button"
                                onClick={() => handlePlayAudio(msg.id, msg.audioBase64!)}
                                aria-label={playingAudioId === msg.id ? 'Pause voice memo' : 'Play voice memo'}
                                className={cn(
                                  "min-h-[44px] min-w-[44px] w-11 h-11 rounded-full flex items-center justify-center transition shadow-sm shrink-0",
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
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="text-[11px] font-medium flex items-center gap-1 truncate tabular-nums">
                                  <Volume2 className="w-3.5 h-3.5 opacity-80 shrink-0" />
                                  <span className="truncate">
                                    Voice Note · {msg.audioDurationSeconds || 2}s
                                  </span>
                                </div>
                                <div
                                  className={cn(
                                    "w-full max-w-[120px] h-1.5 rounded-full overflow-hidden",
                                    isMe ? "bg-white/25" : "bg-slate-200 dark:bg-slate-700"
                                  )}
                                >
                                  <div
                                    className={cn(
                                      "h-full rounded-full transition-all duration-300",
                                      isMe ? "bg-white" : "bg-indigo-600 dark:bg-indigo-400",
                                      playingAudioId === msg.id ? "w-full animate-pulse" : "w-1/3"
                                    )}
                                  />
                                </div>
                              </div>
                            </div>
                          ) : (
                            <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                          )}

                          <div className="mt-1 text-[10px] flex items-center justify-end gap-1 opacity-75 tabular-nums">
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
              <div className="p-2.5 sm:p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 shrink-0 min-w-0">
                {isRecording ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-2xl px-3 sm:px-4 py-2 min-w-0">
                    <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300 font-mono text-xs font-semibold tabular-nums min-w-0">
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-ping shrink-0" />
                      <span className="truncate">Recording {recordingSeconds}s</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={handleCancelRecording}
                        className="text-xs text-slate-700 dark:text-slate-200 hover:text-slate-900 min-h-[44px] h-11 sm:h-9 px-3"
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleStopAndSendVoice}
                        className="bg-rose-600 hover:bg-rose-700 text-white text-xs min-h-[44px] h-11 sm:h-9 px-3 gap-1"
                      >
                        <Send className="w-3 h-3" />
                        Send
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleSendMessage} className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                    <input
                      type="text"
                      placeholder={`Message ${activeChannel?.name || 'channel'}...`}
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      className="flex-1 min-w-0 min-h-[44px] px-3.5 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                    />

                    <button
                      type="button"
                      onClick={handleStartRecording}
                      aria-label="Record Voice Note"
                      title="Record Voice Note"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center p-2 bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl hover:bg-slate-300 dark:hover:bg-slate-700 transition shrink-0"
                    >
                      <Mic className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    </button>

                    <Button
                      type="submit"
                      aria-label="Send message"
                      disabled={!inputText.trim()}
                      className="min-h-[44px] min-w-[44px] bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl px-3 py-2 shrink-0"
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

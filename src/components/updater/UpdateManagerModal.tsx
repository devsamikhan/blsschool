import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Laptop,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Globe,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import {
  CURRENT_APP_VERSION,
  UpdateChannel,
  UpdateCheckResult,
  UpdateInstallProgress,
  checkForAppUpdate,
  detectRuntimePlatform,
  formatBytes,
  getUpdateChannel,
  installAppUpdate,
  setPwaUpdatePending,
  setUpdateChannel,
} from '@/lib/updater/updateService';

export interface UpdateManagerModalProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showFloatingBanner?: boolean;
  autoCheckOnMount?: boolean;
}

export const UpdateManagerModal: React.FC<UpdateManagerModalProps> = ({
  open: controlledOpen,
  onOpenChange,
  showFloatingBanner = true,
  autoCheckOnMount = true,
}) => {
  const [internalOpen, setInternalOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [channel, setChannelState] = useState<UpdateChannel>(() => getUpdateChannel());
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [progress, setProgress] = useState<UpdateInstallProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);

  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? Boolean(controlledOpen) : internalOpen;

  const setModalOpen = useCallback(
    (next: boolean) => {
      if (checkResult?.isMandatory && !next) {
        return;
      }
      if (!isControlled) {
        setInternalOpen(next);
      }
      onOpenChange?.(next);
    },
    [checkResult?.isMandatory, isControlled, onOpenChange]
  );

  const runUpdateCheck = useCallback(
    async (opts?: { openIfAvailable?: boolean; channelOverride?: UpdateChannel }) => {
      setChecking(true);
      setErrorMessage(null);
      try {
        const res = await checkForAppUpdate({
          channel: opts?.channelOverride ?? channel,
          force: true,
        });
        setCheckResult(res);
        if (res.isMandatory) {
          setModalOpen(true);
        } else if (opts?.openIfAvailable && res.isUpdateAvailable) {
          setModalOpen(true);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to check for updates.');
      } finally {
        setChecking(false);
      }
    },
    [channel, setModalOpen]
  );

  useEffect(() => {
    if (!autoCheckOnMount) return;
    const timer = window.setTimeout(() => {
      void runUpdateCheck();
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [autoCheckOnMount, runUpdateCheck]);

  useEffect(() => {
    const onPwaUpdate = () => {
      setPwaUpdatePending(true);
      setBannerDismissed(false);
      void runUpdateCheck();
    };
    const onOpenEvent = () => {
      setModalOpen(true);
      void runUpdateCheck();
    };

    window.addEventListener('pwa-update-available', onPwaUpdate);
    window.addEventListener('bls-open-update-modal', onOpenEvent);
    window.addEventListener('bls-open-updater', onOpenEvent);
    return () => {
      window.removeEventListener('pwa-update-available', onPwaUpdate);
      window.removeEventListener('bls-open-update-modal', onOpenEvent);
      window.removeEventListener('bls-open-updater', onOpenEvent);
    };
  }, [runUpdateCheck, setModalOpen]);

  const handleChannelChange = (nextChannel: UpdateChannel) => {
    setChannelState(nextChannel);
    setUpdateChannel(nextChannel);
    void runUpdateCheck({ channelOverride: nextChannel });
  };

  const handleCopyFullSha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedSha(true);
      toast.success('Full SHA-256 checksum copied.');
      window.setTimeout(() => setCopiedSha(false), 2000);
    } catch {
      toast.error('Clipboard access denied.');
    }
  };

  const handleInstall = async () => {
    setInstalling(true);
    setErrorMessage(null);
    setProgress({
      stage: 'connecting',
      percent: 5,
      downloadedBytes: 0,
      message: 'Initializing update...',
    });

    const result = await installAppUpdate(checkResult?.latestRelease ?? null, (p) => {
      setProgress(p);
    });

    if (!result.success) {
      setErrorMessage(result.message);
    }
    setInstalling(false);
  };

  const platform = checkResult?.platform ?? detectRuntimePlatform();
  const latest = checkResult?.latestRelease ?? null;
  const isMandatory = Boolean(checkResult?.isMandatory);
  const hasUpdate = Boolean(checkResult?.isUpdateAvailable);

  const platformMeta = useMemo(() => {
    if (platform === 'windows') {
      return { label: 'Windows Desktop (.exe)', Icon: Laptop };
    }
    if (platform === 'android') {
      return { label: 'Android Native (.apk)', Icon: Smartphone };
    }
    return { label: 'Web / PWA Bundle', Icon: Globe };
  }, [platform]);

  const PlatformIcon = platformMeta.Icon;

  return (
    <>
      {showFloatingBanner && hasUpdate && !isOpen && !bannerDismissed && !isMandatory && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-5 right-4 left-4 sm:left-auto sm:right-5 z-50 sm:max-w-sm rounded-2xl border border-emerald-500/30 bg-slate-950/95 text-slate-50 p-4 shadow-2xl backdrop-blur-xl animate-in slide-in-from-bottom-4"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-semibold min-w-0 break-words">
                  Update Available {latest?.version ? `v${latest.version}` : ''}
                </p>
                <button
                  type="button"
                  onClick={() => setBannerDismissed(true)}
                  className="h-11 w-11 min-h-[44px] min-w-[44px] -mr-2 -mt-2 rounded-xl inline-flex items-center justify-center shrink-0 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
                  aria-label="Dismiss update notification"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-0.5 text-xs text-slate-300 line-clamp-2">
                {latest?.release_notes || 'New version ready to install.'}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl bg-emerald-500 text-xs font-semibold text-slate-950 hover:bg-emerald-400 whitespace-normal text-center leading-tight"
                  onClick={() => setModalOpen(true)}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                  Update Now
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs text-slate-300 hover:bg-slate-800 hover:text-white whitespace-normal text-center leading-tight"
                  onClick={() => setBannerDismissed(true)}
                >
                  Later
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <Dialog open={isOpen} onOpenChange={setModalOpen}>
        <DialogContent
          className="w-[calc(100%-1.5rem)] max-w-lg max-h-[90dvh] flex flex-col overflow-hidden rounded-2xl sm:rounded-3xl p-4 sm:p-6 gap-3 [&>button]:hidden"
          onEscapeKeyDown={(e) => {
            if (isMandatory) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (isMandatory) e.preventDefault();
          }}
        >
          <DialogHeader className="text-left shrink-0">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                    isMandatory
                      ? 'bg-amber-500/15 text-amber-500'
                      : hasUpdate
                        ? 'bg-emerald-500/15 text-emerald-500'
                        : 'bg-primary/10 text-primary'
                  }`}
                >
                  {isMandatory ? (
                    <AlertTriangle className="h-5 w-5" />
                  ) : (
                    <PlatformIcon className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <DialogTitle className="text-base sm:text-lg font-bold break-words">
                    {isMandatory
                      ? 'Update Required'
                      : hasUpdate
                        ? 'Update Ready'
                        : 'Update Center'}
                  </DialogTitle>
                  <DialogDescription className="text-xs sm:text-sm mt-0.5 break-words tabular-nums">
                    {platformMeta.label} · v{checkResult?.currentVersion ?? CURRENT_APP_VERSION}
                  </DialogDescription>
                </div>
              </div>

              {!isMandatory && (
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="h-11 w-11 min-h-[44px] min-w-[44px] rounded-xl inline-flex items-center justify-center shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                  aria-label="Close update center"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </DialogHeader>

          <div className="overflow-y-auto overflow-x-hidden scroll-touch flex-1 min-h-0 space-y-4 pr-0.5">
            {/* Release Channel Selector */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/40 p-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground px-1">Channel:</span>
                {(['stable', 'beta'] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    disabled={installing}
                    onClick={() => handleChannelChange(ch)}
                    className={`min-h-[44px] rounded-lg px-3 py-2 text-xs font-semibold capitalize transition-colors whitespace-normal text-center ${
                      channel === ch
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {ch}
                  </button>
                ))}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-[44px] h-auto py-2 rounded-lg px-3 text-xs whitespace-normal text-center w-full min-[360px]:w-auto"
                disabled={checking || installing}
                onClick={() => void runUpdateCheck()}
              >
                <RefreshCw className={`mr-1.5 h-3.5 w-3.5 shrink-0 ${checking ? 'animate-spin' : ''}`} />
                {checking ? 'Checking...' : 'Check Now'}
              </Button>
            </div>

            {/* Update Status Card */}
            {hasUpdate && latest ? (
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-3 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className="bg-emerald-600 text-white hover:bg-emerald-600 tabular-nums">
                      v{latest.version}
                    </Badge>
                    <Badge variant="outline" className="capitalize">
                      {latest.channel}
                    </Badge>
                    {isMandatory && (
                      <Badge variant="destructive">Required</Badge>
                    )}
                  </div>
                  {latest.file_size_bytes > 0 && (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {formatBytes(latest.file_size_bytes)}
                    </span>
                  )}
                </div>

                {latest.release_notes && (
                  <div className="rounded-xl bg-background/70 p-3 text-xs sm:text-sm text-foreground/90 whitespace-pre-line leading-relaxed max-h-40 overflow-y-auto border">
                    {latest.release_notes}
                  </div>
                )}

                {latest.sha256 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground font-mono min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0 break-all">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span>
                        SHA-256: {latest.sha256.slice(0, 16)}...{latest.sha256.slice(-12)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleCopyFullSha(latest.sha256 || '')}
                      className="min-h-[44px] sm:min-h-[36px] h-auto px-3 py-1.5 rounded-lg text-[11px] font-sans font-semibold shrink-0"
                    >
                      {copiedSha ? (
                        <>
                          <Check className="h-3 w-3 mr-1 text-emerald-600 dark:text-emerald-400" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3 mr-1" />
                          Copy SHA-256
                        </>
                      )}
                    </Button>
                  </div>
                )}
              </div>
            ) : hasUpdate && checkResult?.pwaUpdateReady ? (
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-1.5 min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                  <Sparkles className="h-4 w-4 shrink-0" />
                  <span>New Web / PWA Version Ready</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Reload to apply the latest build.
                </p>
              </div>
            ) : (
              <div className="rounded-2xl border bg-muted/30 p-4 flex items-center gap-3 min-w-0">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold">Up to date</p>
                  <p className="text-xs text-muted-foreground break-words tabular-nums">
                    v{checkResult?.currentVersion ?? CURRENT_APP_VERSION} · {channel}
                  </p>
                </div>
              </div>
            )}

            {/* Download / Install Progress */}
            {progress && progress.stage !== 'idle' && (
              <div className="space-y-2 rounded-xl border bg-muted/30 p-3 min-w-0">
                <div className="flex items-start justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground min-w-0 break-words">{progress.message}</span>
                  <span className="font-mono tabular-nums text-muted-foreground shrink-0">{progress.percent}%</span>
                </div>
                <Progress value={progress.percent} className="h-2" />
                {progress.downloadedBytes > 0 && (
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    {formatBytes(progress.downloadedBytes)}
                    {progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)}` : ''}
                  </p>
                )}
              </div>
            )}

            {/* Error Banner */}
            {errorMessage && (
              <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive break-words space-y-1">
                <p>{errorMessage}</p>
                {platform === 'android' &&
                  /certificate|signature|sign|mismatch|untrusted|failed/i.test(errorMessage) && (
                    <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      Warning: Android blocks in-place updates if the APK signing certificate
                      differs from the installed build. Sync or back up your campus data before
                      uninstalling an older mismatched build, or install an APK signed with the
                      same release keystore.
                    </p>
                  )}
              </div>
            )}
          </div>

          {/* Action Footer */}
          <div className="shrink-0 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-2 pb-[max(0px,env(safe-area-inset-bottom))] border-t border-border/60">
            {!isMandatory && (
              <Button
                type="button"
                variant="ghost"
                disabled={installing}
                onClick={() => setModalOpen(false)}
                className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl whitespace-normal text-center leading-tight"
              >
                Close
              </Button>
            )}

            {latest?.download_url && latest.download_url !== '/' && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  window.open(latest.download_url, '_blank', 'noopener,noreferrer')
                }
                className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl whitespace-normal text-center leading-tight"
              >
                <ExternalLink className="mr-1.5 h-4 w-4 shrink-0" />
                Direct Download
              </Button>
            )}

            {hasUpdate && (
              <Button
                type="button"
                disabled={installing}
                onClick={() => void handleInstall()}
                className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-emerald-600 text-white hover:bg-emerald-500 whitespace-normal text-center leading-tight"
              >
                <Download className="mr-1.5 h-4 w-4 shrink-0" />
                {installing
                  ? 'Installing...'
                  : platform === 'pwa'
                    ? 'Apply & Reload'
                    : platform === 'android'
                      ? 'Download & Install APK'
                      : 'Download & Install Update'}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default UpdateManagerModal;

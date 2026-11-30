import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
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
          className="fixed bottom-20 right-4 left-4 sm:left-auto sm:bottom-5 sm:right-5 z-50 sm:max-w-sm rounded-2xl border border-emerald-500/30 bg-slate-950/95 text-slate-50 p-4 shadow-2xl backdrop-blur-xl animate-in slide-in-from-bottom-4"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold">
                  Update Available {latest?.version ? `v${latest.version}` : ''}
                </p>
                <button
                  type="button"
                  onClick={() => setBannerDismissed(true)}
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  aria-label="Dismiss update notification"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="mt-0.5 text-xs text-slate-300 line-clamp-2">
                {latest?.release_notes || 'A new version of BLS School is ready to install.'}
              </p>
              <div className="mt-3 flex items-center gap-2">
                <Button
                  size="sm"
                  className="h-8 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                  onClick={() => setModalOpen(true)}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  Update Now
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 rounded-lg px-2.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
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
          className="w-[calc(100%-1.5rem)] max-w-lg rounded-2xl sm:rounded-3xl p-5 sm:p-7 [&>button]:hidden"
          onEscapeKeyDown={(e) => {
            if (isMandatory) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (isMandatory) e.preventDefault();
          }}
        >
          <DialogHeader className="text-left">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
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
                <div>
                  <DialogTitle className="text-base sm:text-lg font-bold">
                    {isMandatory
                      ? 'Mandatory App Update Required'
                      : hasUpdate
                        ? 'Software Update Ready'
                        : 'BLS School Update Center'}
                  </DialogTitle>
                  <DialogDescription className="text-xs sm:text-sm mt-0.5">
                    {platformMeta.label} • Installed v{checkResult?.currentVersion ?? CURRENT_APP_VERSION}
                  </DialogDescription>
                </div>
              </div>

              {!isMandatory && (
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Close update center"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </DialogHeader>

          <div className="mt-2 space-y-4">
            {/* Release Channel Selector */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/40 p-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground px-1">Channel:</span>
                {(['stable', 'beta'] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    disabled={installing}
                    onClick={() => handleChannelChange(ch)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition-colors ${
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
                className="h-7 rounded-lg px-2.5 text-xs"
                disabled={checking || installing}
                onClick={() => void runUpdateCheck()}
              >
                <RefreshCw className={`mr-1.5 h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
                {checking ? 'Checking...' : 'Check Now'}
              </Button>
            </div>

            {/* Update Status Card */}
            {hasUpdate && latest ? (
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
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
                    <span className="text-xs text-muted-foreground">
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
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono break-all">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    <span>SHA-256: {latest.sha256.slice(0, 16)}...{latest.sha256.slice(-12)}</span>
                  </div>
                )}
              </div>
            ) : hasUpdate && checkResult?.pwaUpdateReady ? (
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                  <Sparkles className="h-4 w-4" />
                  <span>New Web / PWA Version Cached</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  A newer build of BLS School is ready. Reload to activate the latest features and offline cache.
                </p>
              </div>
            ) : (
              <div className="rounded-2xl border bg-muted/30 p-4 flex items-center gap-3">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
                <div>
                  <p className="text-sm font-semibold">You are up to date</p>
                  <p className="text-xs text-muted-foreground">
                    Running v{checkResult?.currentVersion ?? CURRENT_APP_VERSION} ({channel} channel).
                  </p>
                </div>
              </div>
            )}

            {/* Download / Install Progress */}
            {progress && progress.stage !== 'idle' && (
              <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">{progress.message}</span>
                  <span className="font-mono text-muted-foreground">{progress.percent}%</span>
                </div>
                <Progress value={progress.percent} className="h-2" />
                {progress.downloadedBytes > 0 && (
                  <p className="text-[11px] text-muted-foreground">
                    {formatBytes(progress.downloadedBytes)}
                    {progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)}` : ''}
                  </p>
                )}
              </div>
            )}

            {/* Error Banner */}
            {errorMessage && (
              <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                {errorMessage}
              </div>
            )}

            {/* Action Footer */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-1">
              {!isMandatory && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={installing}
                  onClick={() => setModalOpen(false)}
                  className="w-full sm:w-auto rounded-xl"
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
                  className="w-full sm:w-auto rounded-xl"
                >
                  <ExternalLink className="mr-1.5 h-4 w-4" />
                  Direct Download
                </Button>
              )}

              {hasUpdate && (
                <Button
                  type="button"
                  disabled={installing}
                  onClick={() => void handleInstall()}
                  className="w-full sm:w-auto rounded-xl bg-emerald-600 text-white hover:bg-emerald-500"
                >
                  <Download className="mr-1.5 h-4 w-4" />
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
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default UpdateManagerModal;

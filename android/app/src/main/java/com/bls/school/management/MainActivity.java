package com.bls.school.management;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private static final int REQUEST_CAMERA_PERMISSION = 10042;
    private static final float DEFAULT_TTS_SPEECH_RATE = 1.03f;
    private static final int MAX_TTS_CHARS = 160;

    private PermissionRequest pendingCameraPermissionRequest;
    private final Object ttsLock = new Object();
    private TextToSpeech textToSpeech;
    private volatile boolean ttsReady = false;
    private volatile boolean ttsInitFailed = false;
    private String pendingUtterance = null;
    private float pendingSpeechRate = DEFAULT_TTS_SPEECH_RATE;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(PdfSharePlugin.class);
        super.onCreate(savedInstanceState);

        initTextToSpeech();
        configureCameraAndAudioWebView();
    }

    private void initTextToSpeech() {
        textToSpeech = new TextToSpeech(getApplicationContext(), status -> {
            synchronized (ttsLock) {
                if (textToSpeech == null) {
                    return;
                }
                if (status != TextToSpeech.SUCCESS) {
                    ttsReady = false;
                    ttsInitFailed = true;
                    pendingUtterance = null;
                    return;
                }

                Locale targetLocale = Locale.US;
                int ukSupport = textToSpeech.isLanguageAvailable(Locale.UK);
                if (ukSupport >= TextToSpeech.LANG_AVAILABLE) {
                    targetLocale = Locale.UK;
                }
                int langResult = textToSpeech.setLanguage(targetLocale);
                if (langResult == TextToSpeech.LANG_MISSING_DATA
                        || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                    textToSpeech.setLanguage(Locale.US);
                }

                textToSpeech.setSpeechRate(DEFAULT_TTS_SPEECH_RATE);
                ttsReady = true;
                ttsInitFailed = false;

                if (pendingUtterance != null && !pendingUtterance.isEmpty()) {
                    String flushText = pendingUtterance;
                    float flushRate = pendingSpeechRate;
                    pendingUtterance = null;
                    speakInternalLocked(flushText, flushRate);
                }
            }
        });
    }

    private void speakInternalLocked(String text, float rate) {
        if (textToSpeech == null || !ttsReady) {
            return;
        }
        textToSpeech.setSpeechRate(rate);
        textToSpeech.speak(
                text,
                TextToSpeech.QUEUE_FLUSH,
                null,
                "bls-qr-tts-" + System.currentTimeMillis()
        );
    }

    private void stopTts() {
        synchronized (ttsLock) {
            pendingUtterance = null;
            if (textToSpeech != null) {
                textToSpeech.stop();
            }
        }
    }

    private final class BlsTtsBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return ttsReady && !ttsInitFailed && textToSpeech != null;
        }

        @JavascriptInterface
        public void speak(String text, float rate) {
            if (text == null) {
                return;
            }
            String cleaned = text.trim();
            if (cleaned.isEmpty()) {
                return;
            }
            if (cleaned.length() > MAX_TTS_CHARS) {
                cleaned = cleaned.substring(0, MAX_TTS_CHARS);
            }
            float safeRate = (Float.isNaN(rate) || rate < 0.5f || rate > 2.0f)
                    ? DEFAULT_TTS_SPEECH_RATE
                    : rate;

            synchronized (ttsLock) {
                if (textToSpeech == null || ttsInitFailed) {
                    return;
                }
                if (!ttsReady) {
                    pendingUtterance = cleaned;
                    pendingSpeechRate = safeRate;
                    return;
                }
                speakInternalLocked(cleaned, safeRate);
            }
        }

        @JavascriptInterface
        public void stop() {
            stopTts();
        }
    }

    private void configureCameraAndAudioWebView() {
        if (getBridge() == null) {
            return;
        }
        WebView webView = getBridge().getWebView();
        if (webView == null) {
            return;
        }

        webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
        webView.addJavascriptInterface(new BlsTtsBridge(), "BlsNativeTts");

        webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (request == null || request.getResources() == null) {
                    return;
                }

                boolean wantsVideo = false;
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                        wantsVideo = true;
                        break;
                    }
                }

                if (!wantsVideo) {
                    super.onPermissionRequest(request);
                    return;
                }

                Uri origin = request.getOrigin();
                String originHost = origin != null ? origin.getHost() : null;
                if (originHost == null || !"localhost".equalsIgnoreCase(originHost)) {
                    request.deny();
                    return;
                }

                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                        == PackageManager.PERMISSION_GRANTED) {
                    runOnUiThread(() ->
                            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE})
                    );
                } else {
                    if (pendingCameraPermissionRequest != null) {
                        pendingCameraPermissionRequest.deny();
                    }
                    pendingCameraPermissionRequest = request;
                    ActivityCompat.requestPermissions(
                            MainActivity.this,
                            new String[]{Manifest.permission.CAMERA},
                            REQUEST_CAMERA_PERMISSION
                    );
                }
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingCameraPermissionRequest != null
                        && (request == null || pendingCameraPermissionRequest == request)) {
                    pendingCameraPermissionRequest = null;
                }
                super.onPermissionRequestCanceled(request);
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_CAMERA_PERMISSION && pendingCameraPermissionRequest != null) {
            final PermissionRequest pending = pendingCameraPermissionRequest;
            pendingCameraPermissionRequest = null;
            final boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            runOnUiThread(() -> {
                if (granted) {
                    pending.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    pending.deny();
                }
            });
        }
    }

    @Override
    public void onPause() {
        stopTts();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (pendingCameraPermissionRequest != null) {
            pendingCameraPermissionRequest.deny();
            pendingCameraPermissionRequest = null;
        }
        synchronized (ttsLock) {
            ttsReady = false;
            pendingUtterance = null;
            if (textToSpeech != null) {
                textToSpeech.stop();
                textToSpeech.shutdown();
                textToSpeech = null;
            }
        }
        super.onDestroy();
    }
}

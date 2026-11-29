/**
 * Digital Voice Note Recorder Service using HTML5 MediaRecorder API.
 * Captures microphone audio, encodes into WebM/OGG blob, and converts to Base64.
 */

export class VoiceRecorderService {
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private startTime: number = 0;

  public async startRecording(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.audioChunks = [];
      this.mediaRecorder = new MediaRecorder(stream);

      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          this.audioChunks.push(event.data);
        }
      };

      this.mediaRecorder.start();
      this.startTime = Date.now();
      return true;
    } catch (err) {
      console.error('[VoiceRecorder] Permission denied or mic unavailable:', err);
      return false;
    }
  }

  public stopRecording(): Promise<{ audioBase64: string; durationSeconds: number } | null> {
    return new Promise((resolve) => {
      if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') {
        resolve(null);
        return;
      }

      const durationSeconds = Math.round((Date.now() - this.startTime) / 1000);

      this.mediaRecorder.onstop = async () => {
        const audioBlob = new Blob(this.audioChunks, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.readAsDataURL(audioBlob);
        reader.onloadend = () => {
          const audioBase64 = reader.result as string;
          // Stop all audio tracks to release microphone
          this.mediaRecorder?.stream.getTracks().forEach(track => track.stop());
          this.mediaRecorder = null;
          this.audioChunks = [];
          resolve({ audioBase64, durationSeconds });
        };
      };

      this.mediaRecorder.stop();
    });
  }

  public cancelRecording() {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stream.getTracks().forEach(track => track.stop());
      this.mediaRecorder.stop();
    }
    this.mediaRecorder = null;
    this.audioChunks = [];
  }
}

export const voiceRecorder = new VoiceRecorderService();

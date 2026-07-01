/**
 * Robust audio capture and playback helper for Myraa AI Assistant.
 */

import { detectPitch, calculateCentroid, getVocalProfile } from "./voiceAnalysis";

/**
 * Converts Float32 audio samples to 16-bit PCM ArrayBuffer.
 */
export function floatToPCM16(input: Float32Array): ArrayBuffer {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    output[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }
  return output.buffer;
}

/**
 * Downsamples float audio buffer from inputSampleRate to 16000Hz, and converts to Int16 PCM.
 */
export function downsampleAndConvertToPCM16(
  inputBuffer: Float32Array,
  inputSampleRate: number,
  outputSampleRate: number = 16000
): ArrayBuffer {
  if (outputSampleRate === inputSampleRate) {
    return floatToPCM16(inputBuffer);
  }
  const sampleRateRatio = inputSampleRate / outputSampleRate;
  const newLength = Math.round(inputBuffer.length / sampleRateRatio);
  const result = new Int16Array(newLength);
  
  let offsetResult = 0;
  let offsetInput = 0;
  
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
    let accum = 0;
    let count = 0;
    for (let i = offsetInput; i < nextOffsetBuffer && i < inputBuffer.length; i++) {
      accum += inputBuffer[i];
      count++;
    }
    const val = count > 0 ? accum / count : 0;
    const s = Math.max(-1, Math.min(1, val));
    result[offsetResult] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    offsetResult++;
    offsetInput = nextOffsetBuffer;
  }
  return result.buffer;
}

/**
 * Converts ArrayBuffer to Base64 String.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

/**
 * Converts Base64 String to ArrayBuffer.
 */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binaryString = window.atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Capture microphone audio and downsamples to 16kHz PCM.
 */
export class AudioStreamer {
  private audioCtx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private onAudioChunk: (base64Chunk: string) => void;
  private onVoiceData?: (pitch: number, centroid: number, profile: number[]) => void;
  private analyser: AnalyserNode | null = null;

  constructor(
    onAudioChunk: (base64Chunk: string) => void,
    onVoiceData?: (pitch: number, centroid: number, profile: number[]) => void
  ) {
    this.onAudioChunk = onAudioChunk;
    this.onVoiceData = onVoiceData;
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    
    // We create an AudioContext with the device default rate
    this.audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const sampleRate = this.audioCtx.sampleRate;
    
    this.source = this.audioCtx.createMediaStreamSource(this.stream);
    
    // Create analyser for visual wave
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 256;
    this.source.connect(this.analyser);

    // Create script processor node (buffer size 4096, 1 input channel, 1 output channel)
    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
    this.source.connect(this.processor);
    this.processor.connect(this.audioCtx.destination);

    this.processor.onaudioprocess = (e) => {
      const inputData = e.inputBuffer.getChannelData(0);
      
      // Downsample and convert to PCM16
      const pcm16Buffer = downsampleAndConvertToPCM16(inputData, sampleRate, 16000);
      const base64 = arrayBufferToBase64(pcm16Buffer);
      
      this.onAudioChunk(base64);

      // Perform live voice signature analysis
      if (this.onVoiceData && this.analyser) {
        try {
          const pitch = detectPitch(inputData, sampleRate);
          const freqData = new Uint8Array(this.analyser.frequencyBinCount);
          this.analyser.getByteFrequencyData(freqData);
          const centroid = calculateCentroid(freqData, sampleRate);
          const profile = getVocalProfile(freqData);
          
          this.onVoiceData(pitch, centroid, profile);
        } catch (error) {
          console.error("Error analyzing voice data frame:", error);
        }
      }
    };
  }

  getAnalyserData(): Uint8Array {
    if (!this.analyser) return new Uint8Array(0);
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(dataArray);
    return dataArray;
  }

  stop(): void {
    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close();
      this.audioCtx = null;
    }
    this.analyser = null;
  }
}

/**
 * Plays 24kHz PCM back-to-back using Web Audio API with scheduling.
 */
export class AudioPlayer {
  private audioCtx: AudioContext | null = null;
  private nextStartTime: number = 0;
  private activeSources: AudioBufferSourceNode[] = [];
  private onSpeakingChange: (isSpeaking: boolean) => void;
  private speakingTimeout: number | null = null;
  private analyser: AnalyserNode | null = null;

  constructor(onSpeakingChange: (isSpeaking: boolean) => void) {
    this.onSpeakingChange = onSpeakingChange;
  }

  private initCtx(): void {
    if (!this.audioCtx) {
      // Modern browsers support forcing sampleRate of AudioContext
      this.audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === "suspended") {
      this.audioCtx.resume();
    }
  }

  playChunk(base64Audio: string): void {
    this.initCtx();
    if (!this.audioCtx || !this.analyser) return;

    const arrayBuffer = base64ToArrayBuffer(base64Audio);
    const pcm16 = new Int16Array(arrayBuffer);
    
    // Convert to Float32
    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      float32[i] = pcm16[i] / 32768.0;
    }

    // Create 1-channel 24kHz audio buffer
    const audioBuffer = this.audioCtx.createBuffer(1, float32.length, 24000);
    audioBuffer.copyToChannel(float32, 0);

    const source = this.audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    
    // Connect to analyser for visualization
    source.connect(this.analyser);

    const currentTime = this.audioCtx.currentTime;
    if (this.nextStartTime < currentTime) {
      // 50ms scheduling buffer to handle network jitter smoothly
      this.nextStartTime = currentTime + 0.05;
    }

    source.start(this.nextStartTime);
    this.activeSources.push(source);
    
    this.onSpeakingChange(true);

    source.onended = () => {
      const idx = this.activeSources.indexOf(source);
      if (idx > -1) {
        this.activeSources.splice(idx, 1);
      }
    };

    this.nextStartTime += audioBuffer.duration;

    // Reset speaking state when all scheduled audio has finished
    if (this.speakingTimeout) {
      window.clearTimeout(this.speakingTimeout);
    }
    
    const playDurationMs = (this.nextStartTime - currentTime) * 1000;
    this.speakingTimeout = window.setTimeout(() => {
      if (this.activeSources.length === 0) {
        this.onSpeakingChange(false);
      }
    }, playDurationMs);
  }

  getAnalyserData(): Uint8Array {
    if (!this.analyser) return new Uint8Array(0);
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(dataArray);
    return dataArray;
  }

  stopAll(): void {
    if (this.speakingTimeout) {
      window.clearTimeout(this.speakingTimeout);
      this.speakingTimeout = null;
    }
    
    this.activeSources.forEach(source => {
      try {
        source.stop();
      } catch (err) {
        // Already stopped or not started
      }
    });
    this.activeSources = [];
    this.nextStartTime = 0;
    this.onSpeakingChange(false);
  }

  close(): void {
    this.stopAll();
    if (this.audioCtx) {
      this.audioCtx.close();
      this.audioCtx = null;
    }
    this.analyser = null;
  }
}

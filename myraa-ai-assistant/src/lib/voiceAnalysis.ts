/**
 * Real-time Voice Fingerprinting & Speaker Identification Engine for Myraa.
 * Analyzes pitch (fundamental frequency) and spectral characteristics to create biometric speaker profiles.
 */

export interface VoiceProfile {
  name: string;
  avgPitch: number;       // Average fundamental frequency in Hz
  avgCentroid: number;    // Average spectral centroid
  vocalProfile: number[]; // Relative energy distribution (8 bands)
  sampleCount: number;    // Number of analyzed frames
  enrolledAt: string;
}

/**
 * Autocorrelation pitch detection algorithm.
 * Detects fundamental frequency (f0) of the human voice.
 */
export function detectPitch(buffer: Float32Array, sampleRate: number): number {
  const size = buffer.length;
  let rms = 0;

  for (let i = 0; i < size; i++) {
    const val = buffer[i];
    rms += val * val;
  }
  rms = Math.sqrt(rms / size);

  // Ignore silence or very soft noise
  if (rms < 0.015) {
    return -1;
  }

  // Set range for human vocal pitch (typically 65Hz to 400Hz)
  const minFreq = 65;
  const maxFreq = 400;
  const maxLag = Math.floor(sampleRate / minFreq);
  const minLag = Math.floor(sampleRate / maxFreq);

  let r = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < size - lag; i++) {
      sum += buffer[i] * buffer[i + lag];
    }
    r[lag] = sum;
  }

  // Find the prominent peak in the autocorrelation array
  let maxVal = -1;
  let bestLag = -1;
  
  // Find local maxima
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (r[lag] > maxVal && r[lag] > r[lag - 1] && r[lag] > r[lag + 1]) {
      maxVal = r[lag];
      bestLag = lag;
    }
  }

  if (bestLag > -1 && maxVal > 0.01) {
    const frequency = sampleRate / bestLag;
    if (frequency >= minFreq && frequency <= maxFreq) {
      return frequency;
    }
  }

  return -1;
}

/**
 * Calculates spectral centroid (brightness/timbre characteristic of voice)
 */
export function calculateCentroid(frequencyData: Uint8Array, sampleRate: number): number {
  let numerator = 0;
  let denominator = 0;
  const binCount = frequencyData.length;
  const maxFrequency = sampleRate / 2;

  for (let i = 0; i < binCount; i++) {
    const binFrequency = (i * maxFrequency) / binCount;
    const binEnergy = frequencyData[i];
    numerator += binFrequency * binEnergy;
    denominator += binEnergy;
  }

  return denominator > 0 ? numerator / denominator : 0;
}

/**
 * Groups frequency data into 8 key vocal spectrum bands
 */
export function getVocalProfile(frequencyData: Uint8Array): number[] {
  const bands = 8;
  const result = new Array(bands).fill(0);
  const itemsPerBand = Math.floor(frequencyData.length / bands);

  if (itemsPerBand <= 0) return result;

  for (let b = 0; b < bands; b++) {
    let sum = 0;
    for (let i = 0; i < itemsPerBand; i++) {
      sum += frequencyData[b * itemsPerBand + i];
    }
    result[b] = sum / itemsPerBand / 255; // Normalize to 0-1
  }

  // Normalize bands so total sum is 1.0 (relative distribution)
  const sumTotal = result.reduce((a, b) => a + b, 0);
  if (sumTotal > 0) {
    return result.map(v => v / sumTotal);
  }
  return result;
}

/**
 * Compares an active speaker state to an enrolled profile.
 * Returns a match score between 0.0 and 1.0.
 */
export function compareVoice(
  activePitch: number,
  activeCentroid: number,
  activeProfile: number[],
  profile: VoiceProfile
): number {
  if (activePitch <= 0 || profile.avgPitch <= 0) return 0;

  // 1. Pitch similarity (typically most important for identity)
  // Human pitch ranges can vary, so 15% tolerance is reasonable
  const pitchDiff = Math.abs(activePitch - profile.avgPitch) / profile.avgPitch;
  const pitchScore = Math.max(0, 1.0 - pitchDiff / 0.15); // Strict 15% cutoff for full matching

  // 2. Centroid similarity (brightness)
  const centroidDiff = Math.abs(activeCentroid - profile.avgCentroid) / profile.avgCentroid;
  const centroidScore = Math.max(0, 1.0 - centroidDiff / 0.30); // 30% tolerance

  // 3. Spectral profile similarity (Euclidean distance on relative energy band)
  let sumSqDiff = 0;
  for (let i = 0; i < activeProfile.length; i++) {
    const p1 = activeProfile[i] || 0;
    const p2 = profile.vocalProfile[i] || 0;
    sumSqDiff += (p1 - p2) * (p1 - p2);
  }
  const dist = Math.sqrt(sumSqDiff);
  const profileScore = Math.max(0, 1.0 - dist * 1.5); // Euclidean scale matching

  // Weighted fusion of biometric indicators
  // Pitch is 50%, Profile is 35%, Centroid is 15%
  const finalScore = (pitchScore * 0.50) + (profileScore * 0.35) + (centroidScore * 0.15);
  return finalScore;
}

/**
 * Voice matching manager helper
 */
export class VoiceDatabase {
  static getProfiles(): VoiceProfile[] {
    try {
      const stored = localStorage.getItem("myraa_enrolled_voices");
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  }

  static saveProfiles(profiles: VoiceProfile[]): void {
    localStorage.setItem("myraa_enrolled_voices", JSON.stringify(profiles));
  }

  static enrollSpeaker(name: string, pitch: number, centroid: number, profile: number[]): VoiceProfile {
    const profiles = this.getProfiles();
    const existingIndex = profiles.findIndex(p => p.name.toLowerCase() === name.toLowerCase());

    const newProfile: VoiceProfile = {
      name,
      avgPitch: pitch,
      avgCentroid: centroid,
      vocalProfile: profile,
      sampleCount: 20, // Initial calibration weight
      enrolledAt: new Date().toLocaleDateString()
    };

    if (existingIndex >= 0) {
      profiles[existingIndex] = newProfile;
    } else {
      profiles.push(newProfile);
    }

    this.saveProfiles(profiles);
    return newProfile;
  }

  static deleteSpeaker(name: string): void {
    const profiles = this.getProfiles().filter(p => p.name.toLowerCase() !== name.toLowerCase());
    this.saveProfiles(profiles);
  }

  /**
   * Matches an active sample against enrolled database.
   * Returns best matching profile and confidence score.
   */
  static identifySpeaker(
    pitch: number,
    centroid: number,
    profile: number[]
  ): { profile: VoiceProfile | null; confidence: number } {
    const profiles = this.getProfiles();
    if (profiles.length === 0) return { profile: null, confidence: 0 };

    let bestMatch: VoiceProfile | null = null;
    let highestConfidence = 0;

    for (const p of profiles) {
      const confidence = compareVoice(pitch, centroid, profile, p);
      if (confidence > highestConfidence) {
        highestConfidence = confidence;
        bestMatch = p;
      }
    }

    return { profile: bestMatch, confidence: highestConfidence };
  }
}

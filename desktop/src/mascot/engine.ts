import type { MascotState } from '../../shared/types';

export interface Pose {
  bodyY: number;
  bodyX: number;
  breath: number;
  lean: number;
  headTilt: number;
  armL: number;
  armR: number;
  armLiftL: number;
  armLiftR: number;
  legL: number;
  legR: number;
  eyeOpenL: number;
  eyeOpenR: number;
  eyeX: number;
  eyeY: number;
  smile: number;
  mouthOpen: number;
  browL: number;
  browR: number;
  blush: number;
  propLaptop: number;
  propBook: number;
  propBrowser: number;
  propMic: number;
  propHeadphones: number;
  propCard: number;
  propZzz: number;
  propQuestion: number;
  propConfetti: number;
  propTreadmill: number;
  propThought: number;
  propAlert: number;
}

const BASE: Pose = {
  bodyY: 0,
  bodyX: 0,
  breath: 1,
  lean: 0,
  headTilt: 0,
  armL: 12,
  armR: -12,
  armLiftL: 0,
  armLiftR: 0,
  legL: 0,
  legR: 0,
  eyeOpenL: 1,
  eyeOpenR: 1,
  eyeX: 0,
  eyeY: 0,
  smile: 0.7,
  mouthOpen: 0,
  browL: 0,
  browR: 0,
  blush: 0.85,
  propLaptop: 0,
  propBook: 0,
  propBrowser: 0,
  propMic: 0,
  propHeadphones: 0,
  propCard: 0,
  propZzz: 0,
  propQuestion: 0,
  propConfetti: 0,
  propTreadmill: 0,
  propThought: 0,
  propAlert: 0,
};

export function poseFor(state: MascotState, time: number, mouthHint?: number): Pose {
  const wave = Math.sin(time * Math.PI * 2);
  const pose: Pose = { ...BASE };

  switch (state) {
    case 'idle':
      pose.bodyY = wave * 1.5;
      pose.armL = 14 + wave * 2;
      pose.armR = -14 - wave * 2;
      break;
    case 'blinking': {
      const phase = (time % 1.6) / 1.6;
      const closed = phase > 0.35 && phase < 0.62 ? 0 : 1;
      pose.eyeOpenL = closed;
      pose.eyeOpenR = closed;
      pose.smile = 0.75;
      break;
    }
    case 'breathing':
      pose.breath = 1 + Math.sin(time * 1.6) * 0.045;
      pose.bodyY = Math.sin(time * 1.6) * 3;
      pose.smile = 0.55;
      break;
    case 'listening':
      pose.propHeadphones = 1;
      pose.propMic = 1;
      pose.headTilt = -6;
      pose.eyeOpenL = 1;
      pose.eyeOpenR = 1;
      pose.eyeY = -1;
      pose.armR = -48;
      pose.smile = 0.8;
      break;
    case 'thinking':
      pose.propThought = 1;
      pose.eyeX = -3;
      pose.eyeY = -4;
      pose.headTilt = 8;
      pose.smile = 0.25;
      pose.armR = -36;
      pose.mouthOpen = 0.05;
      break;
    case 'talking':
      pose.mouthOpen = mouthHint ?? Math.abs(Math.sin(time * 10)) * 0.7;
      pose.smile = 0.45;
      pose.headTilt = wave * 3;
      pose.armL = 18 + wave * 6;
      pose.propHeadphones = 0.35;
      break;
    case 'walking':
      pose.legL = wave * 18;
      pose.legR = -wave * 18;
      pose.armL = -wave * 16;
      pose.armR = wave * 16;
      pose.bodyY = Math.abs(wave) * -4;
      pose.lean = wave * 2;
      break;
    case 'running':
      pose.propTreadmill = 1;
      pose.legL = Math.sin(time * Math.PI * 4) * 28;
      pose.legR = -Math.sin(time * Math.PI * 4) * 28;
      pose.armL = -Math.sin(time * Math.PI * 4) * 26;
      pose.armR = Math.sin(time * Math.PI * 4) * 26;
      pose.bodyY = Math.abs(Math.sin(time * Math.PI * 4)) * -6;
      pose.lean = 8;
      pose.smile = 0.9;
      break;
    case 'typing':
      pose.propLaptop = 1;
      pose.propHeadphones = 1;
      pose.armL = 42;
      pose.armR = -42;
      pose.armLiftL = 10;
      pose.armLiftR = 10;
      pose.headTilt = 6;
      pose.eyeY = 3;
      pose.bodyY = 6;
      pose.smile = 0.5;
      break;
    case 'reading':
      pose.propBook = 1;
      pose.headTilt = 10;
      pose.eyeY = 4;
      pose.armL = 28;
      pose.armR = -28;
      pose.smile = 0.4;
      break;
    case 'browsing':
      pose.propBrowser = 1;
      pose.eyeX = 3;
      pose.armR = -50;
      pose.headTilt = -4;
      pose.smile = 0.55;
      break;
    case 'celebrating':
      pose.propConfetti = 1;
      pose.armL = 118;
      pose.armR = -118;
      pose.armLiftL = -18;
      pose.armLiftR = -18;
      pose.bodyY = Math.abs(wave) * -10;
      pose.smile = 1;
      pose.mouthOpen = 0.25;
      pose.blush = 1;
      break;
    case 'confused':
      pose.propQuestion = 1;
      pose.headTilt = -14;
      pose.browL = 0.8;
      pose.browR = -0.2;
      pose.smile = -0.15;
      pose.eyeX = 2;
      pose.mouthOpen = 0.08;
      break;
    case 'sleeping':
      pose.eyeOpenL = 0;
      pose.eyeOpenR = 0;
      pose.propZzz = 1;
      pose.headTilt = 12;
      pose.lean = 6;
      pose.smile = 0.35;
      pose.breath = 1 + Math.sin(time * 0.8) * 0.02;
      pose.bodyY = Math.sin(time * 0.8) * 2;
      break;
    case 'waiting_permission':
      pose.propCard = 1;
      pose.eyeY = -3;
      pose.armL = 36;
      pose.armR = -36;
      pose.smile = 0.45;
      pose.headTilt = -3;
      break;
    case 'error':
      pose.propAlert = 1;
      pose.browL = -0.7;
      pose.browR = -0.7;
      pose.smile = -0.45;
      pose.headTilt = 5;
      pose.eyeY = 1;
      pose.blush = 0.5;
      break;
    default:
      break;
  }
  return pose;
}

export function blendPose(from: Pose, to: Pose, amount: number): Pose {
  const t = Math.min(1, Math.max(0, amount));
  const eased = t * t * (3 - 2 * t);
  const out = { ...to };
  for (const key of Object.keys(from) as Array<keyof Pose>) {
    out[key] = from[key] + (to[key] - from[key]) * eased;
  }
  return out;
}

export function withAutonomic(pose: Pose, state: MascotState, timeMs: number, reduced: boolean): Pose {
  if (reduced) return pose;
  let breath = pose.breath;
  if (state !== 'sleeping' && state !== 'breathing') {
    breath += Math.sin(timeMs / 900) * 0.012;
  }
  let eyeOpenL = pose.eyeOpenL;
  let eyeOpenR = pose.eyeOpenR;
  if (state !== 'sleeping' && state !== 'blinking') {
    const phase = timeMs % 5200;
    if (phase > 200 && phase < 360) {
      const k = phase < 280 ? (phase - 200) / 80 : (360 - phase) / 80;
      eyeOpenL *= 1 - k;
      eyeOpenR *= 1 - k;
    }
  }
  return { ...pose, breath, eyeOpenL, eyeOpenR };
}

export function transitionAmount(elapsedMs: number, durationMs = 480): number {
  return Math.min(1, Math.max(0, elapsedMs / durationMs));
}

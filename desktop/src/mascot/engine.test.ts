import { describe, expect, it } from 'vitest';
import { MASCOT_STATES } from '../../shared/types';
import { blendPose, poseFor, withAutonomic } from './engine';

describe('mascot engine', () => {
  it('implements all 16 states with finite poses', () => {
    expect(MASCOT_STATES).toHaveLength(16);
    for (const state of MASCOT_STATES) {
      const pose = poseFor(state, 0.4, 0.7);
      for (const value of Object.values(pose)) {
        expect(Number.isFinite(value)).toBe(true);
      }
    }
  });

  it('closes the eyes while sleeping and opens the mouth while talking', () => {
    const sleeping = poseFor('sleeping', 1.2);
    expect(sleeping.eyeOpenL).toBe(0);
    expect(sleeping.eyeOpenR).toBe(0);
    const talking = poseFor('talking', 0.2, 0.85);
    expect(talking.mouthOpen).toBeCloseTo(0.85);
    const blinked = withAutonomic(poseFor('sleeping', 0), 'sleeping', 250, false);
    expect(blinked.eyeOpenL).toBe(0);
  });

  it('blends from one pose to another', () => {
    const from = poseFor('idle', 0);
    const to = poseFor('celebrating', 0);
    expect(blendPose(from, to, 0).armL).toBe(from.armL);
    expect(blendPose(from, to, 1).armL).toBe(to.armL);
  });
});

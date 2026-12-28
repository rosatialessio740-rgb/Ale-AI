import { useEffect, useRef } from 'react';
import type { MascotState } from '../../shared/types';
import { blendPose, poseFor, transitionAmount, withAutonomic, type Pose } from './engine';

const CONFETTI = ['#2f7cf6', '#f2b84b', '#ef7d6a', '#3cb58a', '#7aa7ff', '#f3b7b0'];

export function Mascot({
  state,
  mouthOpen = 0,
  reducedMotion = false,
  label,
}: {
  state: MascotState;
  mouthOpen?: number;
  reducedMotion?: boolean;
  label: string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const stateRef = useRef(state);
  const mouthRef = useRef(mouthOpen);
  const reducedRef = useRef(reducedMotion);
  stateRef.current = state;
  mouthRef.current = mouthOpen;
  reducedRef.current = reducedMotion;

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let frame = 0;
    let lastState = stateRef.current;
    let fromPose = poseFor(lastState, 0, mouthRef.current);
    let lastPose = fromPose;
    let changedAt = performance.now();
    const started = performance.now();

    const render = (now: number) => {
      const current = stateRef.current;
      const time = (now - started) / 1000;
      if (current !== lastState) {
        fromPose = lastPose;
        lastState = current;
        changedAt = now;
      }
      const target = poseFor(current, time, mouthRef.current || undefined);
      const blended = blendPose(fromPose, target, transitionAmount(now - changedAt));
      const pose = withAutonomic(blended, current, now, reducedRef.current);
      lastPose = pose;
      applyPose(svg, pose, time);
      svg.dataset.state = current;
    };

    if (reducedRef.current) {
      const pose = poseFor(stateRef.current, 0.4, mouthRef.current || undefined);
      applyPose(svg, pose, 0.4);
      svg.dataset.state = stateRef.current;
      return;
    }

    const tick = (now: number) => {
      render(now);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [reducedMotion]);

  return (
    <svg
      ref={svgRef}
      className="mascot-svg"
      viewBox="0 0 240 280"
      role="img"
      aria-label={label}
      data-testid="mascot"
      data-state={state}
    >
      <defs>
        <radialGradient id="ale-fur" cx="38%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#fff9f2" />
          <stop offset="55%" stopColor="#f3e4d0" />
          <stop offset="100%" stopColor="#e2c9ae" />
        </radialGradient>
        <radialGradient id="ale-face" cx="50%" cy="38%" r="70%">
          <stop offset="0%" stopColor="#fffdfb" />
          <stop offset="72%" stopColor="#f8ebdd" />
          <stop offset="100%" stopColor="#efd8c2" />
        </radialGradient>
        <linearGradient id="ale-laptop" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f7f8fb" />
          <stop offset="100%" stopColor="#d9dee8" />
        </linearGradient>
      </defs>
      <ellipse data-part="shadow" cx="120" cy="258" rx="62" ry="8" fill="rgba(70, 62, 52, 0.12)" />
      <g data-part="treadmill" opacity="0">
        <rect x="48" y="236" width="144" height="16" rx="8" fill="#d5dbe4" />
        <rect x="58" y="240" width="124" height="8" rx="4" fill="#8f9aab" />
        <rect x="176" y="214" width="10" height="28" rx="4" fill="#c5ced9" />
      </g>
      <g data-part="confetti">
        {Array.from({ length: 18 }, (_, index) => (
          <rect
            key={index}
            data-confetti={index}
            width={index % 3 === 0 ? 7 : 5}
            height={index % 2 === 0 ? 10 : 6}
            rx="2"
            fill={CONFETTI[index % CONFETTI.length]}
            opacity="0"
          />
        ))}
      </g>
      <g data-part="character">
        <g data-part="leg-l">
          <rect x="-11" y="0" width="22" height="36" rx="11" fill="url(#ale-fur)" />
        </g>
        <g data-part="leg-r">
          <rect x="-11" y="0" width="22" height="36" rx="11" fill="url(#ale-fur)" />
        </g>
        <g data-part="arm-l">
          <rect x="-10" y="0" width="20" height="58" rx="10" fill="url(#ale-fur)" />
        </g>
        <ellipse cx="120" cy="156" rx="62" ry="70" fill="url(#ale-fur)" />
        <ellipse cx="120" cy="168" rx="34" ry="28" fill="#fff7ee" opacity="0.55" />
        <g data-part="mark">
          <path d="M108 150 Q120 142 132 150" fill="none" stroke="#3c8dff" strokeWidth="3" strokeLinecap="round" />
          <circle cx="120" cy="158" r="2.4" fill="#3c8dff" />
        </g>
        <g data-part="arm-r">
          <rect x="-10" y="0" width="20" height="58" rx="10" fill="url(#ale-fur)" />
        </g>
        <circle cx="86" cy="58" r="13" fill="#e7d3bc" />
        <circle cx="154" cy="56" r="12" fill="#e7d3bc" />
        <circle cx="86" cy="56" r="6" fill="#f7ebdd" />
        <circle cx="154" cy="54" r="5.5" fill="#f7ebdd" />
        <ellipse cx="120" cy="108" rx="78" ry="72" fill="#ead6c0" />
        <g data-part="head">
          <ellipse cx="120" cy="96" rx="46" ry="42" fill="url(#ale-face)" />
          <ellipse data-part="blush-l" cx="92" cy="108" rx="9" ry="5.5" fill="#f3b7b0" />
          <ellipse data-part="blush-r" cx="148" cy="108" rx="9" ry="5.5" fill="#f3b7b0" />
          <path data-part="brow-l" d="M96 78 Q104 74 112 78" fill="none" stroke="#c9b09a" strokeWidth="2" strokeLinecap="round" />
          <path data-part="brow-r" d="M128 78 Q136 74 144 78" fill="none" stroke="#c9b09a" strokeWidth="2" strokeLinecap="round" />
          <g data-part="eye-l">
            <ellipse cx="104" cy="94" rx="7.5" ry="9" fill="#171717" />
            <circle cx="106.4" cy="91" r="2.3" fill="#ffffff" />
            <circle cx="101.6" cy="97" r="1.2" fill="#7eb6ff" />
          </g>
          <g data-part="eye-r">
            <ellipse cx="136" cy="94" rx="7.5" ry="9" fill="#171717" />
            <circle cx="138.4" cy="91" r="2.3" fill="#ffffff" />
            <circle cx="133.6" cy="97" r="1.2" fill="#7eb6ff" />
          </g>
          <path data-part="mouth" d="M110 116 Q120 124 130 116" fill="none" stroke="#2a2420" strokeWidth="2.4" strokeLinecap="round" />
          <ellipse data-part="mouth-open" cx="120" cy="118" rx="7" ry="1" fill="#2a2420" opacity="0" />
        </g>
        <g data-part="headphones" opacity="0">
          <path d="M78 92 Q120 42 162 92" fill="none" stroke="#1d1f24" strokeWidth="8" strokeLinecap="round" />
          <rect x="66" y="86" width="18" height="28" rx="8" fill="#1d1f24" />
          <rect x="156" y="86" width="18" height="28" rx="8" fill="#1d1f24" />
        </g>
      </g>
      <g data-part="laptop" opacity="0">
        <rect x="62" y="176" width="116" height="62" rx="8" fill="url(#ale-laptop)" stroke="#c5ced9" />
        <rect x="72" y="186" width="96" height="38" rx="4" fill="#eef3f8" />
        <path d="M96 206 Q120 196 144 206" fill="none" stroke="#2f7cf6" strokeWidth="2.5" strokeLinecap="round" />
        <rect x="54" y="236" width="132" height="8" rx="3" fill="#c5ced9" />
      </g>
      <g data-part="book" opacity="0">
        <rect x="86" y="196" width="68" height="46" rx="6" fill="#fff8f1" stroke="#e2c9ae" />
        <path d="M120 198 V240" stroke="#e2c9ae" />
        <path d="M94 210 H112 M94 220 H110 M128 210 H146 M128 220 H144" stroke="#c9b09a" strokeWidth="2" />
      </g>
      <g data-part="browser" opacity="0">
        <rect x="150" y="150" width="70" height="48" rx="8" fill="#ffffff" stroke="#d5deea" />
        <rect x="150" y="150" width="70" height="12" rx="8" fill="#eaf2ff" />
        <circle cx="158" cy="156" r="2" fill="#2f7cf6" />
        <rect x="158" y="170" width="48" height="4" rx="2" fill="#d5deea" />
        <rect x="158" y="180" width="36" height="4" rx="2" fill="#d5deea" />
      </g>
      <g data-part="mic" opacity="0">
        <rect x="176" y="168" width="16" height="28" rx="8" fill="#1d1f24" />
        <path d="M184 196 V214" stroke="#1d1f24" strokeWidth="3" />
        <path d="M172 214 H196" stroke="#1d1f24" strokeWidth="3" strokeLinecap="round" />
      </g>
      <g data-part="card" opacity="0">
        <rect x="92" y="188" width="56" height="36" rx="8" fill="#ffffff" stroke="#d5deea" />
        <rect x="112" y="198" width="5" height="16" rx="2" fill="#2f7cf6" />
        <rect x="123" y="198" width="5" height="16" rx="2" fill="#2f7cf6" />
      </g>
      <g data-part="thought" opacity="0">
        <circle cx="168" cy="52" r="4" fill="#8fb7f5" />
        <circle cx="182" cy="40" r="6" fill="#8fb7f5" />
        <circle cx="198" cy="28" r="8" fill="#8fb7f5" />
      </g>
      <g data-part="question" opacity="0">
        <text x="176" y="48" fontSize="28" fontFamily="Nunito, sans-serif" fill="#2f7cf6">
          ?
        </text>
      </g>
      <g data-part="zzz" opacity="0">
        <text x="168" y="46" fontSize="18" fontFamily="Nunito, sans-serif" fill="#7d8aa0">
          z
        </text>
        <text x="182" y="32" fontSize="14" fontFamily="Nunito, sans-serif" fill="#7d8aa0">
          z
        </text>
      </g>
      <g data-part="alert" opacity="0">
        <circle cx="176" cy="78" r="12" fill="#f6d2cc" />
        <text x="172" y="84" fontSize="16" fontFamily="Nunito, sans-serif" fill="#b85b52">
          !
        </text>
      </g>
    </svg>
  );
}

function applyPose(svg: SVGSVGElement, pose: Pose, time: number): void {
  const character = part(svg, 'character');
  character.setAttribute(
    'transform',
    `translate(${pose.bodyX} ${pose.bodyY}) rotate(${pose.lean} 120 160) translate(120 160) scale(1 ${pose.breath}) translate(-120 -160)`,
  );
  const shadow = part(svg, 'shadow');
  shadow.setAttribute('rx', String(62 - pose.bodyY));
  placeLimb(part(svg, 'leg-l'), 98, 214, pose.legL);
  placeLimb(part(svg, 'leg-r'), 142, 214, pose.legR);
  placeLimb(part(svg, 'arm-l'), 68, 132 + pose.armLiftL, pose.armL);
  placeLimb(part(svg, 'arm-r'), 172, 132 + pose.armLiftR, pose.armR);
  const head = part(svg, 'head');
  head.setAttribute('transform', `rotate(${pose.headTilt} 120 96)`);
  setEye(part(svg, 'eye-l'), 104, 94, pose.eyeOpenL, pose.eyeX, pose.eyeY);
  setEye(part(svg, 'eye-r'), 136, 94, pose.eyeOpenR, pose.eyeX, pose.eyeY);
  part(svg, 'blush-l').setAttribute('opacity', String(pose.blush));
  part(svg, 'blush-r').setAttribute('opacity', String(pose.blush));
  part(svg, 'brow-l').setAttribute('transform', `translate(0 ${-pose.browL * 4})`);
  part(svg, 'brow-r').setAttribute('transform', `translate(0 ${-pose.browR * 4})`);
  const mouth = part(svg, 'mouth');
  const curve = 116 + pose.smile * 8;
  mouth.setAttribute('d', `M110 116 Q120 ${curve} 130 116`);
  mouth.setAttribute('opacity', pose.mouthOpen > 0.12 ? '0' : '1');
  const open = part(svg, 'mouth-open');
  open.setAttribute('ry', String(1 + pose.mouthOpen * 8));
  open.setAttribute('opacity', pose.mouthOpen > 0.08 ? '1' : '0');
  setOpacity(svg, 'laptop', pose.propLaptop);
  setOpacity(svg, 'book', pose.propBook);
  setOpacity(svg, 'browser', pose.propBrowser);
  setOpacity(svg, 'mic', pose.propMic);
  setOpacity(svg, 'headphones', pose.propHeadphones);
  setOpacity(svg, 'card', pose.propCard);
  setOpacity(svg, 'thought', pose.propThought);
  setOpacity(svg, 'question', pose.propQuestion);
  setOpacity(svg, 'zzz', pose.propZzz);
  setOpacity(svg, 'alert', pose.propAlert);
  setOpacity(svg, 'treadmill', pose.propTreadmill);
  const confetti = svg.querySelectorAll<SVGRectElement>('[data-confetti]');
  confetti.forEach((node, index) => {
    const drift = (time * (28 + index * 3) + index * 17) % 250;
    node.setAttribute('x', String(18 + ((index * 37) % 200)));
    node.setAttribute('y', String(drift));
    node.setAttribute('opacity', String(pose.propConfetti * 0.95));
    node.setAttribute('transform', `rotate(${(time * 80 + index * 20) % 360} ${20 + ((index * 37) % 200)} ${drift})`);
  });
}

function part(svg: SVGSVGElement, name: string): SVGElement {
  const node = svg.querySelector(`[data-part="${name}"]`);
  if (!node) throw new Error(`Missing mascot part ${name}`);
  return node as SVGElement;
}

function placeLimb(node: SVGElement, x: number, y: number, rotation: number): void {
  node.setAttribute('transform', `translate(${x} ${y}) rotate(${rotation})`);
}

function setEye(node: SVGElement, x: number, y: number, open: number, lookX: number, lookY: number): void {
  const scale = Math.max(0.06, open);
  node.setAttribute('transform', `translate(${lookX} ${lookY}) translate(${x} ${y}) scale(1 ${scale}) translate(${-x} ${-y})`);
}

function setOpacity(svg: SVGSVGElement, name: string, value: number): void {
  part(svg, name).setAttribute('opacity', String(Math.max(0, Math.min(1, value))));
}

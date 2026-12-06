import React from 'react';
import { EvaluatedFxState } from '../core/fxMacros';

interface FxOverlayProps {
  fx: EvaluatedFxState;
  enabled: boolean;
}

const SPEED_LINE_ANGLES = Array.from({ length: 48 }, (_, i) => (i * 360) / 48);

export const FxOverlay: React.FC<FxOverlayProps> = ({ fx, enabled }) => {
  if (!enabled) return null;

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 2,
        overflow: 'hidden',
      }}
    >
      {/* Sakuga B&W Inverted Impact Frame */}
      {fx.impactFrameStrength > 0.01 && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backdropFilter: `invert(${Math.min(1, fx.impactFrameStrength)}) contrast(2.6) grayscale(1)`,
            background: `rgba(255, 255, 255, ${0.18 * fx.impactFrameStrength})`,
          }}
        />
      )}

      {/* Radial Manga Speed Lines */}
      {fx.speedLinesStrength > 0.02 && (
        <svg
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: Math.min(0.85, fx.speedLinesStrength * 0.8),
          }}
        >
          {SPEED_LINE_ANGLES.map((deg, idx) => {
            const rad = (deg * Math.PI) / 180;
            const innerR = 290 + (idx % 3) * 45;
            const outerR = 760;
            const x1 = 500 + Math.cos(rad) * innerR;
            const y1 = 500 + Math.sin(rad) * innerR;
            const x2 = 500 + Math.cos(rad) * outerR;
            const y2 = 500 + Math.sin(rad) * outerR;
            return (
              <line
                key={idx}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={idx % 4 === 0 ? '#ffffff' : '#020617'}
                strokeWidth={idx % 3 === 0 ? 4.5 : 2.2}
              />
            );
          })}
        </svg>
      )}

      {/* Diagonal Katana Slash Flash */}
      {fx.slashFlashProgress > 0 && fx.slashFlashProgress < 1 && (
        <svg
          viewBox="0 0 1000 600"
          preserveAspectRatio="none"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: 1 - fx.slashFlashProgress,
          }}
        >
          <defs>
            <filter id="slashGlow">
              <feGaussianBlur stdDeviation="8" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <path
            d="M -40 520 Q 480 280 1040 70"
            fill="none"
            stroke="#f43f5e"
            strokeWidth={26 * (1 - fx.slashFlashProgress * 0.6)}
            filter="url(#slashGlow)"
          />
          <path
            d="M -40 520 Q 480 280 1040 70"
            fill="none"
            stroke="#ffffff"
            strokeWidth={10 * (1 - fx.slashFlashProgress * 0.7)}
          />
        </svg>
      )}

      {/* Chromatic Shockwave & Vignette */}
      {fx.chromaticStrength > 0.02 && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            boxShadow: `inset 0 0 ${90 * fx.chromaticStrength}px rgba(244, 63, 94, ${0.55 * fx.chromaticStrength}), inset ${14 * fx.chromaticStrength}px 0 ${32 * fx.chromaticStrength}px rgba(56, 189, 248, ${0.45 * fx.chromaticStrength})`,
          }}
        />
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { ELY_BY } from '../../shared/constants';

interface Props {
  name: string;
  skin?: string;
  size?: number;
}

const AVATAR_PALETTES = [
  { bg: '#2c5e41', accent: '#64bd86', hair: '#1d3b29' },
  { bg: '#735629', accent: '#e5b863', hair: '#453115' },
  { bg: '#374c63', accent: '#7da5cf', hair: '#212f3d' },
  { bg: '#633c44', accent: '#cc8896', hair: '#3d2228' },
  { bg: '#4e5938', accent: '#9fb378', hair: '#2f3622' },
];

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * Renders a crisp pixel-cropped Minecraft player head (8×8 face + helmet overlay) from Ely.by
 * without canvas CORS restrictions, falling back gracefully to a voxel-style colored face.
 */
export const PlayerHeadAvatar: React.FC<Props> = ({ name, size = 22, skin }) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [name, skin]);

  const palette = AVATAR_PALETTES[hashName(name) % AVATAR_PALETTES.length];
  const skinUrl = skin || `${ELY_BY.skinsBase}/skins/${encodeURIComponent(name)}.png`;

  return (
    <span
      title={name}
      style={{ width: size, height: size, backgroundColor: palette.bg }}
      className="relative inline-flex items-center justify-center overflow-hidden border border-black/60 shadow-sm shrink-0 select-none"
    >
      {/* Deterministic voxel-style fallback head (visible offline or when no custom skin exists) */}
      <svg
        viewBox="0 0 8 8"
        className="w-full h-full"
        style={{ imageRendering: 'pixelated' }}
        aria-hidden="true"
      >
        <rect width="8" height="8" fill="#d8ab85" />
        <rect x="0" y="0" width="8" height="2" fill={palette.hair} />
        <rect x="0" y="2" width="1" height="1" fill={palette.hair} />
        <rect x="7" y="2" width="1" height="1" fill={palette.hair} />
        <rect x="1" y="4" width="2" height="1" fill="#ffffff" />
        <rect x="5" y="4" width="2" height="1" fill="#ffffff" />
        <rect x="2" y="4" width="1" height="1" fill={palette.bg} />
        <rect x="5" y="4" width="1" height="1" fill={palette.bg} />
        <rect x="3" y="6" width="2" height="1" fill="#9c6a4a" />
      </svg>

      {!imgFailed && (
        <>
          <img
            loading="lazy"
            src={skinUrl}
            alt={name}
            onError={() => setImgFailed(true)}
            style={{
              position: 'absolute',
              width: '800%',
              height: 'auto',
              maxWidth: 'none',
              left: '-100%',
              top: '-100%',
              imageRendering: 'pixelated',
            }}
          />
          <img
            loading="lazy"
            src={skinUrl}
            alt=""
            aria-hidden="true"
            onError={() => setImgFailed(true)}
            style={{
              position: 'absolute',
              width: '800%',
              height: 'auto',
              maxWidth: 'none',
              left: '-500%',
              top: '-100%',
              imageRendering: 'pixelated',
            }}
          />
        </>
      )}
    </span>
  );
};

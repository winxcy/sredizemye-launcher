import { memo, useLayoutEffect, useRef } from 'react';
import { HatMotion } from '../utils/hat-motion';

// A 24-unit cap height and a common six-unit stroke keep the Cyrillic
// lettering readable all the way down to the compact window size.
const glyphs = {
  С: [18, 'M0 0H18V6H6V18H18V24H0Z'],
  Р: [18, 'M0 0H18V15H6V24H0ZM6 5V10H12V5Z'],
  Е: [17, 'M0 0H17V5H6V9H16V14H6V19H17V24H0Z'],
  Д: [22, 'M3 0H20V18H22V26H16V24H6V26H0V18H3ZM9 5V18H14V5Z'],
  И: [20, 'M0 0H6V11H8V8H11V5H14V0H20V24H14V13H12V16H9V19H6V24H0Z'],
  З: [18, 'M0 0H18V10H15V13H18V24H0V18H12V14H5V9H12V5H0Z'],
  М: [24, 'M0 0H6V4H9V8H15V4H18V0H24V24H18V12H16V16H8V12H6V24H0Z'],
  Ь: [18, 'M0 0H6V9H18V24H0ZM6 14V19H12V14Z'],
} as const;

const letters = ['С', 'Р', 'Е', 'Д', 'И', 'З', 'Е', 'М', 'Ь', 'Е'] as const;
const widths = letters.map((letter) => glyphs[letter][0] + 2);
const width = widths.reduce((a, b) => a + b) - 2;
const layout = letters.map((letter, i) => {
  const x = widths.slice(0, i).reduce((a, b) => a + b, 0);
  const inset = (width / 2 - x - widths[i] / 2) * 0.061;
  const matrix = ['.95', 0, -inset / 24, 1, x + inset + 0.45, 0];
  return { letter, transform: 'matrix(' + matrix.join(' ') + ')' };
});

function SnowCap({ length, seed }: { length: number; seed: number }) {
  const drift = length > 6 ? 1 + ((seed * 5) % (length - 6)) : 1;
  return (
    <g>
      <path fill="#476585" d={`M0 1H${length}v2H0z`} />
      <path fill="#c2dded" d={`M-.4 0H${length + 0.4}v2H${length - 2}v1H${drift + 2}V2H-.4z`} />
      <path fill="#f8fcff" d={`M-.4 1V-1H${drift}v-1h5v1H${length + 0.4}V1Z`} />
      {length >= 16 && seed % 2 === 1 && <path fill="#dbf5ff" d={`M${drift} 1h2v3h-1v2h-1z`} />}
    </g>
  );
}

function WinterHat({ home }: { home: boolean }) {
  const hatRef = useRef<SVGGElement>(null);
  const pomRef = useRef<SVGGElement>(null);

  useLayoutEffect(() => {
    const hat = hatRef.current;
    const pom = pomRef.current;
    const title = hat?.ownerSVGElement;
    const hero = title?.closest('.hero-content');
    if (!home || !hat || !pom || !title || !hero) return;

    const motion = new HatMotion();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let last = 0;
    const draw = () => {
      const { x, y, angle, pom: swing } = motion.pose();
      hat.setAttribute('transform', `translate(${x} ${y}) rotate(${angle}) translate(-12 6)`);
      pom.setAttribute('transform', `rotate(${swing} 22 -7)`);
    };
    const animate = (now: number) => {
      frame = 0;
      if (reduced.matches || title.closest('[data-paused="true"]')) motion.finish();
      else motion.step(Math.min(0.08, (now - last) / 1000));
      last = now;
      draw();
      if (motion.active) frame = requestAnimationFrame(animate);
    };
    const wake = () => {
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(animate);
    };
    const measure = () => {
      const matrix = title.getScreenCTM();
      if (!matrix?.a || !matrix.d) return;
      const { left, bottom } = hero.getBoundingClientRect();
      motion.setFloor((left - matrix.e) / matrix.a, (bottom - matrix.f) / matrix.d);
      if (motion.dropped) draw();
    };
    const brush = (e: PointerEvent) => {
      if (reduced.matches || e.pointerType === 'touch' || motion.dropped || motion.moving) return;
      if (e.type === 'pointerenter') {
        const rect = title.getBoundingClientRect();
        const direction = Math.sign(e.movementX) || (e.clientX < rect.left + rect.width / 2 ? 1 : -1);
        motion.nudge(175 * direction);
      } else {
        const dx = e.movementX || -e.movementY;
        if (!dx) return;
        motion.nudge(Math.max(-25, Math.min(25, dx * 0.65)));
      }
      wake();
    };
    const pointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      // A focused SVG group carries its outline through the entire fall.
      e.preventDefault();
      hat.blur();
    };
    const toggle = () => {
      measure();
      motion.toggle(reduced.matches);
      hat.setAttribute('aria-label', motion.dropped ? 'Вернуть шапку' : 'Сбросить шапку');
      wake();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (!e.repeat) toggle();
    };
    const observer = new ResizeObserver(() => {
      if (motion.dropped || motion.moving) measure();
    });
    observer.observe(hero);
    observer.observe(title);
    const copy = title.closest('.hero-copy');
    if (copy) observer.observe(copy);
    title.addEventListener('pointerenter', brush);
    title.addEventListener('pointermove', brush);
    hat.addEventListener('pointerdown', pointerDown);
    hat.addEventListener('click', toggle);
    hat.addEventListener('keydown', key);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      title.removeEventListener('pointerenter', brush);
      title.removeEventListener('pointermove', brush);
      hat.removeEventListener('pointerdown', pointerDown);
      hat.removeEventListener('click', toggle);
      hat.removeEventListener('keydown', key);
    };
  }, [home]);

  return (
    <g className="winter-hat" transform="translate(3 -.7) rotate(-11 9 0)" ref={hatRef}
      role={home ? 'button' : undefined} tabIndex={home ? 0 : undefined} aria-label={home ? 'Сбросить шапку' : undefined}>
      <path fill="#4f2130" d="M0 0v-6h2v-4h3v-3h3v-2h12v2h4v3h3v7h-5v-2h-3v5z" />
      <path fill="#c03b40" d="M1 0v-6h2v-4h3v-2h3v-2h10v2h4v2h2v5h-3v-2h-4v7z" />
      <path fill="#ee5a4b" d="M3-6v-4h3v-2h3v-2h8v1h-5v2H9v2H6v3z" />
      <path fill="#932f39" d="M12-3v-3h2v-3h3v-3h2v4h-1v6zM20-7h3v2h-3z" />
      <path fill="#ffdbac" d="M9-10h1.5v1.5H12V-7h-1.5v1.5H9V-7H7.5v-1.5H9z" />
      <path fill="#4b4c60" d="M-2-4h22v2h1v5H-2z" />
      <path fill="#c2d5e5" d="M-2-4h21v1h1v5H-2z" />
      <path fill="#fffaf0" d="M-2-4h5v-1h5v1h8v1h2v3h-5v-1H9v2H3V0h-5z" />
      <g className="hat-pom" ref={pomRef}>
        <path fill="#b2cbe0" d="M23-7h5v2h2v5h-2v1h-6v-2h-1v-4h2z" />
        <path fill="#fffdf4" d="M23-7h5v2h1v2h-2v2h-4v-1h-2v-3h2z" />
      </g>
    </g>
  );
}

export const WinterWordmark = memo(function WinterWordmark({ label, home = false }: { label: string; home?: boolean }) {
  return (
    <svg
      role={home ? 'group' : 'img'}
      aria-label={label}
      className="winter-title"
      viewBox={`-2 -18 ${width + 4} 51`}
      focusable="false"
    >
      <defs>
        <linearGradient id="winter-stone" x2="0" y2="1">
          <stop stopColor="#a1bbd3" />
          <stop offset=".19" stopColor="#f0f7fb" />
          <stop offset=".56" stopColor="#cadfeb" />
          <stop offset="1" stopColor="#89a4bf" />
        </linearGradient>
        <pattern id="winter-facets" width="19" height="12" patternUnits="userSpaceOnUse">
          <path
            fill="#3e658e"
            opacity=".23"
            d="M0 0h3v2H0zM5 6h4v2H5zM9 8h1v2H9zM15 3h3v3h-3zM12 1h2v1h-2zM1 10h2v1H1z"
          />
          <path fill="white" opacity=".38" d="M10 2h4v2h-4zM0 6h2v3H0zM5 2h2v2H5zM13 9h4v2h-4z" />
        </pattern>
        {layout.map(({ letter, transform }, i) => (
          <g id={`snow-letter-${i}`} key={i} transform={transform}>
            <path d={glyphs[letter][1]} fillRule="evenodd" />
          </g>
        ))}
        <g id="snow-letters">
          {letters.map((_, i) => (
            <use key={i} href={`#snow-letter-${i}`} />
          ))}
        </g>
      </defs>
      {/* The bottom edge recedes toward the centre, like the castle masonry. */}
      {[6, 5, 4, 3, 2, 1, 0].map((n) => (
        <use
          key={n}
          href="#snow-letters"
          transform={`translate(${width * 0.003 * n} ${n}) scale(${1 - n * 0.006} 1)`}
          fill={['#243e5e', '#354e69', '#344b64', '#304761', '#2c425c', '#263c54', '#20334a'][n]}
          stroke="#0d1b2c"
          strokeWidth={n === 6 ? 2.3 : 0}
        />
      ))}
      <use href="#snow-letters" fill="url(#winter-stone)" stroke="#152a41" strokeWidth="1.3" />
      <use href="#snow-letters" fill="url(#winter-facets)" stroke="#e4f6ff" strokeWidth=".45" />
      {layout.map(({ letter, transform }, i) => {
        const w = glyphs[letter][0];
        const split = letter === 'М' || letter === 'И';
        return (
          <g key={i} transform={transform}>
            <g transform={letter === 'Д' ? 'translate(3 0)' : undefined}>
              <SnowCap length={letter === 'Д' ? 17 : split || letter === 'Ь' ? 6 : w} seed={i} />
            </g>
            {split && (
              <g transform={`translate(${w - 6} 0)`}>
                <SnowCap length={6} seed={i} />
              </g>
            )}
            {letter === 'Ь' && (
              <g transform="translate(6 9)">
                <SnowCap length={12} seed={i} />
              </g>
            )}
          </g>
        );
      })}
      <g fill="#e0f6ff">
        <path d="M14 6h2v2h-.7v2h-.8V8H14zM54 14h2v2h-.5v2h-.9v-1H54zM129 24h2v1.5h-.5v1.5h-1v-1h-.5zM198 5h2v3h-1v1h-.5V7h-.5z" />
      </g>
      <WinterHat home={home} />
      <g fill="white" className="snow-glints">
        <path d="M70-6l.9 3.2L74-2l-3.1.9L70 2l-.9-3.1L66-2l3.1-.8z" />
        <path d="M181 4l.8 3.2 3.2.8-3.2.8L181 12l-.8-3.2L177 8l3.2-.8z" />
      </g>
    </svg>
  );
});

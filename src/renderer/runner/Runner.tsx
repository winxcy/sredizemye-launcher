import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, Feather, Infinity as Endless, Pause, Play, RotateCcw, Shield, Trophy, Volume2, VolumeX } from 'lucide-react';
import type { AccountProfile, LaunchProgress } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { actionForKey, capacity, dailyLength, dailyRun, flightLength, introTime, Run, zones, type Obstacle } from './run';
import { runSounds } from './sound';
import type { RunView } from './view';
import { Standings } from './Standings';
import './runner.css';

export interface Session {
  origin: DOMRect;
  account: AccountProfile | null;
  onClose: () => void;
  progress?: LaunchProgress;
  opening: boolean;
  isMac: boolean;
}

const hints: Record<Obstacle, string> = {
  fence: 'Перепрыгни ограду клавишей ↑ или пробелом.',
  arch: 'Нажми ↓, чтобы проскользнуть под аркой.',
  crate: 'Обойди ящики по соседней дорожке с помощью ← или →.',
};
const audioKey = 'sredizemye.winter-run.audio';
function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ }
}
function dailyBest(dailyKey: string, day: string) {
  const [saved, score] = (read(dailyKey) ?? '').split('/');
  return saved === day ? Number(score) || 0 : 0;
}
function summary(run: Run) {
  return {
    metres: Math.floor(run.distance), gems: run.gems, score: run.score, zone: run.zone,
    charge: run.charge, flight: Math.ceil(run.flightLeft), shield: run.shield,
    hits: run.flightHits, totalHits: run.ringsHit, day: run.day, stars: run.stars,
    multiplier: run.multiplier, saved: run.protected && !run.flying,
  };
}

interface Props {
  session: Session;
  reduced: boolean;
  createView: () => RunView;
}

export function Runner({ session, reduced, createView }: Props) {
  const profile = 'sredizemye.winter-run.' + (session.account?.uuid ?? 'guest');
  const recordKey = profile + '.metres';
  const pointsKey = profile + '.points';
  const dailyKey = profile + '.daily';
  const surface = useRef<HTMLDivElement>(null);
  const sky = useRef<HTMLDivElement>(null);
  const resume = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState<'running' | 'paused' | 'over'>('running');
  const [score, setScore] = useState(() => summary(new Run()));
  const [best, setBest] = useState(() => Number(read(recordKey)) || 0);
  const [record, setRecord] = useState(() => Number(read(pointsKey)) || 0);
  const [sound, setSound] = useState(() => read(audioKey) !== 'off');
  const audio = useRef<ReturnType<typeof runSounds> | null>(null);
  const fly = useRef<() => void>(() => {});
  const [replay, setReplay] = useState<string>();
  const [crash, setCrash] = useState<Obstacle | null>(null);
  const toggle = useRef<(changeMode?: boolean) => void>(() => {});
  useDialogA11y(true, session.onClose, surface, surface);

  // A session owns the home viewer until it exits. Progress updates from the
  // launcher must never reset the run or re-create scene resources.
  useLayoutEffect(() => {
    const view = createView();
    let run = new Run();
    let intro = reduced ? 1 : 0;
    let paused = false;
    let frame = 0;
    let last = 0;
    const sounds = runSounds(sound);
    audio.current = sounds;
    let previous = '';
    let cue: Run['cue'];
    const save = () => {
      if (run.day) {
        if (run.finished && run.score > dailyBest(dailyKey, run.day)) write(dailyKey, run.day + '/' + run.score);
      } else {
        if (Math.floor(run.distance) > Number(read(recordKey))) write(recordKey, String(Math.floor(run.distance)));
        if (run.score > Number(read(pointsKey))) write(pointsKey, String(run.score));
      }
    };
    const render = () => {
      if (sky.current) sky.current.style.opacity = String(Math.min(1, Math.max(0, (intro - 0.12) * 1.7)));
      view.draw(run, intro);
      if (cue !== run.cue) {
        cue = run.cue;
        if (cue) sounds.play(cue.kind, run.streak);
      }
      const key = [run.score, run.charge, run.multiplier, run.protected, run.flying, run.shield, run.day].join('/');
      if (key !== previous) {
        previous = key;
        setScore(summary(run));
      }
    };
    const resize = () => {
      view.resize();
      render();
    };
    const animate = (now: number) => {
      const dt = last ? Math.min(0.08, (now - last) / 1000) : 0;
      last = now;
      if (intro < 1) intro = Math.min(1, intro + dt / introTime);
      else run.step(dt);
      render();
      if (run.crash || run.finished) {
        save();
        setBest(Number(read(recordKey)) || 0);
        setRecord(run.day ? dailyBest(dailyKey, run.day) : Number(read(pointsKey)) || 0);
        setReplay(run.replay());
        setCrash(run.crash);
        setStatus('over');
      } else {
        frame = requestAnimationFrame(animate);
      }
    };
    const pause = () => {
      if (paused || run.crash || run.finished) return;
      paused = true;
      cancelAnimationFrame(frame);
      setStatus('paused');
    };
    const toggleRun = (changeMode = false) => {
      if (!paused && !run.crash && !run.finished) return pause();
      if (run.crash || run.finished || changeMode) {
        save();
        run = (changeMode ? !run.day : run.day) ? dailyRun() : new Run();
        intro = 1;
        setReplay(undefined);
        setCrash(null);
        setBest(Number(read(recordKey)) || 0);
        setRecord(run.day ? dailyBest(dailyKey, run.day) : Number(read(pointsKey)) || 0);
        render();
      }
      paused = false;
      surface.current?.focus({ preventScroll: true });
      last = 0;
      setStatus('running');
      frame = requestAnimationFrame(animate);
    };
    toggle.current = toggleRun;
    fly.current = () => {
      if (!paused) run.input('fly');
      surface.current?.focus({ preventScroll: true });
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
      const action = actionForKey(event.code);
      const button = event.target instanceof HTMLButtonElement;
      const confirm = event.code === 'Enter' || event.code === 'Space';
      if (button && (confirm || action === 'fly')) return;
      if (!(action || event.code === 'KeyP' || confirm)) return;
      event.preventDefault();
      if (event.repeat) return;
      if (paused || run.crash || run.finished) {
        if (confirm || (paused && event.code === 'KeyP')) toggleRun();
      } else if (event.code === 'KeyP') pause();
      else if (action && intro === 1) run.input(action);
    };
    let start: PointerEvent | null = null;
    const down = (event: PointerEvent) => {
      if (event.target !== surface.current || !event.isPrimary || event.button !== 0) return;
      start = event;
      surface.current?.setPointerCapture(event.pointerId);
    };
    const up = (event: PointerEvent) => {
      if (!start || start.pointerId !== event.pointerId) return;
      const dx = event.clientX - start.clientX, dy = event.clientY - start.clientY;
      start = null;
      if (paused || run.crash || run.finished || intro < 1 || Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
      run.input(Math.abs(dx) > Math.abs(dy) ? dx > 0 ? 'right' : 'left' : dy > 0 ? 'slide' : 'jump');
    };
    const hidden = () => { if (document.hidden) pause(); };
    const el = surface.current!;
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', pause);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', hidden);
    resize();
    frame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(frame);
      save();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', pause);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', hidden);
      sounds.dispose();
      audio.current = null;
      view.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    if (status !== 'running') resume.current?.focus({ preventScroll: true });
  }, [status]);

  const { progress, opening } = session;
  const over = status === 'over';
  const ready = score.charge === capacity;
  const flying = score.flight > 0;
  const charge = flying ? score.flight / flightLength : score.charge / capacity;
  const ability = flying ? 'Кольца' : ready ? 'Взлететь' : 'Крылья';
  return <>
    <div ref={sky} className="run-sky" data-zone={score.zone} aria-hidden="true">
      <div className="run-moon"/>
      <svg viewBox="0 0 960 200" preserveAspectRatio="none">
        <path fill="#748fbb" d="M0 23L65 66 116 39 218 113 273 56 328 110 360 98 438 149 473 120 539 146 638 56 681 84 738 36 819 91 877 47 960 80V200H0Z"/>
        <path fill="#e1e2f2" d="M244 86l29-30 37 36-32-17-5 9-9-9zm359 2 35-32 36 24-27-9-6 7-10-5zm97-20 38-32 44 30-38-14-7 6-5-5Z"/>
        <path fill="#536fa0" d="M0 50 122 83 176 125 235 103 309 139 384 110 463 156 575 107 629 137 697 83 813 134 932 54 960 44V200H0Z"/>
      </svg>
    </div>
    <div className="run-hud" data-mac={session.isMac} data-status={status} ref={surface}
      role="dialog" tabIndex={-1} aria-modal="true" aria-label="Снежный перевал" aria-describedby="run-guide">
      <div className="run-bar">
        <div className="run-stats">
          <strong>{score.metres} м</strong>
          <span><i className="run-gem"/>{score.gems}</span>
          <span title="Очки">{score.score.toLocaleString('ru-RU')} оч.</span>
          {score.multiplier > 1 && <b className="run-combo">×{score.multiplier}</b>}
          {score.shield && <Shield size={19} color="#66ffe2" fill="#299d9a" aria-label="Щит"/>}
        </div>
        {progress && <div className="run-progress" role="status">
          {opening ? 'Открываем Minecraft…' : progress.message}
          {!opening && progress.percent >= 0 && <b> · {Math.round(progress.percent)}%</b>}
        </div>}
        {!progress && <div className="run-location">
          {score.day ? 'Забег дня · ' + score.metres + ' / ' + dailyLength + ' м' : zones[score.zone]}
          {score.day && <i style={{ transform: 'scaleX(' + score.metres / dailyLength + ')' }}/>}
        </div>}
        <div className="run-actions">
          <button type="button" aria-label="Звук" aria-pressed={sound} title={sound ? 'Выключить звук' : 'Включить звук'}
            onClick={() => {
              audio.current?.enable(!sound);
              setSound(!sound);
              write(audioKey, sound ? 'off' : 'on');
              surface.current?.focus({ preventScroll: true });
            }}>
            {sound ? <Volume2 size={18}/> : <VolumeX size={18}/>}
          </button>
          {status === 'running' && <button type="button" title="Рейтинг игроков" aria-label="Рейтинг игроков" onClick={() => toggle.current()}>
            <Trophy size={18} color="#ffda76"/>
          </button>}
          {status === 'running' && <button type="button" aria-label="Пауза" title="Пауза (P)" onClick={() => toggle.current()}>
            <Pause size={18} fill="currentColor"/>
          </button>}
          <button type="button" onClick={session.onClose} title="Вернуться на главную (Esc)">
            <ArrowLeft size={18}/>В меню
          </button>
        </div>
      </div>
      {status === 'running' ? <>
        <div className="run-guide" id="run-guide">
          {flying ? <span><kbd>←</kbd><kbd>→</kbd>{score.hits >= 3 ? 'Щит получен!' : 'Три кольца дают щит'}</span>
            : ready ? <span><kbd>Shift</kbd> Взлети или оставь заряд для защиты</span>
            : score.saved ? <span><Shield size={17}/>Защита активна</span>
            : score.metres < 95 ? <>
              <span><kbd>←</kbd><kbd>→</kbd> Дорожка</span>
              <span><kbd>↑</kbd> Прыжок</span>
              <span><kbd>↓</kbd> Подкат</span>
            </> : score.day ? <span>◆ {score.gems} / 35 · Кольца {score.totalHits} / 5</span>
              : <span><Trophy size={16}/> Рекорд {Math.max(score.metres, best)} м</span>}
        </div>
        <button type="button" className="run-wings" onClick={() => fly.current()} disabled={!ready}
          data-flying={flying} aria-label={ability} title="Полный заряд даёт полёт или спасает при столкновении">
          <Feather size={22}/>
          <span>{ability}</span>
          <b>{flying ? score.hits + ' / 5' : ready ? 'Shift' : score.charge + ' / ' + capacity}</b>
          <i style={{ transform: 'scaleX(' + charge + ')' }}/>
        </button>
      </> : <div className="run-break">
        <div className="run-result">
          <h2>{score.stars ? 'Финиш!' : over ? 'Забег окончен' : 'Пауза'}</h2>
          <div className="run-tally"><strong>{score.score.toLocaleString('ru-RU')} оч.</strong><i className="run-gem"/>{score.gems}</div>
          <p>{score.metres} м · Колец {score.totalHits}{record > 0 && ' · Рекорд ' + record.toLocaleString('ru-RU') + ' оч.'}</p>
          {score.day && <div className="run-stars">
            <span data-earned={score.stars > 0}>★ 400 м</span>
            <span data-earned={score.gems >= 35}>★ 35 кристаллов</span>
            <span data-earned={score.totalHits >= 5}>★ 5 колец</span>
          </div>}
          <p id="run-guide">{crash ? hints[crash] : score.stars ? 'Трасса обновится в полночь по UTC.'
            : 'Собери 12 кристаллов. Shift раскрывает крылья. Если не взлетать, заряд спасёт при столкновении.'}</p>
          <div className="run-buttons">
            <button type="button" className="mc-btn-play" ref={resume} onClick={() => toggle.current()}>
              {over ? <RotateCcw size={18}/> : <Play size={17}/>}
              {over ? 'Ещё раз' : 'Продолжить'}
            </button>
            <button type="button" className="mc-btn-matte" onClick={() => toggle.current(true)}>
              {score.day ? <Endless size={19}/> : <CalendarDays size={17}/>}
              {score.day ? 'Без финиша' : 'Забег дня · 400 м'}
            </button>
          </div>
        </div>
        <Standings day={score.day} player={session.account?.type === 'ely' ? session.account.username : undefined} over={over} replay={replay} score={score.score}/>
      </div>}
    </div>
  </>;
}

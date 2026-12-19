import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Keyboard, Pause, Trophy, Volume2, VolumeX } from 'lucide-react';
import type { AccountProfile, LaunchProgress } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { actionForKey, dailyRun, introTime, Run, type Action } from './run';
import { announcements, readSplits } from './feedback';
import { Controls, Distance, Result, RouteBar, RunHelp, snapshot } from './RunHud';
import { vistas } from './landscapes';
import { hex } from './route';
import { runSounds } from './sound';
import { createRunView, type RunView } from './view';
import { canvasRunView } from './canvas-view';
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
interface Props {
  session: Session;
  reduced: boolean;
  createView: (factories: { createRunView: typeof createRunView; canvasRunView: typeof canvasRunView }) => RunView;
}

export function Runner({ session, reduced, createView }: Props) {
  const profile = 'sredizemye.winter-run.' + (session.account?.uuid ?? 'guest');
  const recordKey = profile + '.metres';
  const pointsKey = profile + '.points';
  const splitsKey = profile + '.splits';
  const dailyKey = profile + '.daily';
  const surface = useRef<HTMLDivElement>(null);
  const sky = useRef<HTMLDivElement>(null);
  const resume = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState<'running' | 'paused' | 'over'>('running');
  const [score, setScore] = useState(() => snapshot(new Run()));
  const [best, setBest] = useState(() => Number(read(recordKey)) || 0);
  const [record, setRecord] = useState(() => Number(read(pointsKey)) || 0);
  const [sound, setSound] = useState(() => read(audioKey) !== 'off');
  const audio = useRef<ReturnType<typeof runSounds> | null>(null);
  const control = useRef<(action:Action) => void>(() => {});
  const [ranking, setRanking] = useState(false);
  const [replay, setReplay] = useState<string>();
  const [reference, setReference] = useState<number[]>([]);
  const [countdown, setCountdown] = useState(0);
  const toggle = useRef<(changeMode?: boolean) => void>(() => {});
  useDialogA11y(true, session.onClose, surface, surface);

  // A session owns the home viewer until it exits. Progress updates from the
  // launcher must never reset the run or re-create scene resources.
  useLayoutEffect(() => {
    const view = createView({ createRunView, canvasRunView });
    let run = new Run();
    let intro = reduced ? 1 : 0;
    // Preserve quick input during the camera turn without advancing the replay clock.
    const entryActions: Action[] = [];
    let paused = false;
    let countdownLeft = 0;
    let start: PointerEvent | null = null;
    let announce = announcements(record, []);
    let frame = 0;
    let last = 0;
    const sounds = runSounds(sound);
    audio.current = sounds;
    let previous = '';
    let cue: Run['cue'];
    const save = () => {
      if (run.day) {
        const best = dailyBest(dailyKey, run.day);
        if (run.finished && run.score >= best) {
          write(dailyKey, run.day + '/' + run.score);
          write(splitsKey, [run.day, ...run.splits].join('/'));
        }
      } else {
        if (Math.floor(run.distance) > Number(read(recordKey))) write(recordKey, String(Math.floor(run.distance)));
        if (run.score > Number(read(pointsKey))) write(pointsKey, String(run.score));
      }
    };
    const render = () => {
      if (sky.current && sky.current.style.opacity !== '1') {
        const phase=Math.min(1,Math.max(0,(intro-.025)/.43));
        sky.current.style.opacity=String(phase*phase*(3-2*phase));
      }
      view.draw(run, intro);
      if (cue !== run.cue) {
        cue = run.cue;
        if (cue) sounds.play(cue.kind, run.streak, run.flightHits);
      }
      const flash = announce(run);
      const key = [run.score, run.finished, run.charge, run.multiplier, run.protected, run.flying, run.shield,
        run.day, run.crash, flash?.at, run.lane, Math.ceil(run.graceLeft)].join('/');
      if (key !== previous) {
        previous = key;
        setScore(snapshot(run, flash));
      }
    };
    const resize = () => {
      view.resize();
      render();
    };
    const animate = (now: number) => {
      const dt = last ? Math.min(0.08, (now - last) / 1000) : 0;
      last = now;
      if (countdownLeft > 0) {
        const before = Math.ceil(countdownLeft / 0.48);
        countdownLeft = Math.max(0, countdownLeft - dt);
        const after = Math.ceil(countdownLeft / 0.48);
        if (before !== after) setCountdown(after);
        frame = requestAnimationFrame(animate);
        return;
      }
      if (intro < 1) {
        intro = Math.min(1, intro + dt / (entryActions.length ? 0.32 : introTime));
        if (intro === 1) {
          for (const action of entryActions.splice(0)) run.request(action);
        }
      } else run.step(dt);
      render();
      if (run.crash || run.finished) {
        save();
        setReplay(run.replay());
        start = null;
        setStatus('over');
      } else {
        frame = requestAnimationFrame(animate);
      }
    };
    const pause = () => {
      if (paused || run.crash || run.finished) return;
      paused = true;
      entryActions.length = 0;
      start = null;
      countdownLeft = 0;
      setCountdown(0);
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
        previous = '';
        setBest(Number(read(recordKey)) || 0);
        const high = run.day ? dailyBest(dailyKey, run.day) : Number(read(pointsKey)) || 0;
        const compare = run.day ? readSplits(read(splitsKey), run.day, high) : [];
        announce = announcements(high, compare);
        setReference(compare);
        setRecord(high);
        render();
      } else if (run.distance > 0) {
        countdownLeft = 1.44;
        setCountdown(3);
      }
      paused = false;
      setRanking(false);
      surface.current?.focus({ preventScroll: true });
      last = 0;
      setStatus('running');
      frame = requestAnimationFrame(animate);
    };
    toggle.current = toggleRun;
    const input = (action: Action) => {
      if (paused || run.crash || run.finished) return;
      if (intro < 1) {
        if (action !== 'fly' && entryActions.length < 3) entryActions.push(action);
        return;
      }
      if (countdownLeft) {
        countdownLeft = 0;
        setCountdown(0);
        last = 0;
      }
      run.request(action);
    };
    control.current = action => {
      input(action);
      surface.current?.focus({ preventScroll: true });
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.target instanceof HTMLInputElement) return;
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
      else if (action) input(action);
    };
    const down = (event: PointerEvent) => {
      if (paused || run.crash || run.finished || event.target !== surface.current ||
          !event.isPrimary || event.button !== 0) return;
      start = event;
      surface.current?.setPointerCapture(event.pointerId);
    };
    // Respond when the swipe crosses the threshold, even before the finger lifts.
    const swipe = (event: PointerEvent) => {
      if (!start || start.pointerId !== event.pointerId) return;
      const dx = event.clientX - start.clientX, dy = event.clientY - start.clientY;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
      start = null;
      input(Math.abs(dx) > Math.abs(dy) ? dx > 0 ? 'right' : 'left' : dy > 0 ? 'slide' : 'jump');
    };
    const cancel = (e: PointerEvent) => { if (start?.pointerId === e.pointerId) start = null; };
    const up = (e: PointerEvent) => { swipe(e); cancel(e); };
    const hidden = () => { if (document.hidden) pause(); };
    const el = surface.current!;
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointermove', swipe);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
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
      el.removeEventListener('pointermove', swipe);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('lostpointercapture', cancel);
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
  const { place, next, mix } = score.location;
  return <>
    <div ref={sky} className="run-sky" aria-hidden="true">
      {(place === next ? [place] : [place, next]).map(region => {
        const [photo, offset] = vistas[region.id];
        return <div key={region.id} className="run-vista" style={{
          backgroundColor: hex(region.fog), opacity: region === place ? 1 : mix,
        }}>
          <img alt="" src={photo} style={{ top: -offset + '%' }} draggable={false}/>
        </div>;
      })}
    </div>
    <div className="run-hud" data-mac={session.isMac} data-status={status} data-reduced={reduced} data-lane={score.lane} ref={surface}
      role="dialog" tabIndex={-1} aria-modal="true" aria-label="Снежный перевал" aria-describedby={status === 'running' ? 'run-guide' : undefined}>
      <div className="run-bar">
        {status === 'running' ? <Distance score={score}/> : <div className="run-title">Снежный перевал</div>}
        {progress && <div className="run-progress" role="status">
          {opening ? 'Открываем Minecraft…' : progress.message}
          {!opening && progress.percent >= 0 && <b> · {Math.round(progress.percent)}%</b>}
        </div>}
        {!progress && status === 'running' && <RouteBar score={score}/>}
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
          {!over && <button type="button" title={ranking?'Управление':'Рейтинг забегов'} aria-label={ranking?'Управление':'Рейтинг забегов'} onClick={()=>{
            setRanking(!ranking);
            if(status==='running') toggle.current();
          }}>
            {ranking?<><Keyboard size={18}/>Управление</>:<Trophy size={18} color="#ffda76"/>}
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
        <Controls score={score} best={best} onAction={action => control.current(action)}/>
        {countdown > 0 && <div className="run-countdown" role="status">
          <b key={countdown}>{countdown}</b><span>Начни движение, чтобы продолжить</span>
        </div>}
      </> : <div className="run-break" data-finish={score.stars > 0}>
        <Result score={score} over={over} record={record} reference={reference} resume={resume} toggle={toggle.current}/>
        {over||ranking ? <Standings day={score.day} player={session.account?.type === 'ely' ? session.account.username : undefined} over={over} replay={replay} score={score.score}/> : <RunHelp onBoard={()=>setRanking(true)}/>}
      </div>}
    </div>
  </>;
}

import { useState } from 'react';
import {
  ArrowUp,
  CalendarDays,
  ChevronDown,
  CircleDot,
  Feather,
  Flag,
  Gem,
  Infinity as Endless,
  MapPin,
  Play,
  RotateCcw,
  Shield,
  Star,
  Trophy,
} from 'lucide-react';
import { capacity, dailyLength, flightLength, targetGems, targetRings, type Action, type Run } from './run';
import { lapLength, regions, sectionLength } from './route';
import { points, splitSummary, warning, type Flash } from './feedback';

export function snapshot(run: Run, flash?: Flash) {
  return {
    lane: run.lane,
    metres: Math.floor(run.distance),
    gems: run.gems,
    score: run.score,
    location: run.location,
    charge: run.charge,
    flight: Math.ceil(run.flightLeft),
    shield: run.shield,
    hits: run.flightHits,
    totalHits: run.ringsHit,
    day: run.day,
    stars: run.stars,
    multiplier: run.multiplier,
    saved: run.protected && !run.flying,
    danger: warning(run),
    flash,
    streak: run.longestStreak,
    splits: run.splits.slice(),
    crash: run.crash,
    grace: Math.ceil(run.graceLeft),
  };
}
type Score = ReturnType<typeof snapshot>;

const warnings = {
  jump: ['↑', 'Прыжок'],
  slide: ['↓', 'Подкат'],
  left: ['←', 'Влево'],
  right: ['→', 'Вправо'],
  either: ['↔', 'Обойди ящик'],
  farRight: ['→ →', 'Вправо'],
  farLeft: ['← ←', 'Влево'],
};
const hints = {
  fence: 'Перепрыгни красную ограду. Нажми ↑ или пробел.',
  arch: 'Под синей аркой сделай подкат. Нажми ↓.',
  crate: 'Обойди ящик по свободной дорожке. Нажми ← или →.',
};

export function Distance({ score }: { score: Score }) {
  return (
    <div className="run-stats">
      <strong>{points(score.metres)} м</strong>
      <span>
        <i className="run-gem" />
        {points(score.gems)}
      </span>
      <span className="run-points" title="Очки">
        {points(score.score)} оч.
      </span>
      {score.multiplier > 1 && (
        <b key={score.multiplier} className="run-combo">
          ×{score.multiplier}
        </b>
      )}
      {score.shield && <Shield size={18} color="#75fff0" fill="#258a8a" aria-label="Щит" />}
    </div>
  );
}

export function RouteBar({ score }: { score: Score }) {
  const { place } = score.location;
  const distance = score.metres % lapLength;
  return (
    <div className="run-location">
      <div>
        <MapPin size={14} />
        {place.name}
      </div>
      <small>
        {score.day
          ? 'Забег дня · ' + score.metres + ' / ' + dailyLength + ' м'
          : 'Круг ' +
            (1 + Math.floor(score.metres / lapLength)) +
            ' · ' +
            (regions.indexOf(place) + 1) +
            ' из ' +
            regions.length}
      </small>
      <div className="run-route" aria-hidden="true">
        {regions.map((region, i) => {
          const start = region.start * sectionLength;
          const end = regions[i + 1]
            ? regions[i + 1].start * sectionLength
            : score.day
              ? dailyLength
              : lapLength;
          return (
            <i key={region.id}>
              <b
                style={{
                  transform: 'scaleX(' + Math.min(1, Math.max(0, (distance - start) / (end - start))) + ')',
                }}
              />
            </i>
          );
        })}
      </div>
    </div>
  );
}

export function RunHelp({ onBoard }: { onBoard: () => void }) {
  return (
    <section className="run-board run-instructions" aria-label="Управление забегом">
      <h3>Управление</h3>
      <dl>
        <div>
          <dt>Сменить дорожку</dt>
          <dd>← → · A D</dd>
        </div>
        <div>
          <dt>Перепрыгнуть ограду</dt>
          <dd>↑ · W · Пробел</dd>
        </div>
        <div>
          <dt>Подкат под аркой</dt>
          <dd>↓ · S</dd>
        </div>
        <div>
          <dt>Взлететь при полном заряде</dt>
          <dd>Shift</dd>
        </div>
        <div>
          <dt>Пауза и продолжение</dt>
          <dd>P</dd>
        </div>
      </dl>
      <p>Можно провести мышью по трассе в нужную сторону или нажать стрелку внизу экрана.</p>
      <button type="button" onClick={onBoard}>
        <Trophy size={16} />
        Рейтинг забегов
      </button>
    </section>
  );
}

export function Controls({
  score,
  best,
  onAction,
}: {
  score: Score;
  best: number;
  onAction: (action: Action) => void;
}) {
  const flying = score.flight > 0;
  const ready = score.charge === capacity;
  const ability = flying ? 'Кольца' : ready ? 'Взлететь' : 'Крылья';
  const danger = score.danger && warnings[score.danger];
  return (
    <>
      {score.flash && (
        <div key={score.flash.at} className="run-flash" data-tone={score.flash.tone}>
          {score.flash.text}
        </div>
      )}
      {danger && (
        <div className="run-warning" data-kind={score.danger}>
          <kbd>{danger[0]}</kbd>
          {danger[1]}
        </div>
      )}
      <div className="run-guide" id="run-guide">
        <div className="run-keys">
          {(
            [
              ['left', '←', 'Влево'],
              ['right', '→', 'Вправо'],
              ['jump', '↑', 'Прыжок'],
              ['slide', '↓', 'Подкат'],
            ] as const
          ).map(([action, icon, label]) => (
            <button
              type="button"
              key={action}
              disabled={flying && (action === 'jump' || action === 'slide')}
              onClick={() => onAction(action)}
              title={label}
              aria-label={label}
            >
              {icon}
            </button>
          ))}
        </div>
        {flying ? (
          <span>{score.hits >= 3 ? 'Щит получен' : 'Три кольца дают щит'}</span>
        ) : score.saved ? (
          <span>
            <Shield size={17} />
            Защита · {score.grace} м
          </span>
        ) : ready ? (
          <span>
            <kbd>Shift</kbd> Полёт или защита
          </span>
        ) : score.metres < 84 ? (
          <>
            <span>↑ прыжок · ↓ подкат</span>
          </>
        ) : score.day ? (
          <>
            <span data-done={score.gems >= targetGems}>
              <Gem size={16} />
              {Math.min(targetGems, score.gems)} / {targetGems}
            </span>
            <span data-done={score.totalHits >= targetRings}>
              <CircleDot size={17} />
              {Math.min(targetRings, score.totalHits)} / {targetRings}
            </span>
            <span>
              <Flag size={16} />
              Ещё {dailyLength - score.metres} м
            </span>
          </>
        ) : (
          <span>
            <Trophy size={16} /> Рекорд {points(Math.max(score.metres, best))} м
          </span>
        )}
      </div>
      <button
        type="button"
        className="run-wings"
        onClick={() => onAction('fly')}
        disabled={!ready}
        data-flying={flying}
        aria-label={ability}
        title="Полный заряд даёт полёт или спасает при столкновении"
      >
        <Feather size={20} />
        <span>{ability}</span>
        <b>{flying ? score.hits + ' / 5' : ready ? 'Shift' : score.charge + ' / ' + capacity}</b>
        <span className="run-energy" aria-hidden="true">
          {flying ? (
            <i style={{ transform: 'scaleX(' + score.flight / flightLength + ')' }} />
          ) : (
            Array.from({ length: capacity }, (_, i) => <i key={i} data-lit={i < score.charge} />)
          )}
        </span>
      </button>
    </>
  );
}

interface ResultProps {
  score: Score;
  over: boolean;
  record: number;
  reference: number[];
  resume: React.RefObject<HTMLButtonElement | null>;
  toggle: (changeMode?: boolean) => void;
}

export function Result({ score, over, record, reference, resume, toggle }: ResultProps) {
  const [details, setDetails] = useState(false);
  const finished = score.stars > 0;
  const personalBest = over && (finished || !score.day) && score.score > record;
  const delta = score.score - record;
  const comparison = splitSummary(score.splits, reference);
  return (
    <section className="run-result">
      {finished && (
        <div className="run-sparks" aria-hidden="true">
          {Array.from({ length: 24 }, (_, i) => (
            <i
              key={i}
              style={{
                left: ((i * 29) % 97) + '%',
                animationDelay: ((i * 53) % 470) + 'ms',
                animationDuration: 950 + ((i * 103) % 850) + 'ms',
              }}
            />
          ))}
        </div>
      )}
      <div className="run-result-mode">
        {score.day ? <CalendarDays size={15} /> : <Endless size={18} />}
        {score.day ? 'Забег дня' : 'Без финиша'}
        <i />
        {score.location.place.name}
      </div>
      <h2>{finished ? 'Финиш!' : over ? 'Забег окончен' : 'Пауза'}</h2>
      {details ? (
        <div className="run-splits" role="table" aria-label="Очки по участкам">
          <div role="row">
            <span>Участок</span>
            <span>Очки</span>
            <span>{reference.length ? 'К рекорду' : 'Итого'}</span>
          </div>
          {comparison.map(({ name, gain, end, delta }, i) => (
            <div role="row" key={end}>
              <span>{name}</span>
              <b>{points(gain)}</b>
              <span data-ahead={delta !== undefined ? delta >= 0 : undefined}>
                {delta === undefined ? points(score.splits[i]) : (delta > 0 ? '+' : '') + points(delta)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="run-tally">
            <strong>
              {points(score.score)} <small>оч.</small>
            </strong>
            {personalBest ? (
              <span className="run-new-best">
                <Trophy size={16} />
                {record ? 'Рекорд +' + points(delta) : 'Рекорд на устройстве'}
              </span>
            ) : record > 0 ? (
              <span>
                <Trophy size={16} />
                {points(record)} оч.
              </span>
            ) : null}
          </div>
          <div className="run-metrics">
            <div>
              <b>{points(score.metres)} м</b>Дистанция
            </div>
            <div>
              <b>
                <i className="run-gem" />
                {points(score.gems)}
              </b>
              Кристаллы
            </div>
            <div>
              <b>{score.totalHits}</b>Кольца
            </div>
            <div>
              <b>{points(score.streak)}</b>Лучшая серия
            </div>
          </div>
          {score.day && (
            <div className="run-stars">
              {[
                [finished, dailyLength + ' м'],
                [score.gems >= targetGems, targetGems + ' кристаллов'],
                [score.totalHits >= targetRings, targetRings + ' колец'],
              ].map(([earned, label]) => (
                <span key={String(label)} data-earned={earned}>
                  <Star size={17} fill={earned ? 'currentColor' : 'none'} />
                  {label}
                </span>
              ))}
            </div>
          )}
          <p id="run-guide">
            {score.crash
              ? hints[score.crash]
              : finished
                ? score.stars === 3
                  ? 'Все три звезды твои!'
                  : 'Новый маршрут появится в полночь по UTC.'
                : score.flight > 0
                  ? 'Управляй полётом стрелками ← и →. Три кольца дают щит.'
                  : 'Собери 12 кристаллов. Нажми Shift для полёта или сохрани заряд для защиты.'}
          </p>
        </>
      )}
      {comparison.length > 0 && (
        <button
          className="run-compare"
          type="button"
          aria-expanded={details}
          onClick={() => setDetails(!details)}
        >
          {details ? 'К результатам' : 'Очки по участкам'}
          {details ? <ArrowUp size={15} /> : <ChevronDown size={15} />}
        </button>
      )}
      <div className="run-buttons">
        <button type="button" className="mc-btn-play" ref={resume} onClick={() => toggle()}>
          {over ? <RotateCcw size={18} /> : <Play size={17} />}
          {over ? 'Ещё раз' : 'Продолжить'}
        </button>
        <button type="button" className="mc-btn-matte" onClick={() => toggle(true)}>
          {score.day ? <Endless size={19} /> : <CalendarDays size={17} />}
          {score.day ? 'Без финиша' : 'Забег дня · 400 м'}
        </button>
      </div>
    </section>
  );
}

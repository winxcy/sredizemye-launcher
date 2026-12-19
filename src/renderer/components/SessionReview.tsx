import { useState } from 'react';
import { ChevronRight, Monitor } from 'lucide-react';
import type { GameSummary } from '../../shared/types';
import { Panel } from './QuickPanels';

const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
function value(n?: number) {
  return n === undefined ? '—' : number.format(n);
}

export function SessionReview({
  summary,
  onClose,
  onGraphics,
}: {
  summary: GameSummary;
  onClose: () => void;
  onGraphics: () => void;
}) {
  const { minutes } = summary;
  const [index, setIndex] = useState(minutes.length - 1);
  const sample = minutes[index];
  const max = Math.max(1, ...minutes.map((m) => m.fps));
  const delay = (sample.mspt ?? 0) > 50 || (sample.tps !== undefined && sample.tps < 18);
  const latency = (sample.ping ?? 0) >= 250;
  return (
    <Panel name="session" title="Прошлая игра" onClose={onClose}>
      <div className="session-review">
        <div className="review-heading">
          <strong>{value(summary.avgFps)} FPS в среднем за игру</strong>
          <span>По минутам · до 20 мин</span>
        </div>
        <div className="review-bars" role="group" aria-label="Выбрать минуту игры">
          {minutes.map((m, i) => (
            <button
              type="button"
              key={m.at}
              aria-pressed={index === i}
              title={time.format(m.at) + ' · ' + value(m.fps) + ' FPS'}
              aria-label={time.format(m.at) + ', ' + value(m.fps) + ' FPS'}
              onFocus={() => setIndex(i)}
              onClick={() => setIndex(i)}
              onKeyDown={(e) => {
                const to =
                  e.key === 'ArrowLeft'
                    ? i - 1
                    : e.key === 'ArrowRight'
                      ? i + 1
                      : e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? minutes.length - 1
                          : undefined;
                if (to === undefined) return;
                e.preventDefault();
                if (!minutes[to]) return;
                setIndex(to);
                e.currentTarget.parentElement?.querySelectorAll('button')[to]?.focus();
              }}
              tabIndex={index === i ? 0 : -1}
            >
              <i style={{ height: Math.max(2, (m.fps / max) * 100) + '%' }} />
            </button>
          ))}
        </div>
        <div className="review-heading">
          <span>{time.format(minutes[0].at)}</span>
          <span>{minutes.length > 1 ? 'Нажмите на столбец или используйте ← →' : 'Один замер'}</span>
          <span>{time.format(minutes.at(-1)!.at)}</span>
        </div>
        <div aria-live="polite">
          <h3>
            Замер в {time.format(sample.at)}
            {sample.partial ? ' · неполная минута' : ''}
          </h3>
          <dl>
            <div>
              <dt>FPS</dt>
              <dd>{value(sample.fps)}</dd>
            </div>
            <div title="Частота кадров в самых медленных 1% кадров">
              <dt>1% low</dt>
              <dd>{value(sample.low)}</dd>
            </div>
            <div data-alert={latency}>
              <dt>Пинг, мс</dt>
              <dd>{value(sample.ping)}</dd>
            </div>
            <div data-alert={delay}>
              <dt>Тик, мс</dt>
              <dd>{value(sample.mspt)}</dd>
            </div>
            <div data-alert={delay}>
              <dt>TPS</dt>
              <dd>{value(sample.tps)}</dd>
            </div>
          </dl>
          <p>
            {delay && 'Сервер не успевал обрабатывать тики. '}
            {latency && 'Зафиксирован высокий пинг. '}
            {delay || latency
              ? 'Снижение графики не устранит эти задержки.'
              : 'Низкий 1% low при высоком среднем FPS указывает на неровное время кадра.'}
          </p>
        </div>
        <p>Локальные замеры TAB. Прочерк означает, что данных нет.</p>
        <button className="quick-action" type="button" onClick={onGraphics}>
          <Monitor />
          Графика и память
          <ChevronRight />
        </button>
      </div>
    </Panel>
  );
}

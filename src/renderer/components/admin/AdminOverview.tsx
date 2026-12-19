import { useState } from 'react';
import { MetricHistory, type Metric, type useMetricHistory } from './MetricHistory';
import {
  Activity,
  ArrowUpRight,
  ChevronRight,
  Clock3,
  Gauge,
  KeyRound,
  MemoryStick,
  MessageSquare,
  Package,
  Terminal,
  Users,
} from 'lucide-react';
import type { AdminBridgeState, AdminSecretsStatus, AdminServerSnapshot } from '../../../shared/types';
import { duration, logLevel, serverHealth, type AdminTab, type LogFilter } from './model';

interface Props {
  snapshot: AdminServerSnapshot | null;
  history: ReturnType<typeof useMetricHistory>;
  refreshError: string;
  status: AdminBridgeState['status'];
  secrets: AdminSecretsStatus | null;
  go: (tab: AdminTab) => void;
  openLog: (filter: LogFilter) => void;
  announce: () => void;
}
const decimal = (n: number) => n.toFixed(1).replace('.', ',');
export function AdminOverview({
  snapshot,
  status,
  secrets,
  go,
  openLog,
  announce,
  history,
  refreshError,
}: Props) {
  const [metric, select] = useState<Metric>('mspt');
  const metrics = snapshot?.metrics;
  const health = metrics && serverHealth(metrics);
  const lines = snapshot?.recentLogs ?? [];
  const warnings = lines.filter((line) => logLevel(line) === 'warn').length;
  const errors = lines.filter((line) => logLevel(line) === 'error').length;
  const waiting = status === 'connecting' || status === 'connected';
  const ready = !!metrics && status === 'connected';
  const headline = !ready
    ? waiting
      ? 'Получаем данные сервера…'
      : 'Нет соединения с сервером'
    : refreshError
      ? 'Данные не обновились'
      : health?.tickSlow
        ? 'Сервер не успевает обрабатывать тики'
        : health?.memoryHigh
          ? 'Занято не менее 90% памяти Java'
          : 'Время тика в норме';
  const helper = !ready
    ? waiting
      ? 'После подключения здесь появятся показатели игры.'
      : 'Проверьте подключение или повторите попытку.'
    : refreshError
      ? 'Показаны последние полученные значения. Обновите данные вручную.'
      : health?.tickSlow
        ? 'Для 20 TPS обработка тика должна занимать до 50 мс. Проверьте отчёты в диагностике.'
        : health?.memoryHigh
          ? 'Проверьте, снижается ли расход памяти после сборки мусора.'
          : 'Minecraft ' + metrics.mcVersion + '  ·  Время работы ' + duration(metrics.uptimeSeconds);
  return (
    <div className="ad-overview">
      <div
        className="ad-lead"
        data-attention={!ready || !!refreshError || health?.tickSlow || health?.memoryHigh}
      >
        <div className="ad-pulse">
          <Activity />
        </div>
        <div>
          <h2>{headline}</h2>
          <p>{helper}</p>
        </div>
        <button className="ad-button" type="button" onClick={() => go(ready ? 'diagnostics' : 'setup')}>
          {ready ? 'Диагностика' : 'Подключение'}
          <ArrowUpRight size={15} />
        </button>
      </div>
      <div className="ad-metrics">
        <button type="button" onClick={() => go('players')}>
          <span>
            <Users />
            Игроки в сети
          </span>
          <strong>
            {metrics ? metrics.onlineCount : '—'}
            {metrics && <small> / {metrics.maxPlayers}</small>}
          </strong>
          <span>
            {metrics ? 'Белый список ' + (metrics.whitelistEnabled ? 'включён' : 'выключен') : 'Нет данных'}
          </span>
        </button>
        <button
          type="button"
          onClick={() => select('tps')}
          aria-pressed={metric === 'tps'}
          data-alert={health?.tickSlow}
        >
          <span>
            <Gauge />
            Тики в секунду
          </span>
          <strong>
            {metrics ? decimal(metrics.tps) : '—'} <small>TPS</small>
          </strong>
          <span>Цель · 20 TPS</span>
        </button>
        <button
          type="button"
          onClick={() => select('mspt')}
          aria-pressed={metric === 'mspt'}
          data-alert={metrics && metrics.mspt >= 50}
        >
          <span>
            <Clock3 />
            Время тика
          </span>
          <strong>
            {metrics ? decimal(metrics.mspt) : '—'} <small>мс</small>
          </strong>
          <span>Бюджет · 50 мс</span>
        </button>
        <button
          type="button"
          onClick={() => select('ramUsedMb')}
          aria-pressed={metric === 'ramUsedMb'}
          data-alert={health?.memoryHigh}
        >
          <span>
            <MemoryStick />
            Память Java
          </span>
          <strong>
            {metrics ? decimal(metrics.ramUsedMb / 1024) : '—'}{' '}
            <small>{metrics ? '/ ' + decimal(metrics.ramMaxMb / 1024) + ' ГБ' : 'ГБ'}</small>
          </strong>
          {metrics && metrics.ramMaxMb > 0 ? (
            <meter aria-label="Память Java" min={0} max={metrics.ramMaxMb} value={metrics.ramUsedMb} />
          ) : (
            <span>Нет данных</span>
          )}
        </button>
      </div>
      {ready && <MetricHistory rows={history} metric={metric} select={select} />}
      <div className="ad-summaries">
        <section>
          <h3>
            <Terminal size={17} />
            Журнал сервера{' '}
            <small>{lines.length ? 'Последние строки · ' + lines.length : 'Нет записей'}</small>
          </h3>
          <button type="button" onClick={() => openLog('error')}>
            <i className="ad-dot" data-alert={errors > 0} />
            Ошибки<b>{snapshot ? errors : '—'}</b>
            <ChevronRight />
          </button>
          <button type="button" onClick={() => openLog('warn')}>
            <i className="ad-dot" data-warning={warnings > 0} />
            Предупреждения<b>{snapshot ? warnings : '—'}</b>
            <ChevronRight />
          </button>
          <button type="button" onClick={() => openLog('all')}>
            Открыть консоль
            <ChevronRight />
          </button>
        </section>
        <section>
          <h3>Быстрые действия</h3>
          <button type="button" onClick={announce} disabled={!ready}>
            <MessageSquare />
            Объявление в чат
            <ChevronRight />
          </button>
          <button type="button" onClick={() => go('mods')}>
            <Package />
            Состав сборки
            <ChevronRight />
          </button>
          <button type="button" onClick={() => go('setup')}>
            <KeyRound />
            Подключения
            <small>
              {secrets
                ? ['GitHub', 'InCloudGame']
                    .filter((_, i) => (i ? secrets.hasPterodactylKey : secrets.hasGithubToken))
                    .join(' · ') || 'Настроить'
                : ''}
            </small>
            <ChevronRight />
          </button>
        </section>
      </div>
    </div>
  );
}

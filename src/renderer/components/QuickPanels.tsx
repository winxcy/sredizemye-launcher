import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import {
  Activity, Check, ChevronRight, ExternalLink, FileArchive, FolderOpen, Gamepad2, Globe2,
  LogOut, Monitor, Play, Palette, RefreshCw, ShieldCheck, Terminal, X, Wrench,
} from 'lucide-react';
import type { AccountProfile, AppBootstrapState } from '../../shared/types';
import { ELY_BY } from '../../shared/constants';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { SkinLandscape } from './ForestVignette';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';
import type { QuickPanel } from './LauncherHeader';

export const SkinViewer3D = lazy(() => import('./SkinViewer3D').then(m => ({ default: m.SkinViewer3D })));

export function Panel({ name, title, onClose, children }: {
  name: QuickPanel; title: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogA11y(true, onClose, ref);
  return (
    <div className={'panel-scrim panel-' + name} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="panel-title" className="quick-panel mc-panel">
        <div className="panel-title">
          <h2 id="panel-title">{title}</h2>
          <button aria-label="Закрыть" className="mc-btn-ghost" type="button" onClick={onClose}><X size={18}/></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function AccountPanel({ account, locked, refreshing, paused, onClose, onRefresh, onLogout, onMiniGame, onError }: {
  account: AccountProfile; locked: boolean; refreshing: boolean; paused: boolean;
  onClose: () => void; onRefresh: () => void; onLogout: () => void; onMiniGame: () => void; onError: (message: string) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <Panel name="profile" title="Профиль" onClose={onClose}>
      <div className="profile-body">
        <div className="skin-stage">
          <SkinLandscape/>
          <Suspense fallback={<PlayerHeadAvatar name={account.username} skin={account.skinDataUrl} size={65}/>}>
            <SkinViewer3D skinDataUrl={account.skinDataUrl} capeDataUrl={account.capeDataUrl}
              model={account.skinModel ?? 'classic'} width={170} height={215} paused={paused} onDoubleClick={onMiniGame}/>
          </Suspense>
        </div>
        <div className="profile-actions">
          <h3 className="truncate" title={account.username}>{account.username}</h3>
          <p><ShieldCheck size={14}/> {account.type === 'ely' ? 'Аккаунт Ely.by' : 'Оффлайн'}</p>
          <button type="button" className="quick-action"
            onClick={() => window.sredizemye.openExternal(ELY_BY.skinsPageUrl).catch(() => onError('Не удалось открыть Ely.by'))}>
            <Palette/>Сменить скин<ExternalLink/>
          </button>
          <button type="button" className="quick-action" disabled={refreshing} onClick={onRefresh}>
            <RefreshCw className={refreshing ? 'animate-spin' : ''}/>{refreshing ? 'Обновляем…' : 'Обновить скин'}
          </button>
          <button type="button" className="quick-action" onClick={onMiniGame}><Gamepad2/>Блок-экспресс</button>
          <div className="panel-rule"/>
          {confirm && !locked ? <div className="flex gap-2">
            <button type="button" className="mc-btn-danger py-2 px-3 text-xs" onClick={onLogout}>Выйти</button>
            <button type="button" className="mc-btn-matte py-2 px-3 text-xs" onClick={() => setConfirm(false)}>Отмена</button>
          </div> : <button type="button" className="quick-action logout" disabled={locked}
            title={locked ? 'Доступно после завершения загрузки и игры' : undefined} onClick={() => setConfirm(true)}>
            <LogOut/>Выйти из аккаунта
          </button>}
        </div>
      </div>
    </Panel>
  );
}

export function HelpPanel({ onClose, onLogs, onReport, onCheck, onExport, onRepair, onFolder, locked, checking, version }: {
  onClose: () => void; onLogs: () => void; onReport: () => void; onCheck: () => void; onExport: () => void;
  onRepair: () => void; onFolder?: () => void; locked: boolean; checking: boolean; version: string;
}) {
  return (
    <Panel name="help" title="Помощь" onClose={onClose}>
      <button className="quick-action" type="button" onClick={onReport}><Activity/>Сообщить о проблеме<ChevronRight/></button>
      <button className="quick-action" type="button" onClick={onLogs}><Terminal/>Консоль и журнал<ChevronRight/></button>
      <button className="quick-action" type="button" onClick={onExport}><FileArchive/>Сохранить диагностику ZIP</button>
      <div className="panel-rule"/>
      <button type="button" className="quick-action" disabled={locked || checking} onClick={onCheck}>
        <RefreshCw className={checking ? 'animate-spin' : ''}/>{checking ? 'Проверяем…' : 'Проверить обновления'}
      </button>
      <button type="button" className="quick-action" onClick={onRepair}><Wrench/>Сборка и восстановление<ChevronRight/></button>
      {onFolder && <button type="button" className="quick-action" onClick={onFolder}><FolderOpen/>Папка сборки</button>}
      <p className="panel-footnote">Лаунчер «Средиземье» · {version}</p>
    </Panel>
  );
}

export function LaunchOptions({ state, onClose, onSelect, onSettings }: {
  state: AppBootstrapState; onClose: () => void; onSelect: (id: string) => void; onSettings: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const quick = Boolean(state.settings.quickPlayOnLaunch);
  const profiles = state.channel?.profiles ?? [];
  const select = async (next: boolean) => {
    if (next === quick) { onClose(); return; }
    setSaving(true);
    try {
      await window.sredizemye.updateSettings({ quickPlayOnLaunch: next });
      onClose();
    } catch {
      setError('Не удалось сохранить способ запуска.');
      setSaving(false);
    }
  };
  return (
    <Panel name="launch" title="После запуска Minecraft" onClose={onClose}>
      {[true, false].map(next => (
        <button type="button" key={String(next)} className="quick-action" aria-pressed={quick === next}
          disabled={saving} onClick={() => void select(next)}>
          {next ? <Globe2/> : <Monitor/>}
          {next ? 'Подключаться к серверу' : 'Открывать главное меню'}
          {quick === next && <Check/>}
        </button>
      ))}
      {error && <p role="alert" className="text-xs text-amber-200 p-2">{error}</p>}
      {profiles.length > 1 && <>
        <div className="panel-rule"/>
        <h3 className="panel-footnote">Сезон</h3>
        {profiles.map(p => (
          <button className="quick-action" type="button" key={p.profileId} disabled={saving}
            aria-pressed={p.profileId === state.settings.selectedProfileId}
            onClick={() => { if (p.profileId !== state.settings.selectedProfileId) onSelect(p.profileId); onClose(); }}>
            <span className="truncate">{p.displayName}</span> <small>{p.minecraft}</small>
            {p.profileId === state.settings.selectedProfileId && <Check/>}
          </button>
        ))}
      </>}
      <div className="panel-rule"/>
      <button className="quick-action" type="button" onClick={onSettings} disabled={saving}><Play/>Настройки запуска<ChevronRight/></button>
    </Panel>
  );
}

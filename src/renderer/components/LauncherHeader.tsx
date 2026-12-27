import { ChevronDown, CircleHelp, Headphones, LogIn, Maximize2, Minimize2, Minus, Settings, Shield, X } from 'lucide-react';
import type { AccountProfile } from '../../shared/types';
import { isAdminAccount, isVoiceBridgeAllowedAccount } from '../../shared/constants';
import { MAP_LOCKED_MESSAGE } from '../../shared/map-access';
import logo from '../assets/logo.png';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';

export type Workspace = 'home' | 'gallery' | 'content' | 'map' | 'voice' | 'admin';
export type QuickPanel = 'changes' | 'session' | 'profile' | 'help' | 'notices';

interface Props {
  isMac: boolean;
  maximized: boolean;
  workspace: Workspace;
  account: AccountProfile | null;
  hasMap: boolean;
  mapLocked: boolean;
  navigate: (page: Workspace) => void;
  showSettings: () => void;
  showAccount: () => void;
  showHelp: () => void;
  toggleMaximize: () => void;
}

// Use an integer grid for the three world destinations, keeping system actions in the OS style.
function WorldGlyph({ name }: { name: 'map' | 'packs' | 'photos' }) {
  return (
    <svg className="world-glyph" viewBox="0 0 18 18" fill="currentColor" shapeRendering="crispEdges" aria-hidden="true">
      {name === 'map' && <>
        <path d="M0 3h3V2h3V1h1v13H5v1H2v1H0zM12 3h2V2h2V1h2v13h-2v1h-2v1h-2z"/>
        <path opacity=".68" d="M7 1h1v1h2v1h2v13h-2v-1H8v-1H7z"/>
        <path fill="#182f41" d="M2 11h1V9h2v2H4v1H2zM6 8h2v1H6zM9 9h2v1H9zM12 6h3v2h-3z"/>
      </>}
      {name === 'packs' && <>
        <path d="M1 4h2V3h2V2h3V1h2v1h3v1h2v1h2v1h-2v1h-2v1h-3v1H8V7H5V6H3V5H1z"/>
        <path opacity=".83" d="M1 6h1v1h2v1h3v1h1v8H6v-1H4v-1H2v-1H1z"/>
        <path opacity=".56" d="M10 9h1V8h3V7h2V6h1v8h-1v1h-2v1h-2v1h-2z"/>
        <path d="M1 6h1v1h2v1h3v1h1v3H7v-1H5v1H4v-2H1zM10 9h1V8h3V7h2V6h1v3h-1v1h-1v2h-2v-1h-1v1h-2z"/>
      </>}
      {name === 'photos' && <>
        <path fillRule="evenodd" d="M1 2h16v14H1zM3 4v10h12V4z"/>
        <path d="M3 12h1v-2h2V8h2v2h2v2h2v2H3zM11 5h2v2h-2z"/>
        <path opacity=".6" d="M9 12h2v-2h2V9h1v2h1v3H9z"/>
      </>}
    </svg>
  );
}

export function LauncherHeader({
  isMac, maximized, workspace, account, hasMap, mapLocked, navigate, showSettings, showAccount, showHelp, toggleMaximize,
}: Props) {
  const admin = isAdminAccount(account);
  const canUseVoice = isVoiceBridgeAllowedAccount(account);
  return (
    <header className="topbar drag-region" data-mac={isMac} data-home={workspace === 'home'}>
      <nav aria-label="Основная навигация" className="main-links">
        <button className="home-link" aria-current={workspace === 'home' ? 'page' : undefined}
          type="button" onClick={() => navigate('home')}>
          <img src={logo} alt="" draggable={false} width="32" height="32" />
          Главная
        </button>
        {hasMap && <button type="button" disabled={mapLocked} title={mapLocked ? MAP_LOCKED_MESSAGE : undefined}
          aria-current={workspace === 'map' ? 'page' : undefined} onClick={() => navigate('map')}>
          <WorldGlyph name="map"/>Карта мира
        </button>}
        <button type="button" aria-current={workspace === 'content' ? 'page' : undefined} onClick={() => navigate('content')}>
          <WorldGlyph name="packs"/>Шейдеры и текстуры
        </button>
        <button type="button" aria-current={workspace === 'gallery' ? 'page' : undefined} onClick={() => navigate('gallery')} title="Галерея скриншотов">
          <WorldGlyph name="photos"/>Галерея
        </button>
      </nav>
      <div className="drag-space" aria-hidden="true" />
      <div className="tools" data-extra={admin && canUseVoice}>
        {canUseVoice && <button type="button" onClick={() => navigate('voice')}
          aria-current={workspace === 'voice' ? 'page' : undefined} aria-label="Голосовой чат" title="Голосовой чат"><Headphones/></button>}
        {admin && <button type="button" onClick={() => navigate('admin')}
          aria-current={workspace === 'admin' ? 'page' : undefined} aria-label="Админ-панель" title="Админ-панель"><Shield/></button>}
        <button type="button" onClick={showHelp} aria-haspopup="dialog" aria-label="Помощь" title="Помощь, журнал и обновления"><CircleHelp/></button>
        <button type="button" onClick={showSettings} aria-haspopup="dialog" aria-label="Настройки" title="Настройки"><Settings/></button>
        <span className="divider" />
        <button type="button" className="account-link" onClick={showAccount} aria-haspopup="dialog"
          title={account ? 'Профиль и скин · ' + account.username : 'Войти в аккаунт'}
          aria-label={account ? 'Профиль ' + account.username : 'Войти в аккаунт'}>
          {account ? <>
            <PlayerHeadAvatar name={account.username} size={30} skin={account.skinDataUrl}/>
            <span className="account-name">{account.username}</span>
            <ChevronDown size={15}/>
          </> : <><LogIn size={16}/>Войти</>}
        </button>
      </div>
      {!isMac && <div className="window-buttons">
        <button type="button" onClick={() => window.sredizemye.windowMinimize().catch(() => {})} aria-label="Свернуть"><Minus/></button>
        <button type="button" onClick={toggleMaximize} aria-label={maximized ? 'Восстановить размер окна' : 'Развернуть окно'}>
          {maximized ? <Minimize2/> : <Maximize2/>}
        </button>
        <button type="button" aria-label="Закрыть" onClick={() => window.sredizemye.windowClose().catch(() => {})}><X/></button>
      </div>}
    </header>
  );
}

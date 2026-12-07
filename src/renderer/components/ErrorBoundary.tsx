import React from 'react';
import { AlertTriangle, FileArchive, RefreshCw, X } from 'lucide-react';

interface Props {
  children: React.ReactNode;
  scope?: 'app' | 'panel';
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  errorMessage: string;
  exporting: boolean;
  exportNotice: string | null;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = {
    hasError: false,
    errorMessage: '',
    exporting: false,
    exportNotice: null,
  };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error || 'Неизвестная ошибка интерфейса'),
    };
  }

  componentDidCatch(error: unknown) {
    // Surface in DevTools console without crashing again
    // eslint-disable-next-line no-console
    console.error('[ErrorBoundary]', error);
  }

  private handleReload = () => {
    if (this.props.scope === 'panel') {
      this.setState({ hasError: false, errorMessage: '', exportNotice: null });
      this.props.onReset?.();
      return;
    }
    window.location.reload();
  };

  private handleExportDiagnostics = async () => {
    const api = typeof window !== 'undefined' ? window.sredizemye : undefined;
    if (!api?.exportDiagnostics || this.state.exporting) return;
    this.setState({ exporting: true, exportNotice: null });
    try {
      const res = await api.exportDiagnostics();
      this.setState({
        exportNotice: res.ok
          ? 'Архив диагностики сохранён'
          : res.error || 'Не удалось сохранить архив диагностики',
      });
    } catch (err) {
      this.setState({
        exportNotice: err instanceof Error ? err.message : 'Ошибка экспорта диагностики',
      });
    } finally {
      this.setState({ exporting: false });
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isPanel = this.props.scope === 'panel';

    return (
      <div
        className={
          isPanel
            ? 'flex-1 flex flex-col items-center justify-center bg-[#0d100f] p-6 text-center'
            : 'h-screen w-screen flex flex-col bg-[#0d100f] text-[#eef1ef]'
        }
      >
        {!isPanel && (
          <header className="drag-region h-9 bg-[#0c0f0e] border-b border-white/[0.06] flex items-center justify-between px-3 shrink-0">
            <span className="font-bold text-xs text-zinc-200">Средиземье</span>
            <button
              type="button"
              onClick={() => window.sredizemye?.windowClose()}
              aria-label="Закрыть"
              className="no-drag p-1.5 text-zinc-300 hover:text-white hover:bg-red-800/80 transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </header>
        )}

        <div className="flex-1 flex items-center justify-center p-6">
          <div className="mc-panel max-w-md w-full p-6 space-y-4 text-left">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 bg-red-950/70 border border-red-700/60 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-red-400" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-white">
                  {isPanel ? 'Ошибка в разделе интерфейса' : 'Сбой интерфейса лаунчера'}
                </h2>
                <p className="text-xs text-zinc-400 mt-1 break-words font-mono">
                  {this.state.errorMessage || 'Непредвиденная ошибка рендера'}
                </p>
              </div>
            </div>

            {this.state.exportNotice && (
              <div className="text-xs text-zinc-200 bg-white/[0.04] border-l-2 border-[#64bd86] px-3 py-2">
                {this.state.exportNotice}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleReload}
                className="mc-btn-play px-4 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {isPanel ? 'Вернуться назад' : 'Перезагрузить интерфейс'}
              </button>
              <button
                type="button"
                disabled={this.state.exporting}
                onClick={this.handleExportDiagnostics}
                className="mc-btn-matte px-3.5 py-2 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5"
              >
                <FileArchive className="w-3.5 h-3.5 text-zinc-300" />
                {this.state.exporting ? 'Сохранение…' : 'Диагностика ZIP'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}

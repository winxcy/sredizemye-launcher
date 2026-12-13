import React from 'react';
import type { DiagTimelinePoint } from '../../shared/types';

function value(n?: number) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : '—';
}

export function SessionTiming({ points }: { points?: DiagTimelinePoint[] }) {
  const rows = Array.isArray(points) ? points.slice(-20).filter(p => p && Number.isFinite(p.tsMs)).reverse() : [];
  return (
    <section className="min-w-0 space-y-1.5 text-[11px]">
      <div className="font-bold text-zinc-200">Игра и сервер по минутам</div>
      {rows.length > 0 && (
        <div className="max-h-40 overflow-auto border border-white/10 bg-black/20">
          <table className="w-full text-right tabular-nums text-zinc-200 whitespace-nowrap">
            <thead className="sticky top-0 bg-[#202723] text-zinc-400">
              <tr>{['Время', 'FPS', '1% low', 'Heap МБ', 'GC мс', 'Пинг мс', 'TPS', 'MSPT'].map(label => (
                <th className="px-2 py-1.5 font-medium" key={label}>{label}</th>
              ))}</tr>
            </thead>
            <tbody>
              {rows.map((p, i) => (
                <tr key={i} className="border-t border-white/5 hover:bg-white/5">
                  <td className="px-2 py-1 text-zinc-400">{new Date(p.tsMs).toLocaleTimeString('ru-RU')}{p.partial && '*'}</td>
                  {[p.avgFps, p.onePercentLowFps, p.heapUsedMb, p.gcPauseMs, p.pingMs].map((n, k) => (
                    <td key={k} className="px-2">{value(n)}</td>
                  ))}
                  <td className="px-2">{value(p.serverTps)}</td>
                  <td className={`px-2 ${(p.serverMspt ?? 0) > 50 ? 'text-amber-300' : ''}`}>{value(p.serverMspt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-zinc-400">
        {rows.length === 0 ? 'Пока нет замеров в игре.' : 'Прочерк означает отсутствие замера.'}
        {rows.some(p => p.partial) && ' * Минута ещё идёт.'}
        {rows.length > 0 && !rows.some(p => Number.isFinite(p.serverTps)) && ' Данные тиков сервера недоступны.'}
      </p>
    </section>
  );
}

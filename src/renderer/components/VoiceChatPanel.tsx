import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Headphones,
  LogOut,
  Mic,
  MicOff,
  RefreshCw,
  Users,
  Volume2,
  AlertTriangle,
} from 'lucide-react';
import type { VoiceBridgeState } from '../../shared/types';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';

interface Props {
  voiceState: VoiceBridgeState;
  onBack: () => void;
}

const TARGET_RATE = 48000;
const FRAME_SAMPLES = 960;

export const VoiceChatPanel: React.FC<Props> = ({ voiceState, onBack }) => {
  const [micMuted, setMicMuted] = useState(false);
  const [micSpeaking, setMicSpeaking] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [speakerTimers, setSpeakerTimers] = useState<Record<string, boolean>>({});
  const speakerLastSeenRef = useRef<Map<string, number>>(new Map());
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [requestedGroupId, setRequestedGroupId] = useState<string | null>(null);

  const micMutedRef = useRef(micMuted);
  micMutedRef.current = micMuted;

  const playbackCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeMapRef = useRef<Map<string, number>>(new Map());
  const micCleanupRef = useRef<(() => void) | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);

  // Connect on mount, disconnect cleanly on unmount
  useEffect(() => {
    window.sredizemye.voiceConnect();
    return () => {
      micCleanupRef.current?.();
      micCleanupRef.current = null;
      window.sredizemye.voiceDisconnect();
      playbackCtxRef.current?.close().catch(() => {});
      playbackCtxRef.current = null;
      nextPlayTimeMapRef.current.clear();
    };
  }, []);

  // Subscribe to incoming PCM audio from server group members
  useEffect(() => {
    const off = window.sredizemye.onVoiceAudio((senderUuid, pcmBytes) => {
      const normUuid = senderUuid.toLowerCase();
      const nowMs = Date.now();
      const wasActive = speakerLastSeenRef.current.has(normUuid);
      speakerLastSeenRef.current.set(normUuid, nowMs);
      if (!wasActive) {
        setSpeakerTimers((prev) => (prev[normUuid] ? prev : { ...prev, [normUuid]: true }));
      }

      let ctx = playbackCtxRef.current;
      if (!ctx || ctx.state === 'closed') {
        ctx = new AudioContext({ sampleRate: TARGET_RATE });
        playbackCtxRef.current = ctx;
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const sampleCount = Math.floor(pcmBytes.byteLength / 2);
      if (sampleCount <= 0) return;

      const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
      const audioBuf = ctx.createBuffer(1, sampleCount, TARGET_RATE);
      const ch = audioBuf.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        ch[i] = view.getInt16(i * 2, true) / 32768;
      }

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(ctx.destination);

      const now = ctx.currentTime;
      const prevTime = nextPlayTimeMapRef.current.get(normUuid) ?? 0;
      if (prevTime - now >= 0.35) {
        // Bound real-time voice latency: drop excess buffered frames instead of overlapping speech
        return;
      }
      const startAt = prevTime > now ? prevTime : now + 0.03;
      src.start(startAt);
      nextPlayTimeMapRef.current.set(normUuid, startAt + audioBuf.duration);
    });
    return off;
  }, []);

  // Expire speaking indicator highlights smoothly without per-packet React re-renders
  useEffect(() => {
    const id = setInterval(() => {
      const lastSeen = speakerLastSeenRef.current;
      if (lastSeen.size === 0) return;
      const now = Date.now();
      let changed = false;
      for (const [k, ts] of lastSeen.entries()) {
        if (now - ts >= 450) {
          lastSeen.delete(k);
          changed = true;
        }
      }
      if (changed) {
        const next: Record<string, boolean> = {};
        for (const k of lastSeen.keys()) {
          next[k] = true;
        }
        setSpeakerTimers(next);
      }
    }, 200);
    return () => clearInterval(id);
  }, []);

  // Sync mute flag to active worklet node
  useEffect(() => {
    if (workletNodeRef.current) {
      workletNodeRef.current.port.postMessage({ muted: micMuted });
    }
    if (micMuted) {
      setMicSpeaking(false);
      window.sredizemye.voiceFlush();
    }
  }, [micMuted]);

  // Clear local join intent if connection drops or server removes the group
  useEffect(() => {
    if (voiceState.status !== 'connected' || voiceState.joinedGroupId === null) {
      setRequestedGroupId((prev) =>
        voiceState.status !== 'connected' ? null : prev === voiceState.joinedGroupId ? prev : null,
      );
    }
  }, [voiceState.status, voiceState.joinedGroupId]);

  // Start / stop microphone capture ONLY after an explicit local join is acknowledged on the active connection
  const isJoined =
    voiceState.status === 'connected' &&
    requestedGroupId !== null &&
    voiceState.joinedGroupId === requestedGroupId;

  useEffect(() => {
    if (!isJoined) {
      micCleanupRef.current?.();
      micCleanupRef.current = null;
      workletNodeRef.current = null;
      setMicSpeaking(false);
      setMicError(null);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let micCtx: AudioContext | null = null;

    const releaseResources = () => {
      workletNodeRef.current = null;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        stream = null;
      }
      if (micCtx) {
        micCtx.close().catch(() => {});
        micCtx = null;
      }
      window.sredizemye.voiceFlush();
    };

    const cleanup = () => {
      cancelled = true;
      releaseResources();
    };
    micCleanupRef.current = cleanup;

    (async () => {
      try {
        setMicError(null);
        const granted = await window.sredizemye.voiceRequestMicAccess();
        if (cancelled) return;
        if (!granted) {
          setMicError('Нет доступа к микрофону в настройках системы.');
          return;
        }

        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (cancelled) {
          releaseResources();
          return;
        }

        micCtx = new AudioContext({ sampleRate: TARGET_RATE });
        const source = micCtx.createMediaStreamSource(stream);

        try {
          const workletUrl = new URL('./voice-processor.js', window.location.href).toString();
          await micCtx.audioWorklet.addModule(workletUrl);
          if (cancelled) {
            releaseResources();
            return;
          }

          const node = new AudioWorkletNode(micCtx, 'sredizemye-voice-processor');
          workletNodeRef.current = node;
          node.port.postMessage({ muted: micMutedRef.current });
          node.port.onmessage = (ev) => {
            if (cancelled) return;
            const d = ev.data;
            if (!d) return;
            if (d.type === 'frame' && d.pcmBuffer instanceof ArrayBuffer) {
              setMicSpeaking(true);
              window.sredizemye.voiceSendPcm(new Uint8Array(d.pcmBuffer));
            } else if (d.type === 'flush') {
              setMicSpeaking(false);
              window.sredizemye.voiceFlush();
            }
          };

          const silentGain = micCtx.createGain();
          silentGain.gain.value = 0;
          source.connect(node);
          node.connect(silentGain);
          silentGain.connect(micCtx.destination);
        } catch {
          // Reliable fallback if AudioWorklet is unavailable under file:// origin
          if (cancelled) {
            releaseResources();
            return;
          }
          const proc = micCtx.createScriptProcessor(2048, 1, 1);
          const ring = new Int16Array(FRAME_SAMPLES);
          let ringLen = 0;
          let srcFrac = 0;
          let prevSample = 0;
          let hangover = 0;
          let wasSpeaking = false;
          const actualRate = micCtx.sampleRate;

          const pushSample = (val: number) => {
            const clamped = Math.max(-1, Math.min(1, val));
            ring[ringLen++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
            if (ringLen >= FRAME_SAMPLES) {
              let sumSq = 0;
              for (let i = 0; i < FRAME_SAMPLES; i++) {
                const s = ring[i] / 32768;
                sumSq += s * s;
              }
              const rms = Math.sqrt(sumSq / FRAME_SAMPLES);
              const active = rms >= 0.012;
              if (active) hangover = 13;
              else if (hangover > 0) hangover--;

              if (active || hangover > 0) {
                wasSpeaking = true;
                setMicSpeaking(true);
                const copy = new Int16Array(ring);
                window.sredizemye.voiceSendPcm(
                  new Uint8Array(copy.buffer, copy.byteOffset, copy.byteLength),
                );
              } else if (wasSpeaking) {
                wasSpeaking = false;
                setMicSpeaking(false);
                window.sredizemye.voiceFlush();
              }
              ringLen = 0;
            }
          };

          proc.onaudioprocess = (ev) => {
            if (cancelled) return;
            const input = ev.inputBuffer.getChannelData(0);
            if (!input || input.length === 0) return;
            if (micMutedRef.current) {
              prevSample = input[input.length - 1];
              return;
            }
            if (actualRate === TARGET_RATE) {
              for (let i = 0; i < input.length; i++) pushSample(input[i]);
              prevSample = input[input.length - 1];
              return;
            }
            const step = actualRate / TARGET_RATE;
            while (srcFrac < input.length) {
              const idx = Math.floor(srcFrac);
              const frac = srcFrac - idx;
              const s0 = idx === 0 ? prevSample : input[idx - 1];
              const s1 = input[idx];
              pushSample(s0 + (s1 - s0) * frac);
              srcFrac += step;
            }
            srcFrac -= input.length;
            prevSample = input[input.length - 1];
          };

          const silentGain = micCtx.createGain();
          silentGain.gain.value = 0;
          source.connect(proc);
          proc.connect(silentGain);
          silentGain.connect(micCtx.destination);
        }
      } catch (err) {
        releaseResources();
        if (!cancelled) {
          setMicError(err instanceof Error ? err.message : 'Не удалось включить микрофон');
        }
      }
    })();

    return cleanup;
  }, [isJoined]);

  const handleJoin = async (groupId: string) => {
    setBusyGroupId(groupId);
    setRequestedGroupId(groupId);
    const res = await window.sredizemye.voiceJoinGroup(groupId);
    if (!res.ok) {
      setRequestedGroupId(null);
    }
    setBusyGroupId(null);
  };

  const handleLeave = async () => {
    setRequestedGroupId(null);
    await window.sredizemye.voiceLeaveGroup();
  };

  const activeGroup = voiceState.groups.find((g) => g.id === voiceState.joinedGroupId) ?? null;

  return (
    <div className="workspace-panel flex-1 flex flex-col min-h-0">
      {/* Top Toolbar */}
      <div className="workspace-toolbar px-4 border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Назад
          </button>
          <Headphones className="w-4 h-4 text-[#64bd86] shrink-0" />
          <span className="text-sm font-bold text-white truncate">Голосовой чат</span>
          <span
            className={`text-[11px] px-2 py-0.5 border shrink-0 ${
              voiceState.status === 'connected'
                ? 'text-[#64bd86] bg-[#2f7d4e]/20 border-[#64bd86]/35'
                : voiceState.status === 'connecting'
                  ? 'text-amber-300 bg-amber-950/40 border-amber-500/35'
                  : 'text-zinc-300 bg-white/[0.05] border-white/[0.1]'
            }`}
          >
            {voiceState.status === 'connected'
              ? 'Подключено'
              : voiceState.status === 'connecting'
                ? 'Подключение…'
                : voiceState.status === 'error'
                  ? 'Ошибка'
                  : 'Отключено'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => window.sredizemye.voiceConnect()}
          className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5"
          disabled={voiceState.status === 'connecting'}
          title="Переподключиться и обновить список групп"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${voiceState.status === 'connecting' ? 'animate-spin' : ''}`} />
          {voiceState.status === 'connected' ? 'Обновить' : voiceState.status === 'connecting' ? 'Подключение…' : 'Подключиться'}
        </button>
      </div>

      {/* Main Content: Group List */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-2xl mx-auto space-y-4">
          {voiceState.error && (
            <div className="bg-[#1d1510] border-l-2 border-amber-400 px-4 py-3 text-xs text-amber-100 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>{voiceState.error}</span>
              </div>
              <button
                type="button"
                onClick={() => window.sredizemye.voiceConnect()}
                className="text-xs font-semibold text-[#64bd86] hover:text-[#89d6a7] underline shrink-0"
              >
                Повторить
              </button>
            </div>
          )}

          {micError && (
            <div className="bg-[#1d1510] border-l-2 border-red-400 px-4 py-2.5 text-xs text-red-100 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{micError}</span>
            </div>
          )}

          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-[#64bd86]" />
              Группы на сервере
            </h2>
            <span className="text-xs text-zinc-400">
              {voiceState.status === 'connected' && voiceState.groups.length > 0 && `Активных групп: ${voiceState.groups.length}`}
            </span>
          </div>

          {voiceState.status === 'connecting' && voiceState.groups.length === 0 ? (
            <div className="bg-[#162536] rounded-lg border border-white/[0.08] p-8 text-center text-xs text-zinc-400">
              Подключение к серверу и проверка Ely.by…
            </div>
          ) : voiceState.status !== 'connected' ? (
            <div className="bg-[#162536] rounded-lg border border-white/[0.08] p-8 text-center text-sm text-zinc-300">
              Подключитесь к голосовому чату, чтобы увидеть доступные группы.
            </div>
          ) : voiceState.groups.length === 0 ? (
            <div className="bg-[#162536] rounded-lg border border-white/[0.08] p-8 text-center space-y-1.5">
              <div className="text-sm font-semibold text-zinc-200">Сейчас на сервере нет активных групп</div>
              <div className="text-xs text-zinc-400">
                Как только ребята создадут группу в Simple Voice Chat, она сразу появится здесь.
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {voiceState.groups.map((grp) => {
                const joinedHere = voiceState.joinedGroupId === grp.id;
                return (
                  <div
                    key={grp.id}
                    className={`bg-[#111514] border p-4 transition ${
                      joinedHere ? 'border-[#64bd86]/60 bg-[#131b17]' : 'border-white/[0.08]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-white truncate">{grp.name}</span>
                          {joinedHere && (
                            <span className="text-[11px] font-semibold text-[#64bd86] bg-[#2f7d4e]/25 px-2 py-0.5">
                              В группе
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-zinc-400 mt-0.5">
                          {grp.members.length === 0
                            ? 'В группе пока никого нет'
                            : `Участников в игре: ${grp.members.length}`}
                        </div>
                      </div>

                      {joinedHere ? (
                        <button
                          type="button"
                          onClick={handleLeave}
                          className="mc-btn-matte px-3.5 py-1.5 text-xs font-semibold text-red-300 hover:text-red-200 flex items-center gap-1.5 shrink-0"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          Выйти
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyGroupId === grp.id || voiceState.status !== 'connected'}
                          onClick={() => handleJoin(grp.id)}
                          className="mc-btn-play px-4 py-1.5 text-xs font-bold text-white shrink-0 disabled:opacity-50"
                        >
                          {busyGroupId === grp.id ? 'Вход…' : 'Войти'}
                        </button>
                      )}
                    </div>

                    {grp.members.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-white/[0.06] flex flex-wrap gap-2">
                        {grp.members.map((m) => {
                          const speaking = Boolean(speakerTimers[m.uuid.toLowerCase()]);
                          return (
                            <div
                              key={m.uuid}
                              className={`inline-flex items-center gap-2 px-2.5 py-1 border text-xs transition ${
                                speaking
                                  ? 'border-[#64bd86] bg-[#2f7d4e]/25 text-white'
                                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-200'
                              }`}
                            >
                              <PlayerHeadAvatar name={m.name} size={18} />
                              <span>{m.name}</span>
                              {speaking && <Volume2 className="w-3 h-3 text-[#64bd86]" />}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Controls whenever local join is active (never hidden even if group list updates) */}
      {(isJoined || activeGroup) && (
        <footer className="bg-[#111514] border-t border-white/[0.08] px-6 py-3.5 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 transition ${
                micMuted
                  ? 'bg-red-400'
                  : micSpeaking
                    ? 'bg-[#64bd86] shadow-[0_0_10px_rgba(100,189,134,0.9)]'
                    : 'bg-zinc-500'
              }`}
            />
            <div className="min-w-0">
              <div className="text-xs font-bold text-white truncate">
                {activeGroup?.name ?? 'Голосовая группа'}
              </div>
              <div className="text-[11px] text-zinc-400">
                {micMuted ? 'Микрофон выключен' : micSpeaking ? 'Вы говорите…' : 'Вы в группе (можно говорить)'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMicMuted((m) => !m)}
              className={`px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 border transition ${
                micMuted
                  ? 'bg-red-950/60 border-red-500/50 text-red-200 hover:bg-red-950/80'
                  : 'mc-btn-matte text-zinc-100 border-white/[0.1]'
              }`}
            >
              {micMuted ? <MicOff className="w-3.5 h-3.5 text-red-300" /> : <Mic className="w-3.5 h-3.5 text-[#64bd86]" />}
              {micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
            </button>
            <button
              type="button"
              onClick={handleLeave}
              className="mc-btn-matte px-3.5 py-2 text-xs font-semibold text-red-300 hover:text-red-200 flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Выйти
            </button>
          </div>
        </footer>
      )}
    </div>
  );
};

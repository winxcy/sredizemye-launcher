import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, Trophy, Upload, Users, X } from 'lucide-react';
import type { RunBoard, RunStanding } from '../../shared/types';
import { points } from './feedback';

const medals = ['#ffda76', '#d0ebff', '#efa67a'];

export function standings(entries: RunStanding[], daily: boolean, friends: boolean) {
  const rows = entries.filter(r => r.daily === daily && (!friends || r.friend || r.self))
    .sort((a, b) => b.score - a.score || b.metres - a.metres);
  let rank = 0;
  return rows.map((row, i) => {
    if (!i || rows[i - 1].score !== row.score || rows[i - 1].metres !== row.metres) rank = i + 1;
    return { ...row, rank };
  });
}

export function searchStandings(rows: ReturnType<typeof standings>, query: string) {
  const term = query.trim().toLowerCase();
  return term ? rows.filter(row => row.name.toLowerCase().includes(term)) : rows;
}

interface Props {
  player?: string;
  day?: string;
  replay?: string;
  score: number;
  over: boolean;
}

export function Standings({ day, player, replay, score, over }: Props) {
  const [daily, setDaily] = useState(!!day);
  const [query, setQuery] = useState('');
  const [friends, setFriends] = useState(false);
  const [board, setBoard] = useState<Extract<RunBoard, { day: string }>>();
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const own = useRef<HTMLLIElement>(null);
  const revealOwn = useRef(false);
  const list = useRef<HTMLOListElement>(null);
  const request = useRef(0);
  const fetchBoard = async (publish = false) => {
    const id = ++request.current;
    setLoading(true);
    setError('');
    let result: RunBoard;
    try {
      result = await window.sredizemye.runnerBoard(publish ? replay : undefined);
    } catch {
      result = { error: 'Нет связи с сервером.' };
    }
    if (id !== request.current) return;
    setLoading(false);
    if ('error' in result) return setError(result.error);
    setBoard(result);
    if (!result.hasFriends) setFriends(false);
    if (publish) {
      revealOwn.current = true;
      setQuery('');
      setSubmitted(true);
      setDaily(!!day);
      setFriends(false);
    }
  };
  useEffect(() => {
    void fetchBoard();
    return () => { request.current++; };
  }, []);
  const entries = board?.entries ?? [];
  const rows = useMemo(() => standings(board?.entries ?? [], daily, friends), [board, daily, friends]);
  const visible = searchStandings(rows, query);
  const self = rows.find(r => r.self);
  const next = self && rows[self.rank - 2];
  const best = entries.find(r => r.self && r.daily === !!day);
  const expired = day && board && day !== board.day;
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    if (revealOwn.current) {
      own.current?.scrollIntoView({ block: 'center' });
      revealOwn.current = false;
    }
  }, [daily, friends, board, query]);

  return <section className="run-board" aria-label="Рейтинг забегов">
    <header>
      <Trophy size={21} color="#ffda76"/><h3>Рейтинг забегов</h3>
      <button type="button" title="Только друзья и я" aria-label="Только друзья и я" aria-pressed={friends}
        onClick={() => setFriends(!friends)}><Users size={17}/>Друзья</button>
      <button type="button" aria-label="Обновить рейтинг" title="Обновить рейтинг" disabled={loading} aria-busy={loading}
        onClick={() => void fetchBoard()}><RefreshCw size={16}/></button>
    </header>
    <div className="run-tabs">
      <button type="button" aria-pressed={!daily} onClick={() => setDaily(false)}>Без финиша</button>
      <button type="button" aria-pressed={daily} onClick={() => setDaily(true)}>Забег дня</button>
    </div>
    {board && <div className="run-find">
      <Search size={16}/>
      <input value={query} aria-label="Поиск игрока" placeholder="Найти друга или себя" maxLength={32}
        autoComplete="off" spellCheck={false} onChange={event => setQuery(event.target.value)}/>
      {query && <button type="button" aria-label="Очистить поиск" onClick={() => setQuery('')}><X size={14}/></button>}
    </div>}
    <ol ref={list} aria-label={daily ? 'Забег дня' : 'Без финиша'}>
      {visible.map((row, i) => <li key={i} data-self={row.self} ref={row.self ? own : undefined}>
        <b style={{ color: medals[row.rank - 1] }}>#{row.rank}</b>
        <strong title={row.name}>{row.name}</strong>
        {row.self ? <small>Ты</small> : row.friend && <Users size={14}/>}
        <span>{daily ? '★'.repeat(row.stars) : points(row.metres) + ' м'}</span>
        <b>{points(row.score)}</b>
      </li>)}
      {!visible.length && <li className="run-empty">
        {loading ? 'Загружаем результаты…' : error || (query.trim() ? 'Среди друзей и своих результатов совпадений нет.' : friends
          ? board?.hasFriends ? 'У друзей пока нет результатов.' : 'Войди на сервер с TAB, чтобы загрузить список друзей.'
          : daily ? 'Кто первым пройдёт сегодняшние 400 м?' : 'Пока нет результатов. Займи первое место!')}
      </li>}
    </ol>
    {self && <button type="button" className="run-self" onClick={() => {
      if (query) { revealOwn.current = true; setQuery(''); }
      else own.current?.scrollIntoView({ block: 'center' });
    }}>
      <b>Твоё место · #{self.rank}</b>
      <span>{next ? 'До #' + next.rank + ' ещё ' + points(next.score - self.score + 1) + ' оч.' : points(self.score) + ' оч.'}</span>
    </button>}
    <footer role="status">
      {error && visible.length > 0 && <span>{error}</span>}
      {!player ? 'Войди в Ely.by, чтобы публиковать результаты.'
        : expired ? 'Трасса дня уже сменилась.'
        : !over ? 'После забега можно опубликовать свой рекорд.'
        : day && !replay ? 'Для рейтинга дня дойди до финиша.'
        : submitted && best ? 'Результат принят. В таблице твой лучший забег.'
        : submitted ? 'Результат за пределами топ-512.'
        : best && best.score > score ? 'В рейтинге уже есть результат лучше.'
        : replay ? <button type="button" disabled={loading} className="run-publish"
            onClick={() => void fetchBoard(true)} title="Сервер проверит движения и покажет ник и лучший результат">
            <Upload size={16}/> {loading ? 'Проверяем…' : 'Опубликовать · ' + player}
          </button> : 'Слишком длинный забег для публикации.'}
    </footer>
  </section>;
}

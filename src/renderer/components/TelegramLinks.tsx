import { ArrowUpRight } from 'lucide-react';

const contacts = [
  { username: 'winxcy', label: '@winxcy' },
  { username: 't0nuki', label: '@t0nuki' },
  { username: 'belopoli', label: 'Канал Средиземья' },
];

export function TelegramLinks({ onError }: { onError: (message: string) => void }) {
  return (
    <nav className="telegram-links" aria-label="Средиземье в Telegram">
      <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21">
        <circle cx="12" cy="12" r="12" fill="#45b5ee"/>
        <path fill="white" d="M5 11.4 18.2 6c.7-.3 1.1.1 1 .9l-2.1 10.7c-.1.7-.6.9-1.2.5l-5.1-3.8 5.2-5c.3-.3.1-.5-.2-.3l-6.7 4.3-4.1-1.2c-.5-.1-.5-.5 0-.7Z"/>
      </svg>
      {contacts.map(({ username, label }) => (
        <a key={username} href={`https://t.me/${username}`} title={`Telegram · @${username}`}
          onClick={event => {
            event.preventDefault();
            window.sredizemye.openExternal(event.currentTarget.href).catch(() => onError('Не удалось открыть Telegram'));
          }}>
          {label}
          {username === 'belopoli' && <ArrowUpRight aria-hidden="true" size={15}/>}
        </a>
      ))}
    </nav>
  );
}

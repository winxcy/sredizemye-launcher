// Mojang's logging configuration emits one Log4j event across several lines.
// Recognize only its known wrappers, never parse XML or buffer a whole event.
// Keep the message, level, logger and thread together so warnings are searchable.
export function gameOutputFormatter() {
  let prefix = '';
  return (line: string): string => {
    const trimmed = line.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('<log4j:Event ') && trimmed.endsWith('>')) {
      const level = /\blevel="(INFO|DEBUG|TRACE|WARN|ERROR|FATAL)"/.exec(trimmed)?.[1];
      const logger = /\blogger="([^"]{1,256})"/.exec(trimmed)?.[1];
      const thread = /\bthread="([^"]{1,128})"/.exec(trimmed)?.[1] ?? 'Minecraft';
      prefix = level && logger ? `[${thread}/${level}] [${logger}] ` : '';
      return prefix ? '' : line;
    }
    if (!prefix) return line;
    if (trimmed === '</log4j:Event>') {
      prefix = '';
      return '';
    }
    const message = line
      .replace(/^\s*<log4j:(?:Message|Throwable)><!\[CDATA\[/, '')
      .replace(/\]\]><\/log4j:(?:Message|Throwable)>\s*$/, '');
    return message.trim() ? prefix + message : '';
  };
}

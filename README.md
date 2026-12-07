# Лаунчер «СРЕДИЗЕМЬЕ»

Фирменный кроссплатформенный Minecraft-лаунчер (**Windows x64** + **macOS Apple Silicon ARM64**) для сервера **СРЕДИЗЕМЬЕ** (`89.248.236.145:27100`) без отдельного VPS (0 ₽ на инфраструктуру, GitHub Pages + Modrinth CDN).

### Что умеет из коробки
- **Полная автосинхронизация сборок и версий:** при любом изменении в `pack/pack.yaml` (моды, конфиги, версия Minecraft, лоадер `NeoForge / Fabric / Forge / Vanilla`, версия Java, IP сервера, новости или новый сезон) у всех игроков всё обновляется автоматически при нажатии **«Играть»** (фоновая проверка каждые 3 минуты).
- **Ely.by авторизация (`online-mode=true`) + 3D-скины:** прямой вход Yggdrasil с поддержкой **2FA**, шифрованное хранение токена (`Keychain` / `Windows DPAPI`), 3D-превью скина (`skinview3d`, с автопаузой при запущенной игре и встроенной мини-игрой «Блок-Экспресс» по двойному клику), автоматический `-javaagent:authlib-injector-1.2.8.jar=ely.by` + кэшированные метаданные.
- **Удобства игрока:** встроенная 3D-карта **BlueMap**, браузер шейдеров и ресурспаков с **Modrinth** (проверка SHA-512), динамические фоны по времени суток (`dawn`/`day`/`sunset`/`night`), 1-клик пресеты графики («Слабый ПК» / «Баланс» / «Шейдеры»), быстрый вход сразу на сервер (`--quickPlayMultiplayer`), сворачивание в системный трей во время игры, галерея скриншотов и умное 1-клик исправление при вылете игры.
- **Панель администратора (`winxcy`):** защищённый Ed25519 + ECDH P-256 + AES-256-GCM мост (`/_admin`), управление сервером и игроками, сверка модов с Modrinth и публикация изменений прямо в GitHub.
- **Устойчивость для Китая (Шэньчжэнь) и России (Москва):** автоматический failover на **BMCLAPI** и **Tsinghua TUNA** для Minecraft/NeoForge/Java, докачка крупных файлов (`Range`), прямая загрузка всех **35 модов** с `cdn.modrinth.com`, защита от HTML-заглушек провайдеров и честный **offline-first** запуск из кэша.
- **Безопасность и надёжность:** строгий `app://` протокол и CSP в продакшене, подпись каналов и релизов лаунчера **Ed25519** (fail-closed), защита от отката `sequence`, закреплённые SHA-1 для Mojang `version.json` и установщика NeoForge, транзакционный журнал обновлений `journal.json`, сохранность `options.txt`, Xaero's Map, Voice Chat и миров, карантин сторонних модов в `mods-disabled/`.

---

## 1. Быстрый локальный запуск (на Mac)

```bash
cd /Users/winxcy/Downloads/Server/launcher
npm run dev
```

В режиме разработки лаунчер автоматически подхватывает локально собранный `dist-pack/` (из `npm run publish-pack`) — можно сразу открыть окно, войти через Ely.by, увидеть живой статус `89.248.236.145:27100`, 3D-скин и запустить игру.

Основные команды:
```bash
npm test                 # юнит-тесты (Vitest)
npm run build            # typecheck + main + preload + renderer
npm run dist:mac         # сборка release/Sredizemye-Launcher-<ver>-mac-arm64.dmg
npm run dist:win         # сборка release/Sredizemye-Launcher-<ver>-win-x64.exe
npm run publish-pack     # сборка, валидация и Ed25519-подпись dist-pack/
```

Для сухой проверки публикации без изменения `pack/` и `dist-pack/`:
```bash
npm run publish-pack -- --dry-run-lock --no-bump --out-dir /tmp/srz-pack-check
```

---

## 2. Как менять моды, версии Minecraft / лоадера / Java всем сразу

Всё управление для админа сведено к **одному файлу** `pack/pack.yaml`, каталогам `pack/managed/`, `pack/seed-once/` и папке `../client-mods/`:

1. **Добавить / обновить / удалить моды:**
   - Обнови `.jar` файлы в `/Users/winxcy/Downloads/Server/client-mods/` (или опубликуй через вкладку «Админ» в лаунчере).
2. **Поменять версию Minecraft, NeoForge / Fabric / Forge, Java, IP, новость или добавить новый сезон:**
   - Отредактируй [pack/pack.yaml](pack/pack.yaml):
     - При смене `server.host` / `server.port` скрипт `publish-pack.ts` автоматически подставит новый адрес вместо `{{SERVER_ADDRESS}}` в кнопку входа в `pack/managed/config/fancymenu/customization/title_screen_layout.txt`.
     - В рамках **текущего мира** (например, обновили моды или NeoForge `21.1.268 → 21.1.275`): оставь тот же `instanceId`, увеличь `version` (`1.0.12`).
     - При **переезде на новый сезон** (например, MC `1.21.4` + `fabric`): задай новый `instanceId` (например, `sredizemye-s2-1.21.4`) и пропиши `copyUserPrefsFrom: sredizemye-s1-1.21.1` — лаунчер создаст чистую папку под новый сезон и перенесёт игрокам `options.txt`, Xaero's Map и настройки микрофона Voice Chat.
     - Чтобы держать **несколько сборок одновременно**, добавь второй элемент в `profiles:` — переключатель появится в левой панели автоматически.
3. **Выпустить обновление:**
   ```bash
   npm run publish-pack
   git add pack/ && git commit -m "chore(pack): release v1.0.12" && git push
   ```
   - `npm run publish-pack` проверит моды по Modrinth API (сохраняя кастомные GitHub Release URL из `mods-lock.json`), закрепит SHA-1 Mojang / NeoForge / Java (fail-closed), проверит манифест через `validatePackManifest`, подпишет `channels/stable.json` ключом Ed25519 и проверит подпись.
   - После `git push` workflow `.github/workflows/pack-release.yml` вычислит строго монотонный `sequence` (выше локального и живого на Pages), сохранит предыдущие `manifests/`/`locks/`/`files/` для бесшовного обновления CDN и выкатит статику на `https://winxcy.github.io/sredizemye-launcher/`.

---

## 3. Релиз новой версии лаунчера (GitHub Actions)

Репозиторий настроен на `winxcy/sredizemye-launcher` (GitHub Pages: `https://winxcy.github.io/sredizemye-launcher`, секреты `PACK_SIGNING_PRIVATE_KEY` и `LAUNCHER_SIGNING_PRIVATE_KEY` в Actions Secrets; локальные приватные ключи в `keys/*.private.pem` исключены из Git через `.gitignore`).

Выпуск нового релиза:
1. Обнови `version` в `package.json` (например, `1.1.1`) и закоммить изменения в `main`.
2. Создай тег с описанием изменений и отправь его:
   ```bash
   git tag -a v1.1.1 -m "Описание обновления лаунчера"
   git push origin main --follow-tags
   ```
3. `.github/workflows/launcher-release.yml` соберёт **Windows x64 (`.exe`)** и **macOS ARM64 (`.dmg`)**, подпишет `launcher-latest.json` ключом Ed25519 (с проверкой по `pack/public-keys.json`) и опубликует GitHub Release, после чего `pack-release.yml` отзеркалирует подписанный `launcher/latest.json` на GitHub Pages.

---

## 4. Текущий режим авторизации (План A активен)

Живой сервер InCloudGame (`panel.incloudgame.ru/server/25717f29`) уже работает в режиме **План A**:
- `online-mode=true`, `enforce-secure-profile=false`, `-javaagent:authlib-injector-1.2.8.jar=ely.by` в `unix_args.txt`.
- Устаревшие моды `SimpleLogin` и `SkinRestorer` отключены в `/home/container/mods-disabled/`.
- В `pack/pack.yaml` включён `authMode: "ely-online"` — игроки заходят напрямую через Ely.by без `/register` и `/login`.

---

## 5. Памятка для друзей при первом запуске (unsigned-сборка)

Так как лаунчер собирается для своей компании без платных сертификатов ($300+/год):
- **Windows:** при первом запуске SmartScreen покажет «Windows защитила ваш компьютер» → нажмите **«Подробнее» → «Выполнить в любом случае»**.
- **macOS (Apple Silicon):** перетащите **СРЕДИЗЕМЬЕ** в `Программы`, при первом запуске откройте **Системные настройки → Конфиденциальность и безопасность → Всё равно открыть**.

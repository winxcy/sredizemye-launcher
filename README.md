# Лаунчер «СРЕДИЗЕМЬЕ»

Фирменный кроссплатформенный Minecraft-лаунчер (**Windows x64** + **macOS Apple Silicon ARM64**) для сервера **СРЕДИЗЕМЬЕ** (`89.248.236.145:27100`) без отдельного VPS (0 ₽ на инфраструктуру).

### Что умеет из коробки
- **Полная автосинхронизация сборок и версий:** при любом изменении в `pack/pack.yaml` (моды, конфиги, версия Minecraft, лоадер `NeoForge / Fabric / Forge / Vanilla`, версия Java, IP сервера, новости или новый сезон) у всех 20 друзей всё обновляется автоматически при нажатии **«Играть»** (фоновая проверка каждые 3 минуты).
- **Ely.by авторизация + 3D-скины:** прямой вход Yggdrasil с поддержкой **2FA**, шифрованное хранение токена (`Keychain` / `Windows DPAPI`), 3D-превью скина (`skinview3d`), быстрые кнопки регистрации и смены скина, автоматический `-javaagent:authlib-injector-1.2.8.jar=ely.by` + кэшированные метаданные.
- **Устойчивость для Китая (Шэньчжэнь) и России (Москва):** автоматический failover на **BMCLAPI** и **Tsinghua TUNA** для Minecraft/NeoForge/Java, прямая загрузка всех 25 модов с `cdn.modrinth.com`, защита от HTML-заглушек провайдеров и честный **offline-first** запуск из кэша.
- **Безопасность и надёжность:** подпись каналов и релизов лаунчера **Ed25519** (fail-closed в релизных сборках), защита от отката `sequence`, закреплённые SHA-1 для Mojang `version.json` и установщика NeoForge, транзакционный журнал обновлений `journal.json` (защита от обрыва сети и блокировок Windows Defender), сохранность `options.txt`, микрофона Voice Chat и миров, карантин сторонних модов в `mods-disabled/`.

---

## 1. Быстрый локальный запуск (на твоём Mac)

```bash
cd /Users/winxcy/Downloads/Server/launcher
npm run dev
```

В режиме разработки лаунчер автоматически подхватывает локально собранный `dist-pack/` (из `npm run publish-pack`) — можно сразу открыть окно, войти через Ely.by (или оффлайн), увидеть живой статус `89.248.236.145:27100`, 3D-скин и запустить игру.

Готовый образ для macOS ARM64 собирается командой:
```bash
npm run dist:mac
# Результат: release/Sredizemye-Launcher-1.0.0-mac-arm64.dmg
```

---

## 2. Как менять моды, версии Minecraft / лоадера / Java всем сразу

Всё управление для админа сведено к **одному файлу** `pack/pack.yaml` и папке `../client-mods/`:

1. **Добавить / обновить / удалить моды:**
   - Просто обнови `.jar` файлы в `/Users/winxcy/Downloads/Server/client-mods/`.
2. **Поменять версию Minecraft, NeoForge / Fabric / Forge, Java, IP, новость или добавить новый сезон:**
   - Отредактируй [pack/pack.yaml](pack/pack.yaml):
     - В рамках **текущего мира** (например, обновили моды или NeoForge `21.1.268 → 21.1.275`): оставь тот же `instanceId`, увеличь `version` (`1.0.1`).
     - При **переезде на новый сезон** (например, MC `1.21.4` + `fabric`): задай новый `instanceId` (например, `sredizemye-s2-1.21.4`) и пропиши `copyUserPrefsFrom: sredizemye-s1-1.21.1` — лаунчер сам создаст чистую папку под новый сезон и бережно перенесёт игрокам `options.txt` и настройки микрофона Voice Chat!
     - Чтобы держать **несколько сборок одновременно** (например, «Основной сервер» + «Тест»), просто добавь второй элемент в `profiles:` — переключатель появится в левой панели у всех друзей автоматически.
3. **Выпустить обновление (1 команда):**
   ```bash
   npm run publish-pack
   git add pack/ && git commit -m "Update modpack" && git push
   ```
   - `npm run publish-pack` сам найдёт официальные ссылки Modrinth CDN по SHA-1, обновит `pack/mods-lock.json`, закрепит SHA-1 Mojang / NeoForge / Java (Adoptium + TUNA), подпишет `channels/stable.json` ключом Ed25519 и проверит подпись.
   - После `git push` workflow `.github/workflows/pack-release.yml` за ~30 секунд выкатит обновление на GitHub Pages — у всех 20 друзей оно появится в лаунчере сразу.

---

## 3. Первичная публикация на GitHub (бесплатно, 0 ₽)

1. Создай публичный репозиторий на GitHub (например, `sredizemye-launcher`) и замени `OWNER/sredizemye-launcher` в `pack/pack.yaml` и `src/shared/constants.ts` на свой GitHub-логин.
2. В настройках репозитория **Settings → Pages → Build and deployment** выбери **Source: GitHub Actions**.
3. В **Settings → Secrets and variables → Actions** добавь 2 секрета (сгенерированы командой `npm run gen-keys`, лежат локально в `keys/`, в Git не попадают):
   - `PACK_SIGNING_PRIVATE_KEY` ← всё содержимое `keys/pack.private.pem`
   - `LAUNCHER_SIGNING_PRIVATE_KEY` ← всё содержимое `keys/launcher.private.pem`
   *(Обязательно сохрани резервную копию `keys/*.private.pem` в надёжном месте!)*
4. Сделай первый push и выпусти релиз v1.0.0:
   ```bash
   git remote add origin https://github.com/<OWNER>/sredizemye-launcher.git
   git push -u origin main
   git tag v1.0.0 && git push origin v1.0.0
   ```
   - `.github/workflows/pack-release.yml` опубликует статику модпака на `https://<OWNER>.github.io/sredizemye-launcher/`.
   - `.github/workflows/launcher-release.yml` автоматически соберёт готовый установщик **Windows x64 (`.exe`)** и **macOS ARM64 (`.dmg`)** + подпишет `launcher-latest.json` для автообновлений!

---

## 4. Перевод живого сервера InCloudGame на План A (без `/register`)

`authlib-injector-1.2.8.jar` уже загружен и проверен на вашем сервере (`panel.incloudgame.ru/server/25717f29`). Когда все друзья скачают лаунчер и заведут аккаунт на [ely.by](https://account.ely.by/register):

1. Остановите сервер на InCloudGame и создайте свежий бэкап во вкладке **«Резервные копии»**.
2. Узнайте новые Ely.by UUID трёх уже игравших друзей (видны в их профиле Ely.by или при первом входе) и переименуйте файлы в `world/playerdata/`, `world/advancements/`, `world/stats/`:
   - `t0nuki`: старый offline UUID `d8cbe6e7-6440-365c-a833-a4fd02409919` → новый Ely UUID
   - `poshiw`: старый offline UUID `35a4c4cc-a325-3449-93a8-910f2004ef76` → новый Ely UUID
   - `winxcy`: старый offline UUID `d4a19199-4bd1-3ff9-a40f-c50add86da08` → новый Ely UUID
3. В `server.properties` поменяйте `online-mode=true` (оставив `enforce-secure-profile=false`), уберите из серверных `mods/` моды `SimpleLogin` и `SkinRestorer`.
4. В `pack/pack.yaml` переключите `authMode: "ely-online"` и сделайте `npm run publish-pack && git push` — лаунчер у всех 20 друзей сам переключится на вход без `/register`!

---

## 5. Памятка для друзей при первом запуске (unsigned-сборка)

Так как лаунчер собирается для своей компании без платных сертификатов (\$300+/год):
- **Windows:** при первом запуске SmartScreen покажет «Windows защитила ваш компьютер» → нажмите **«Подробнее» → «Выполнить в любом случае»**.
- **macOS (Apple Silicon):** перетащите **СРЕДИЗЕМЬЕ** в `Программы`, при первом запуске откройте **Системные настройки → Конфиденциальность и безопасность → Всё равно открыть**.

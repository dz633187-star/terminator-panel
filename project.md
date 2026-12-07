# Terminator Panel — Полная документация проекта

**Версия:** `1.4.1`  
**Репозиторий:** https://github.com/dz633187-star/terminator-panel  
**Лицензия:** MIT (`LICENSE`)  
**Платформа клиента:** Windows 10 / 11 (x64)  
**Целевые серверы:** Linux (SSH + Docker / systemd / Nginx / Caddy / Traefik)

---

## 1. Назначение проекта

**Terminator Panel** — автономное нативное десктоп-приложение для Windows, предназначенное для удалённого управления одним или несколькими Linux-серверами по SSH.  
На сам сервер не требуется устанавливать никаких агентов: вся логика работает локально на ПК пользователя и взаимодействует с сервером исключительно по стандартному SSH/SFTP-протоколу.

---

## 2. Архитектура и стек

- **Оконная оболочка (`NativeApp.cs`)**: C# / WinForms + встроенный **Microsoft Edge WebView2** (`Microsoft.Web.WebView2.WinForms.dll`, `Microsoft.Web.WebView2.Core.dll`, `WebView2Loader.dll`).
  - Включает тёмный системный заголовок окна (`DwmSetWindowAttribute`, `DWMWA_USE_IMMERSIVE_DARK_MODE`).
  - Запускает встроенный `node.exe server.js` в скрытом фоновом процессе на свободном локальном порту (`PORT=0`, `127.0.0.1`), читает выбранный порт из `stdout` и открывает интерфейс в `WebView2`.
  - Внешние ссылки (`target="_blank"`) перенаправляются в системный браузер по умолчанию.
  - При закрытии окна завершает дочерний процесс `node.exe`.
- **Локальный бэкенд (`server.js` + `sshManager.js`)**: Node.js + `express` + `ws` + `ssh2`.
  - Мультисессионный SSH-менеджер (`SSHManager`): каждая вкладка устройства в интерфейсе имеет свой `sessionId` (`X-Session-Id`) и собственное независимое соединение `ssh2.Client`.
  - Локальное хранилище данных в `%APPDATA%\terminator-dashboard\data\` (переменная окружения `TERMINATOR_DATA_DIR`):
    - `servers.json` — сохранённые серверы и активный сервер;
    - `passwords.json` — локальная база логинов и паролей сайтов;
    - `settings.json` — настройки темы, акцента, интервала опроса и AI-агента.
- **Фронтенд (`public/index.html`, `public/styles.css`, `public/app.js`)**: чистый HTML/CSS/JS + `@xterm/xterm` и `@xterm/addon-fit` (подключаются локально из `node_modules`).
- **Установщик и деинсталлятор (`Installer.cs`, `Uninstaller.cs`)**:
  - `TerminatorPanel-Setup.exe` — автономный GUI-установщик со встроенным архивом `TerminatorPanel.zip` (включает `Terminator Panel.exe`, `Uninstall.exe`, `node.exe`, `node_modules` и код приложения).
  - Поддерживает выбор папки установки (по умолчанию `%LOCALAPPDATA%\TerminatorPanel`), создание ярлыка на рабочем столе, закрепление на панели задач, импорт `passwords.json` и регистрацию в реестре Windows (`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\TerminatorPanel`).
  - `Uninstall.exe` — безопасный деинсталлятор (удаляет только зарегистрированную папку приложения, ярлыки, запись реестра и опционально `%APPDATA%\terminator-dashboard`).

---

## 3. Структура файлов репозитория

```text
Dashboard/
├── server.js            # Express REST API, WebSocket-сервер (/ws/ssh, /ws/logs), автообновление, AI-агент
├── sshManager.js        # Мультисессионный SSH/SFTP клиент на ssh2, keepalive, потоковые логи и PTY
├── NativeApp.cs         # Нативное окно Windows (WinForms + WebView2 + автозапуск node.exe)
├── Installer.cs         # Автономный GUI-установщик (TerminatorPanel-Setup.exe)
├── Uninstaller.cs       # GUI-деинсталлятор (Uninstall.exe)
├── main.js              # Альтернативная точка входа для Electron (опционально)
├── build-electron.ps1   # Скрипт сборки под Electron (опционально)
├── package.json         # Зависимости и версия приложения (1.4.1)
├── public/
│   ├── index.html       # Разметка всех разделов панели и модальных окон
│   ├── styles.css       # Темы (dark/oled/light), адаптивная шапка, скрытые скроллбары
│   ├── app.js           # Клиентская логика, вкладки устройств, графики SVG, xterm.js, AI-чат
│   └── favicon.ico      # Иконка приложения и установщика
├── README.md            # Краткое описание и инструкция для GitHub
├── project.md           # Полная документация проекта
├── LICENSE              # Лицензия MIT
└── .gitignore           # Исключения (node_modules, .webview2, dist, data/*.json и др.)
```

---

## 4. Функциональные разделы интерфейса

1. **Вкладки устройств (как в браузере)**
   - Верхняя полоса вкладок для переключения между серверами с индикатором подключения (`●`), кнопкой `+` для добавления новой вкладки и `✕` для закрытия.
   - При переключении между вкладками активные SSH-сессии и открытые терминалы каждой вкладки **не закрываются** и продолжают работать в фоне.
   - При обрыве соединения с сервером (keepalive `5s × 2`, события `end`/`close`/`error` или `401 NOT_CONNECTED`) статус и индикатор во вкладке автоматически сбрасываются.

2. **Обзор**
   - Живая телеметрия: загрузка и температура CPU (`°C`), RAM, диск `/`, GPU (NVIDIA `nvidia-smi` и AMD DRM + температура `°C`), сетевой трафик `RX/TX` и мини-графики истории (SVG sparklines с заливкой за 30 замеров).
   - Быстрый список сайтов и контейнеров Docker.

3. **Сайты**
   - Автообнаружение сервисов из конфигов Nginx (`/etc/nginx/sites-enabled/*`, `/etc/nginx/conf.d/*.conf`), Caddyfile (`/etc/caddy/Caddyfile`), меток Traefik, проброшенных портов Docker и слушающих TCP-портов (`ss -tlnp`).
   - Автоматическая проверка протокола (`http://` / `https://`) через `curl`, ручной переключатель `HTTP/HTTPS`, проверка HTTP-кода ответа, фильтрация и поиск.

4. **Docker**
   - Управление контейнерами: `Старт`, `Стоп`, `Рестарт`, `Удалить`, вход в shell (`docker exec`), просмотр логов и **Live-поток логов** (`docker logs -f` через WebSocket `/ws/logs`).
   - Вкладка **Стеки (Compose)**: управление проектами целиком (`Up`, `Рестарт`, `Pull & Update`, `Down`).
   - Вкладка **Образы** и кнопка очистки кэша (`docker system prune -f`).

5. **Пароли**
   - Привязка логинов и паролей к найденным сайтам (или произвольным ресурсам), генератор паролей, заметки, поиск, скрытие/показ и копирование в один клик.

6. **Файлы (SFTP)**
   - Просмотр директорий, быстрые закладки (`~`, `/etc/nginx`, `/etc/caddy`, `/opt`, `/var/log`), создание папок, скачивание, удаление и встроенный текстовый редактор конфигов.

7. **Сервисы (`systemd`)**
   - Список системных служб Linux с фильтрацией (`Все`, `Активные`, `С ошибкой`) и управлением (`Старт`, `Стоп`, `Рестарт`).

8. **SSH Терминал**
   - Интерактивный терминал на базе `xterm.js` с несколькими вкладками для каждого устройства, поддержкой ресайза и кнопками быстрых команд (`htop`, `docker ps`, `df -h`, `free -h`, `nginx -t`).

9. **AI Агент**
   - Чат с подключением к **LM Studio** (`http://127.0.0.1:1234/v1`) или любому OpenAI-совместимому API.
   - Автоматическое (или с подтверждением) выполнение bash-команд на сервере через SSH (`run_ssh_command` tool calling + fallback `[RUN: ...]`) с отображением каждой команды и её вывода в чате.

10. **Настройки**
    - Выбор темы (`Тёмная`, `OLED Чёрная`, `Светлая`) и основного акцентного цвета.
    - Интервал обновления телеметрии (`1`, `2`, `5`, `10` сек), автоподключение по SSH-ключу, переключатель **Демо-режима**.
    - Настройки AI-агента (`Base URL`, `API Key`, загрузка списка моделей, автовыполнение команд).
    - Экспорт и импорт паролей и сохранённых серверов в JSON.
    - Проверка обновлений на GitHub Releases и скачивание нового установщика с прогресс-баром.

---

## 5. Основные API-эндпоинты (`server.js`)

| Группа | Эндпоинты |
| --- | --- |
| SSH и подключение | `GET /api/status`, `POST /api/connect`, `POST /api/disconnect`, `POST /api/setup-ssh-key` |
| Телеметрия | `GET /api/telemetry` |
| Docker и Compose | `GET /api/docker`, `POST /api/docker/:id/:action`, `GET /api/docker/:id/logs`, `POST /api/docker/compose/:action`, `GET /api/docker/df`, `POST /api/docker/prune` |
| Сайты | `GET /api/sites`, `POST /api/sites/check` |
| SFTP | `GET /api/sftp/list`, `GET /api/sftp/read`, `POST /api/sftp/write`, `GET /api/sftp/download`, `POST /api/sftp/mkdir`, `POST /api/sftp/delete` |
| Сервисы | `GET /api/services`, `POST /api/services/:name/:action` |
| Серверы и настройки | `GET /api/servers`, `POST /api/servers`, `DELETE /api/servers/:id`, `POST /api/servers/import`, `GET /api/settings`, `POST /api/settings` |
| Пароли | `GET /api/passwords`, `POST /api/passwords`, `PUT /api/passwords/:id`, `DELETE /api/passwords/:id`, `POST /api/passwords/import` |
| AI-агент | `GET /api/ai/models`, `POST /api/ai/chat` |
| Автообновление | `GET /api/app/update-check`, `POST /api/app/update-install`, `GET /api/app/update-progress` |
| WebSocket | `WS /ws/ssh`, `WS /ws/logs` |

---

## 6. Сборка и запуск из исходников

### Запуск в режиме разработки
```powershell
npm install --ignore-scripts
node server.js
```
Откройте `http://127.0.0.1:3080`.

### Сборка нативного приложения и установщика (`TerminatorPanel-Setup.exe`)
Требуется установленный `.NET Framework 4.x` (`csc.exe`), `Node.js` и пакет `Microsoft.Web.WebView2` в `.webview2\pkg\`:
1. Скомпилировать `NativeApp.cs` → `dist\app\Terminator Panel.exe`
2. Скомпилировать `Uninstaller.cs` → `dist\app\Uninstall.exe`
3. Упаковать `dist\app\*` в `dist\TerminatorPanel-App.zip`
4. Скомпилировать `Installer.cs` с вшитым ресурсом `TerminatorPanel-App.zip` → `dist\TerminatorPanel-Setup.exe`

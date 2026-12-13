# WardNode

[Установка панели](https://github.com/shashachkaaa/Wardwave/blob/main/docs/install/wardwave.md) · [Миграция панели с Remnawave](https://github.com/shashachkaaa/Wardwave/blob/main/docs/migrate/remnawave.md)

Понадобятся Linux и Docker Compose v2. Образ для стандартной установки — `ghcr.io/shashachkaaa/wardnode:latest`. Для существующего сервиса сразу переходите к разделу миграции. Не запускайте новую установку в занятом каталоге.

## Новая установка

Используйте отдельный Linux-сервер. В панели откройте Nodes → Management → +, укажите адрес сервера и порт управления (по умолчанию TCP 2222). Разрешите подключение к этому порту только с IP панели. Для входящих подключений пользователей откройте порты выбранного профиля.

Скопируйте Compose через Copy docker-compose.yml и сохраните в созданном ниже каталоге как `docker-compose.yml`. Проверьте образ, `NODE_PORT` и выданный панелью `SECRET_KEY`. В [шаблоне](docker-compose-prod.yml) ключ пуст. Не публикуйте файл и не добавляйте его в Git.

```bash
umask 077
mkdir -p /opt/wardnode
cd /opt/wardnode
nano docker-compose.yml
chmod 600 docker-compose.yml
```

Назначьте ноде профиль в панели. Стандартная конфигурация использует сеть хоста, поэтому проверьте, что порты свободны.

```bash
docker compose config --quiet &&
docker compose pull remnanode &&
docker compose up -d remnanode
```

В панели проверьте статус ноды, версию ядра и обновление статистики. Проверьте подключение тестового пользователя через эту ноду. При ошибке связи сверьте ключ, порт и доступ с адреса панели.

## Миграция с Remnawave

Сначала проверьте работу прежнего сервиса с перенесённой панелью. Обновляйте по одной ноде. Оставьте существующую запись в панели, её адрес, профиль, `NODE_PORT`, `SECRET_KEY`, сеть хоста и все подключения файлов. Учитывайте краткий разрыв соединений при пересоздании контейнера. Если использовали собственную сборку, предварительно сверьте поддержку интеграций.

Ниже приведён пример для стандартного проекта с одним `docker-compose.yml`. Подставьте реальный каталог и имя сервиса из `docker compose config --services`. Выполняйте команды в одной сессии Bash. При ошибке остановитесь. Отдельно скопируйте внешние файлы и конфигурацию прокси в защищённое хранилище.

```bash
cd /opt/remnanode
docker compose config --services
docker compose ps
```

```bash
umask 077
backup=$(mktemp -d "$HOME/wardnode.XXXXXXXX")
echo "$backup"
(
  set -eu
  cp docker-compose.yml "${backup:?}/"
  if test -f .env; then cp .env "$backup/"; fi
  id=$(docker compose ps -q remnanode)
  docker inspect -f '{{.Config.Image}}' "$id" > "$backup/image"
  docker tag "$(docker inspect -f '{{.Image}}' "$id")" "local/rollback:$(basename "$backup")"
  docker pull ghcr.io/shashachkaaa/wardnode:latest
)
```

Запишите путь к копии. В действующем `docker-compose.yml` измените только строку образа сервиса `remnanode` на `image: ghcr.io/shashachkaaa/wardnode:latest`. Сохраните остальные параметры.

```bash
docker compose config --quiet &&
docker compose up -d --no-deps --force-recreate remnanode
docker compose ps
docker compose logs --tail=80 remnanode
```

В панели проверьте статус ноды, версию ядра и обновление статистики. Проверьте подключение тестового пользователя через эту ноду. При ошибке связи сверьте ключ, порт и доступ с адреса панели.

## Откат

В каталоге прежнего проекта укажите сохранённый путь в переменной `backup`, если сменили сессию. Команды возвращают локальный образ и конфигурацию компонента. Они не меняют базу панели.

```bash
(
  set -eu
  original=$(cat "${backup:?}/image")
  case "$original" in
    *@sha256:*) docker image inspect "$original" >/dev/null ;;
    *) docker tag "local/rollback:$(basename "$backup")" "$original" ;;
  esac
  cp "$backup/docker-compose.yml" .
  if test -f "$backup/.env"; then cp "$backup/.env" .; fi
  docker compose up -d --no-deps --pull never --force-recreate remnanode
  docker compose ps
)
```

Повторите проверку сервиса. До завершения проверки сохраните резервные файлы и локальный образ.

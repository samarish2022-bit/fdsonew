# Деплой тестового сайта

## Текущий стенд

Публичный сайт открывается через nginx на VDS. Node и файлы сайта работают на локальной ВМ, до которой VDS ходит по WireGuard.

| Параметр | Значение |
|---|---|
| Домен | `https://fdso.rockchat1.ru` |
| Публичный IP nginx | `95.170.127.127` |
| Git | `https://git.rockchat1.ru/beastenok/FDSO.git` |
| Приложение | `10.0.10.6` |
| Каталог | `/var/www/fdso` |
| Node | `10.0.10.6:3000` (`systemd` unit `fdso`) |
| Nginx | reverse proxy на VDS, HTTP→HTTPS для домена |
| SSL | Let's Encrypt (`certbot`) на VDS |

`/var/www/fdso` на ВМ — рабочий каталог приложения, не git-клон. Код на стенд попадает копированием файлов с машины разработки.

SSH к приложению с компьютера в сети `10.0.10.0/24`:

```bash
ssh fdso
```

Алиас `fdso` должен указывать на `root@10.0.10.6` и ключ `~/.ssh/fdso_deploy`.

## Nginx

Конфиг-образец: [`deploy/nginx/fdso.conf`](../deploy/nginx/fdso.conf).

Nginx стоит на VDS `95.170.127.127` и проксирует `fdso.rockchat1.ru` на `10.0.10.6:3000`. Перезапуск `fdso` нужен на ВМ приложения, не на VDS.

На VDS конфиг лежит в `/etc/nginx/sites-available/fdso` (symlink в `sites-enabled`).

```bash
nginx -t && systemctl reload nginx
```

## SSL (Let's Encrypt)

Первичная выдача (уже сделана на стенде):

```bash
apt-get install -y certbot python3-certbot-nginx
certbot --nginx -d fdso.rockchat1.ru --agree-tos -m YOUR_EMAIL --redirect
```

Проверка обновления:

```bash
certbot renew --dry-run
systemctl status certbot.timer
```

Сертификат: `/etc/letsencrypt/live/fdso.rockchat1.ru/`.

## Обновление кода с машины разработки

Скрипт ходит на `root@10.0.10.6`. Если есть ключ `~/.ssh/fdso_deploy`, пароль не нужен. Иначе задайте `SSHPASS`.

```bash
./scripts/deploy-rockchat.sh
```

Вручную:

```bash
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude .cursor --exclude docs \
  --exclude images/uploads --exclude data --exclude .env \
  -e "ssh -i ~/.ssh/fdso_deploy -o IdentitiesOnly=yes" \
  ./ root@10.0.10.6:/var/www/fdso/

ssh -i ~/.ssh/fdso_deploy -o IdentitiesOnly=yes root@10.0.10.6 \
  'cd /var/www/fdso && npm install --omit=dev && chown -R www-data:www-data /var/www/fdso && systemctl restart fdso'
```

Если компьютер не в сети `10.0.10.0/24`, нужен jump через VDS. Сейчас SSH на `95.170.127.127:22` с рабочей машины может быть закрыт, тогда выкладка делается из локальной сети.

## Полезные команды на ВМ приложения

```bash
ssh fdso 'systemctl status fdso'
ssh fdso 'journalctl -u fdso -f'
ssh fdso 'systemctl restart fdso'
```

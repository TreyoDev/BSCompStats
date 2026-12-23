# Your own site for the One Fifteen mod

The mod plays matches of bs.treyo.dev, and of any other site that runs this software. This is how to run one. Players add it in the
game with its name alone: **Site**, **Add**, `cup.example.com`.

## What it takes

- A computer with Docker that is on during matches, and about 4 GB of memory for building it.
- A name for it (`cup.example.com`) with a real certificate. The mod speaks to other sites over TLS only and checks the certificate.
- Ports 80 and 443 open to the internet, or your own proxy that is.

## Setting it up

```bash
cp .env.example .env
```

Set these in `.env`:

| | |
| --- | --- |
| `APP_URL` | `https://cup.example.com`. No path, no slash at the end. The mod's "too old" message names it too |
| `SITE_NAME` | What the mod calls your site. At most 40 letters |
| `SITE_ADDRESS` | `cup.example.com`, for the certificate. Not needed with your own proxy |
| `AUTH_SECRET`, `POSTGRES_PASSWORD` | New random ones. Letters and digits only in the password: it becomes part of an address |
| Discord or BeatLeader | At least one way to sign in: [auth-setup.md](auth-setup.md) |

Then:

```bash
docker compose --profile tls up -d --build
curl https://cup.example.com/mod/health
```

The second line has to answer `{"ok":true,"protocol":3,"connected":0}`. `mod` is a service of its own: the site can be updated without a
game losing its connection. Maps, covers and small pictures are kept in the volume `mod-files`, replays in `replays`.

## With your own proxy

Leave out `--profile tls`. Send `/mod/` to port 3003 and everything else to port 3000, for example with nginx:

```nginx
server {
    listen 443 ssl;
    server_name cup.example.com;
    ssl_certificate     /etc/ssl/cup.example.com.pem;
    ssl_certificate_key /etc/ssl/cup.example.com.key;
    client_max_body_size 40m;

    location /mod/ {
        proxy_pass http://127.0.0.1:3003;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_request_buffering off;
        proxy_read_timeout 60s;
    }
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;
    }
}
```

- `/mod/` keeps its path. It must not be redirected: a game follows no redirect with its key.
- The `Authorization` header has to get through, and must not be written to a log.
- Set `WEB_PORT=127.0.0.1:3000` and `MOD_PORT=127.0.0.1:3003` in `.env`, so that nobody goes around the proxy.
- No page to check "you are human" in front of `/mod/`: a game cannot answer it.

## Allowing the mod

1. Sign in. The first account becomes the site's admin; then set `FIRST_USER_IS_ADMIN=false`.
2. Make a tournament with teams and a pool of maps.
3. **Replays** in the top bar, then **Allow the mod** beside the tournament. Only a site admin can, because a player's game belongs to
   them in every tournament.
4. Players open **Your game** on the site and type the code their game shows, or an organiser does it on the team's page.
5. An organiser who wants the buttons in their own game turns on **Let this game run matches** under **Your game**.

## Good to know

- Each site has its own link and its own results. A player's key for one is never sent to another.
- Anyone with a game linked sees public tournaments and matches of the site in it. Private and unlisted ones only their players and organisers.
- Updating: `git pull`, then the same `docker compose` line. Games come back by themselves in a few seconds; a song plays on.
- Back up the database before that: `docker compose exec postgres pg_dump -U bscs bscompstats > backup.sql`.

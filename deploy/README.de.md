# Bollerwagen selbst betreiben

[English](README.md) (maßgeblich, falls sich beide unterscheiden)

Die App läuft vollständig auf eurem eigenen Server und braucht keine Verbindung zu anderen. Diese Anleitung richtet eine Kita mit Docker Compose ein: die App und davor [Caddy](https://caddyserver.com), das das HTTPS-Zertifikat selbst holt und erneuert.

## Was ihr braucht

- Einen Linux-Server mit Git, Docker und Docker Compose, Ports 80 und 443 offen. Für den Betrieb genügt 1 GB Arbeitsspeicher, mit Virenscan 2 GB.
- Eine Domain, deren DNS-Eintrag (A bzw. AAAA) auf den Server zeigt, z. B. `kita.example.org`
- Ein Postfach mit SMTP-Zugang zum Versand (Anmeldecodes, Einladungen, Benachrichtigungen)
- Einen Passwortmanager des Vereins für zwei Schlüssel (siehe unten)

## Einrichten

```bash
git clone https://github.com/haltingdev/bollerwagen.git && cd bollerwagen
cd deploy
cp .env.example .env
```

> Das Image kommt fertig von `ghcr.io/haltingdev/bollerwagen`. Wer eine geänderte Version betreiben will, baut es mit `server/scripts/build-image.sh -t bollerwagen:local --load` (braucht etwa 6 GB Arbeitsspeicher) und trägt in `compose.yaml` als `image` `bollerwagen:local` ein.

Alle weiteren Befehle laufen im Ordner `deploy`. In `.env` eintragen: `DOMAIN` und `APP_URL`, das erste Vorstandskonto (`VORSTAND_*`), `SMTP_URL` und `MAIL_FROM`.

**Zwei Schlüssel erzeugen und beide sofort im Passwortmanager des Vereins ablegen.** Ohne sie kann niemand mehr vertrauliche Dokumente und Sicherungen lesen.

1. **Dateischlüssel** für vertrauliche Dokumente (zu Kindern und Personen). Die ganze Ausgabe kommt in `FILE_ENCRYPTION_KEYS`:

   ```bash
   docker compose run --rm --no-deps app new-file-key
   ```

2. **Sicherungsschlüssel.** Die Datei `backup-key.txt` kommt in den Passwortmanager, am besten auch ausgedruckt in den Tresor, und wird dann vom Server gelöscht. In `BACKUP_AGE_RECIPIENTS` kommt nur der öffentliche Schlüssel (`age1…`), den der Befehl ebenfalls anzeigt:

   ```bash
   docker compose run --rm --no-deps -T app backup keygen > backup-key.txt
   ```

Dann die App starten und das erste Konto anlegen:

```bash
docker compose up -d
docker compose run --rm --no-deps app board-account
```

Unter `https://<eure Domain>` mit `VORSTAND_EMAIL` und `VORSTAND_PASSWORD` anmelden, das Passwort ändern und `VORSTAND_PASSWORD` in `.env` leeren. Die Startseite führt dann durch den Rest: Kita-Profil, Gruppen, Team, Kinder, Erziehungsberechtigte und Bereiche.

Kommt niemand mehr mit Vorstandsrechten hinein: Derselbe Befehl gibt dem Konto aus `VORSTAND_EMAIL` seinen Zugang zurück, mit `VORSTAND_RESET_PASSWORD=1` in `.env` auch ein neues Passwort.

## Datensicherung

Die App sichert täglich ab 2:30 Uhr und vor jedem Update, das die Datenbank ändert, verschlüsselt für den Sicherungsschlüssel. *Einstellungen → Datensicherung* zeigt den Stand und hat einen Knopf für eine Sicherung sofort. Gab es zwei Tage lang keine Sicherung, schreibt die App dem Vorstand.

Mit `BACKUP_DIR=/backups` liegen die Sicherungen im Volume `backups`, **auf demselben Server**: Fällt er aus, sind sie mit weg. Besser ist ein S3-Bucket bei einem anderen Anbieter oder in einer anderen Region: `BACKUP_S3_*` in `.env` setzen und `BACKUP_DIR` entfernen. Mindestens aber das Volume regelmäßig woandershin kopieren; die Kopie bleibt verschlüsselt:

```bash
docker compose cp app:/backups ./backups-copy
```

Was eine Sicherung enthält, wie lange sie bleibt und wie ihr sie prüft: [docs/backup.md](../docs/backup.md) (englisch).

## Wiederherstellen

Ihr braucht `backup-key.txt` aus dem Passwortmanager und dieselbe `.env`, vor allem denselben `FILE_ENCRYPTION_KEYS`. Der Schlüssel wird nur durchgereicht; die Datei danach vom Server löschen.

Sicherung aussuchen, dann die App anhalten:

```bash
docker compose run --rm --no-deps app backup list
docker compose stop app
```

Wiederherstellen, mit der ID aus der Liste:

```bash
docker compose run --rm --no-deps -T app backup restore <id> --key /dev/stdin --replace --files < backup-key.txt
```

Das prüft die Sicherung, spielt die Dateien zurück und setzt die Datenbank an die Stelle der bisherigen; die bisherige bleibt im Ordner `/data/before-restore-<zeit>`. Bricht der Befehl ab, gilt weiter die alte Datenbank; einfach noch einmal ausführen.

In der Sicherung stehen noch Personen, die seither gelöscht wurden. Bevor die App startet, diese erneut löschen, mit dem Ordner, den das Wiederherstellen genannt hat:

```bash
docker compose run --rm --no-deps app repeat-deletions --previous /data/before-restore-<zeit>
docker compose up -d app
```

Das nimmt auch seither entzogene Zugänge und Einwilligungen wieder zurück. Alles andere ist auf dem Stand der Sicherung. Ist alles in Ordnung, die alte Datenbank löschen:

```bash
docker compose run --rm --no-deps app backup discard /data/before-restore-<zeit>
```

### Auf einem neuen Server

Einrichten wie oben, aber mit der aufgehobenen `.env`, ohne neue Schlüssel, und ohne die App zu starten oder `board-account` auszuführen. Stammen die Sicherungen aus einer Kopie des Volumes, diese zuerst zurückspielen:

```bash
docker compose up --no-start
tar -C backups-copy -cf - . | docker run --rm -i -v bollerwagen_backups:/backups busybox sh -c 'tar -xf - -C /backups && chown -R 1000:1000 /backups'
```

Dann wiederherstellen wie oben und alles mit `docker compose up -d` starten. Die neuere Datenbank gibt es nicht mehr, also lassen sich Löschungen nicht automatisch wiederholen: Was seit der Sicherung gelöscht wurde, etwa auf Wunsch einer Person, von Hand erneut löschen.

## Updates

```bash
git pull
docker compose pull app
docker compose up -d
```

Vor Änderungen an der Datenbank sichert die App. Schlägt das fehl, startet sie nicht; der Grund steht in `docker compose logs app`.

## Optional

- **Dateien in S3** statt im Volume `data`: `S3_*` in `.env` setzen. Mit `S3_SSE_CUSTOMER_KEYS` verschlüsselt der Speicher sie mit einem Schlüssel, den er nicht behält. Schon vorhandene Dateien werden nach und nach neu abgelegt; `files sse-status` zeigt, wie viele noch fehlen. Nach einer Wiederherstellung einmal `files sse-migrate --all` ausführen.
- **Virenscan** beim Hochladen: den Dienst `clamav` in `compose.yaml` einkommentieren und `CLAMAV_HOST=clamav` setzen. Dann wird nichts gespeichert, solange der Scanner nicht geantwortet hat.
- **Gespeicherte Dateien prüfen** (Prüfsummen, nur lesend): `docker compose run --rm --no-deps app verify-files`
- **Alle Befehle:** `docker compose run --rm --no-deps app help`

## Was wo liegt

| Volume | Inhalt |
|---|---|
| `data` | die Datenbank `kita.db` und hochgeladene Dateien unter `files/` (ohne S3) |
| `backups` | Sicherungen (mit `BACKUP_DIR=/backups`), verschlüsselt für den Sicherungsschlüssel |
| `caddy-data` | HTTPS-Zertifikate |

In `.env` stehen Passwörter und der Dateischlüssel: nicht weitergeben und nie ins Repository.

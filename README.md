# MK8 Stats Bridge (Ryujinx PlayReport)

Lit les logs Ryujinx (`PlayReport log`) et envoie les résultats de course dans Appwrite.

## Setup

```bash
cd mk8-stats-bridge
cp .env.example .env
# compléter APPWRITE_* (RYUJINX_LOG_PATH peut rester par défaut)
npm install
npm run start
```

`RYUJINX_LOG_PATH` supporte maintenant:
- `%APPDATA%\\Ryujinx\\Logs` (recommandé, automatique par utilisateur)
- `%USERNAME%` et autres variables Windows
- `$HOME` / `~`

## Collection Appwrite attendue

Collection: `mk8_races` (ou `COLLECTION_RACES`)

Champs recommandés:
- raceKey (string, required, unique logique)
- tournamentId (string)
- playerName (string)
- mode (string)
- rule (string)
- engine (string)
- course (string)
- raceNo (integer)
- rank (integer)
- points (integer)
- finishReason (string)
- endTimeRaw (string)
- createdAtIso (datetime/string)

## Notes

- Anti-dup via `raceKey`
- Ce bridge ne modifie pas le jeu
- Basé sur les PlayReports visibles dans la console Ryujinx

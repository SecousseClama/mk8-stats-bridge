# MK8 Client (Tauri) - V1

Client desktop Windows pour Ryujinx + Appwrite.

## Features V1
- Auth Appwrite (signup/login)
- Parser auto Ryujinx au démarrage (Mode=Local uniquement)
- Envoi auto des courses en DB
- UI stats joueur + dernières courses
- Minimize-to-tray behavior (fermeture fenêtre => cache l'app)

## Setup dev

```bash
cd mk8-client-tauri
npm install
npm run tauri dev
```

## Build exe

```bash
npm run tauri build
```

## Config
Édite `src/config.ts` pour endpoint/project/database/collection.

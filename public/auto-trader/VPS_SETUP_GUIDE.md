# Guide de Configuration Future — VPS Windows + Exness MetaTrader 5

## État actuel
**Aucune connexion réelle MT5/Exness n'est active actuellement.**
Le module **NOVEXIA AUTO TRADER AI** fonctionne exclusivement en mode **OBSERVATION / SIMULATION**.

## Architecture cible
```
NOVEXIA GOLD IA (Serveur HTTPS sécurisé)
        ▲
        │  WebRequest HTTPS + Authorization: Bearer <EA_TOKEN>
        ▼
Expert Advisor NOVEXIA_AUTO_TRADER.mq5
        │
        ▼
MetaTrader 5 (Windows VPS) → Compte Exness (DEMO puis validation)
```

## Étapes lorsque le VPS Windows sera prêt
1. **Provisionner un VPS Windows Server** (latence faible vers les serveurs Exness, pare-feu actif, mises à jour automatiques).
2. **Installer MetaTrader 5 Exness** et se connecter **d'abord avec un compte DEMO** directement dans le terminal MT5.
   - Ne saisissez **jamais** votre mot de passe Exness dans le code web, dans l'APK ou dans le tableau de bord NOVEXIA.
3. **Copier le fichier `NOVEXIA_AUTO_TRADER.mq5`** dans `MQL5/Experts/` puis compiler via MetaEditor (`F7`) afin d'obtenir `NOVEXIA_AUTO_TRADER.ex5`.
4. **Autoriser l'URL HTTPS de NOVEXIA dans MT5** :
   - Menu `Outils → Options → Expert Advisors`
   - Cocher `Autoriser WebRequest pour les URL listées`
   - Ajouter votre URL HTTPS officielle NOVEXIA (sans slash final).
5. **Générer le jeton sécurisé EA** depuis la page **NOVEXIA AUTO TRADER AI** (Admin → Intégration Exness MT5 → `Générer un jeton EA`).
   - Copiez le jeton (affiché une seule fois) et renseignez-le uniquement dans le paramètre `InpEaBearerToken` de l'EA dans MT5.
6. **Attacher l'EA sur le graphique `XAUUSD` en timeframe `M5`**, en laissant :
   - `InpAllowLiveTrading = false`
   - `InpDemoAccountOnly = true`
7. **Vérifier les statuts dans NOVEXIA** :
   - Dès réception des heartbeats authentifiés (`POST /api/auto-trader/ea/heartbeat`), les statuts `VPS`, `MT5` et `EXNESS` passeront automatiquement au vert.
8. **Validation obligatoire en compte DEMO** :
   - Observer les signaux, le contrôle de spread, l'expiration, les SL/TP et l'arrêt d'urgence pendant plusieurs sessions de test.
   - Ne jamais désactiver l'anti-martingale, les SL/TP obligatoires ni les plafonds de perte journalière.

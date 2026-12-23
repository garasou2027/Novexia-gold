# Intégration Google AdMob — NOVEXIA XAUUSD PRO AI (APK Android natif)

## Limite technique importante : Web App vs. APK Android
Ce projet est actuellement une **application web** (Vite + TypeScript + Express + Firebase).
Le véritable **Google Mobile Ads SDK** (`com.google.android.gms:play-services-ads`) **ne fonctionne pas directement dans un navigateur web** (Chrome, Safari, Firefox) — Google propose AdSense séparément pour le web.

Par conséquent :
- **Sur le navigateur web** : aucune fausse publicité ni bannière de démonstration n'est affichée. Les réglages Administrateur, le consentement RGPD/UMP, l'exclusion Premium et la protection pendant l'analyse XAUUSD restent actifs.
- **Dans l'APK Android natif** : le pont Kotlin fourni ici (`NovexiaAdMobBridge.kt`) active le véritable SDK Google Mobile Ads + Google UMP.

## Identifiants de test officiels Google utilisés en développement
Source officielle : `https://developers.google.com/admob/android/test-ads`

- App ID Android (test) : `ca-app-pub-3940256099942544~3347511713`
- Bannière adaptative (test) : `ca-app-pub-3940256099942544/9214589741`
- Interstitiel (test) : `ca-app-pub-3940256099942544/1033173712`
- Récompensée (test) : `ca-app-pub-3940256099942544/5224354917`

En mode **Production** depuis le panneau Administrateur (**AdMob & Publicités**), les identifiants de test sont automatiquement rejetés afin d'éviter toute erreur de publication.

## Correction critique : URL de production vs URL de prévisualisation (`ERR_NAME_NOT_RESOLVED`)
- **Ne jamais compiler un APK/AAB** pointant vers une URL `https://ais-pre-...run.app/` ou `https://ais-dev-...run.app/`.
  Ce sont des **proxies de prévisualisation AI Studio** qui renvoient une redirection `302` vers `/__cookie_check.html` et peuvent échouer sur certains réseaux mobiles Android (`net::ERR_NAME_NOT_RESOLVED`).
- **Déployez d'abord l'application** sur une URL HTTPS publique définitive (Google Cloud Run public `allow-unauthenticated` ou domaine personnalisé), puis vérifiez que `https://VOTRE_DOMAINE/api/health` retourne `{"ok":true,"status":"ok"}`.
- Copiez `network_security_config.xml` dans `app/src/main/res/xml/` et `NovexiaWebViewClient.kt` dans `app/src/main/java/com/novexia/goldia/network/`.
- Ce dépôt contient uniquement des **fichiers d'intégration Android** (pas de projet Gradle complet ni de SDK Android dans ce conteneur) : la compilation finale `.apk` et `.aab` signée s'effectue dans **Android Studio**.

## Étapes pour compiler l'APK et l'AAB Android
1. Créez (ou ouvrez) votre projet Android Studio (WebView) pointant vers **votre URL HTTPS publique de production** (vérifiée sur `/api/health`).
2. Ajoutez `INTERNET`, `ACCESS_NETWORK_STATE`, `network_security_config.xml`, `build.gradle.kts.snippet` et le `<meta-data>` de `AndroidManifest.xml.snippet`.
3. Copiez `NovexiaWebViewClient.kt` et `NovexiaAdMobBridge.kt` dans votre projet Android, puis enregistrez `webView.webViewClient = NovexiaWebViewClient(this, PRODUCTION_URL, webView)`.
4. Placez un `FrameLayout` (`bannerContainer`) **en bas sous le WebView** afin que la bannière ne recouvre jamais les graphiques, signaux ou boutons de trading.
5. Enregistrez `webView.addJavascriptInterface(NovexiaAdMobBridge(this, webView, bannerContainer), "NovexiaAdMobNative")` et exposez le wrapper JS `window.NovexiaAdMobBridge` relié à ces méthodes.
6. Avant de publier sur Google Play ou en APK officiel, créez vos vrais blocs d'annonces dans la console Google AdMob, remplacez `APPLICATION_ID` dans `AndroidManifest.xml`, passez le panneau Admin sur **Production** avec vos vrais identifiants, puis générez l'APK / l'AAB signé via **Build → Generate Signed Bundle / APK** dans Android Studio.

## Configuration Server-Side Verification (SSV) pour les publicités récompensées
Afin qu’aucun utilisateur ne puisse forger de tentatives depuis le client :
1. Dans la console **Google AdMob → Blocs d’annonces → Votre bloc Récompensé → Paramètres avancés → Vérification côté serveur (SSV)**, renseignez l’URL publique HTTPS :
   - Soit votre backend Express : `https://VOTRE_DOMAINE/api/saas/admob/ssv-callback`
   - Soit la Cloud Function Firebase v2 : `https://REGION-PROJECT_ID.cloudfunctions.net/adMobSsvCallback`
2. Le pont Android transmet `userId` via `ServerSideVerificationOptions`.
3. Google signe la requête avec ECDSA-SHA256 (`key_id` + `signature`) ; le serveur vérifie la signature avec les clés publiques officielles `https://www.gstatic.com/admob/reward/verifier-keys.json`, déduplique sur `transaction_id`, et crédite **exactement +1 tentative** dans `signal_credits/{userId}` / `ad_reward_events/{transaction_id}`.


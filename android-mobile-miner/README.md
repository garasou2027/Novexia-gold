# NOVEXIA BTC MOBILE MINER — Compagnon Android ARM64 (Expérimental)

> **Statut honnête** : L’environnement serveur Web ne contient ni Android SDK, ni Android NDK, ni Gradle. Le binaire APK ARM64 **n’est donc pas compilé ni installé** ici. Le moteur natif **C++17 SHA-256d** a été compilé et vérifié hors ligne avec `g++ -O3` sur `x86_64` contre le **bloc Genesis Bitcoin #0** et un benchmark réel.

## Contenu
- `cpp/sha256d.h` / `cpp/sha256d.cpp` : Double SHA-256 conforme FIPS 180-4 & consensus Bitcoin, avec `midstate` précalculé et comparaison 256-bit `hash <= target`.
- `cpp/native_jni.cpp` : Bridge JNI (`libnovexia_miner.so`).
- `cpp/CMakeLists.txt` : Configuration CMake Android NDK `arm64-v8a`.
- `cpp/benchmark_test.cpp` : Test de validation FIPS `"abc"`, bloc Genesis `#0`, recherche du nonce `2083236893`, test `stop_flag`, benchmark hors ligne.
- `kotlin/io/novexia/miner/StratumTlsClient.kt` : Client **Stratum V1 TLS** officiel pour **Public Pool SOLO** (`stratum+tls://public-pool.io:4333`, `<BTC_ADDRESS>.<WORKER>`, `x`). Une share n’est comptée acceptée qu’après réponse explicite `{"result":true,"error":null}` du pool.
- `kotlin/io/novexia/miner/ThermalBatteryGuard.kt` : Surveillance réelle température batterie, niveau batterie et `PowerManager` thermal status (jamais désactivé).
- `kotlin/io/novexia/miner/MiningForegroundService.kt` : Service avant-plan démarré explicitement (1 cœur par défaut, duty cycle 25%, session max 10 min, bouton `STOP` permanent, **aucun démarrage automatique au boot**).
- `kotlin/io/novexia/miner/NovexiaTelemetryClient.kt` : Télémétrie HTTPS authentifiée par jeton d’appairage révocable (`X-Novexia-Miner-Token`), aucune clé privée.

## Compiler le binaire ARM64 (Android Studio)
1. Ouvrir `android-mobile-miner/` dans Android Studio avec **Android SDK 35**, **NDK**, et **CMake 3.22.1**.
2. Lancer `./gradlew assembleDebug`.
3. Installer sur un téléphone Android ARM64 de test (`adb install app/build/outputs/apk/debug/app-debug.apk`).
4. Dans l’espace Admin NOVEXIA (`MINING CENTER → NOVEXIA BTC MOBILE MINER`), générer un jeton d’appairage, saisir votre adresse Bitcoin **publique** Mainnet, et démarrer une session courte de test.

## Vérification hors ligne réalisée
```bash
g++ -std=c++17 -O3 -Wall -Wextra cpp/sha256d.cpp cpp/benchmark_test.cpp -o /tmp/novexia_sha256d_bench
/tmp/novexia_sha256d_bench
```
Résultat vérifié :
- `PASS FIPS SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`
- `PASS Bitcoin Genesis Block #0 = 000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f`
- `PASS mine_header_chunk found Genesis nonce = 2083236893 in 4 hashes`
- `PASS stop_flag halted immediately (0 hashes)`
- `BENCHMARK_RESULT hashes=1671168 elapsed_s=2.00922 hashrate_hps=831749` *(référence CPU hôte `x86_64`, non représentatif d’un smartphone ARM64)*

## Avertissement
Le minage Bitcoin sur smartphone est purement expérimental et non rentable. Aucun revenu ni bloc n’est garanti.

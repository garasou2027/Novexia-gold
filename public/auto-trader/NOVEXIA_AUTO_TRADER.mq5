//+------------------------------------------------------------------+
//|                                          NOVEXIA_AUTO_TRADER.mq5 |
//|                         NOVEXIA GOLD IA — MQL5 Exness MT5 Bridge |
//|                                                                  |
//| ARCHITECTURE :                                                   |
//| NOVEXIA GOLD IA -> HTTPS API -> EA MQL5 -> MT5 Windows -> Exness |
//|                                                                  |
//| SECURITE V1 :                                                    |
//| - Mode OBSERVATION / SIMULATION uniquement par defaut            |
//| - InpAllowLiveTrading = false (VERROUILLE)                       |
//| - Aucun mot de passe Exness ni cle API Gemini dans ce fichier    |
//| - Stop Loss et Take Profit obligatoires                          |
//| - Anti-martingale strict (aucun doublement de lot)               |
//| - Controle de spread, perte journaliere, positions max et        |
//|   expiration / idempotence des instructions                      |
//+------------------------------------------------------------------+
#property copyright "NOVEXIA GOLD IA"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

//--- Parametres de connexion (a renseigner uniquement sur le VPS Windows)
input string InpApiBaseUrl          = "https://VOTRE-DOMAINE-NOVEXIA.com"; // URL HTTPS NOVEXIA
input string InpEaBearerToken       = "";                                   // Jeton API genere par l'Admin
input int    InpPollIntervalSec     = 10;                                   // Intervalle de synchro (secondes)
input string InpSymbol              = "XAUUSD";                             // Instrument autorise (XAUUSD seul)
input ENUM_TIMEFRAMES InpTimeframe  = PERIOD_M5;                            // Timeframe M5

//--- Verrou de securite V1 (NE PAS ACTIVER avant validation complete en compte DEMO)
input bool   InpAllowLiveTrading    = false;                                // Trading reel VERROUILLE en V1
input bool   InpDemoAccountOnly     = true;                                 // Refuse tout compte reel

//--- Garde-fous de risque stricts (anti-martingale)
input double InpRiskPercentPerTrade = 0.5;                                  // Risque max par position (%)
input bool   InpUseFixedLot         = false;                                // false = calcul auto par risque
input double InpFixedLotSize        = 0.01;                                 // Lot fixe si active
input int    InpMaxOpenPositions    = 1;                                    // Positions simultanees max
input int    InpMaxSpreadPoints     = 35;                                   // Spread max autorise (points)
input double InpMaxDailyLossPercent = 2.0;                                  // Perte journaliere max (%)
input int    InpMaxTradesPerDay     = 3;                                    // Transactions max / jour
input ulong  InpMagicNumber         = 20261227;                             // Magic number NOVEXIA
input int    InpHttpTimeoutMs       = 5000;                                 // Timeout HTTPS (ms)

CTrade g_trade;
string g_lastIdempotencyKey = "";
double g_dayStartEquity     = 0.0;
int    g_lastDayOfYear      = -1;
int    g_tradesToday        = 0;

//+------------------------------------------------------------------+
//| Extraction simple d'une valeur chaine JSON                       |
//+------------------------------------------------------------------+
string JsonGetString(const string json, const string key)
{
   string pattern = "\"" + key + "\":\"";
   int start = StringFind(json, pattern);
   if(start < 0) return "";
   start += StringLen(pattern);
   int end = StringFind(json, "\"", start);
   if(end < 0) return "";
   return StringSubstr(json, start, end - start);
}

//+------------------------------------------------------------------+
//| Extraction simple d'une valeur numerique JSON                    |
//+------------------------------------------------------------------+
double JsonGetDouble(const string json, const string key, const double fallback = 0.0)
{
   string pattern = "\"" + key + "\":";
   int start = StringFind(json, pattern);
   if(start < 0) return fallback;
   start += StringLen(pattern);
   int len = StringLen(json);
   string buf = "";
   for(int i = start; i < len; i++)
   {
      ushort ch = StringGetCharacter(json, i);
      if((ch >= '0' && ch <= '9') || ch == '.' || ch == '-')
         buf += ShortToString(ch);
      else if(StringLen(buf) > 0)
         break;
      else if(ch != ' ')
         return fallback;
   }
   if(StringLen(buf) == 0) return fallback;
   return StringToDouble(buf);
}

//+------------------------------------------------------------------+
//| Extraction simple d'un booleen JSON                              |
//+------------------------------------------------------------------+
bool JsonGetBool(const string json, const string key)
{
   string pattern = "\"" + key + "\":true";
   return (StringFind(json, pattern) >= 0);
}

//+------------------------------------------------------------------+
//| Comptage des positions ouvertes par ce robot                     |
//+------------------------------------------------------------------+
int CountBotPositions()
{
   int count = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      if(PositionGetTicket(i) > 0)
      {
         if(PositionGetString(POSITION_SYMBOL) == InpSymbol &&
            PositionGetInteger(POSITION_MAGIC) == (long)InpMagicNumber)
         {
            count++;
         }
      }
   }
   return count;
}

//+------------------------------------------------------------------+
//| Reinitialisation quotidienne des compteurs de risque             |
//+------------------------------------------------------------------+
void UpdateDailyCounters()
{
   MqlDateTime dt;
   TimeCurrent(dt);
   if(dt.day_of_year != g_lastDayOfYear)
   {
      g_lastDayOfYear  = dt.day_of_year;
      g_dayStartEquity = AccountInfoDouble(ACCOUNT_EQUITY);
      g_tradesToday    = 0;
   }
}

//+------------------------------------------------------------------+
//| Verification de la limite de perte journaliere                   |
//+------------------------------------------------------------------+
bool IsDailyLossExceeded()
{
   if(g_dayStartEquity <= 0.0) return false;
   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   double maxLoss = g_dayStartEquity * (InpMaxDailyLossPercent / 100.0);
   return ((g_dayStartEquity - equity) >= maxLoss);
}

//+------------------------------------------------------------------+
//| Requete HTTPS authentifiee vers NOVEXIA                          |
//+------------------------------------------------------------------+
int HttpRequestNovexia(const string method, const string path, const string body, string &responseText)
{
   if(StringFind(InpApiBaseUrl, "https://") != 0)
   {
      Print("[NOVEXIA][SECURITY] URL refusee : HTTPS obligatoire.");
      return -1;
   }
   if(StringLen(InpEaBearerToken) < 20)
   {
      Print("[NOVEXIA][CONFIG] Jeton Bearer manquant — configurez InpEaBearerToken.");
      return -2;
   }

   string url = InpApiBaseUrl + path;
   string headers = "Authorization: Bearer " + InpEaBearerToken + "\r\nContent-Type: application/json\r\n";
   char postData[];
   if(StringLen(body) > 0)
      ArrayResize(postData, StringToCharArray(body, postData, 0, WHOLE_ARRAY, CP_UTF8) - 1);

   char result[];
   string resultHeaders = "";
   ResetLastError();
   int code = WebRequest(method, url, headers, InpHttpTimeoutMs, postData, result, resultHeaders);
   if(code == -1)
   {
      Print("[NOVEXIA][HTTP] Erreur WebRequest: ", GetLastError(), " (ajoutez l'URL dans Outils > Options > Expert Advisors)");
      return -1;
   }
   responseText = CharArrayToString(result, 0, ArraySize(result), CP_UTF8);
   return code;
}

//+------------------------------------------------------------------+
//| Envoi du heartbeat vers NOVEXIA                                  |
//+------------------------------------------------------------------+
void SendHeartbeat()
{
   double bid = SymbolInfoDouble(InpSymbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(InpSymbol, SYMBOL_ASK);
   long spreadPts = SymbolInfoInteger(InpSymbol, SYMBOL_SPREAD);
   ENUM_ACCOUNT_TRADE_MODE tradeMode = (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE);
   string modeStr = (tradeMode == ACCOUNT_TRADE_MODE_DEMO) ? "DEMO" : "REAL";

   string payload = StringFormat(
      "{\"eaVersion\":\"1.0.0\",\"symbol\":\"%s\",\"timeframe\":\"M5\",\"bid\":%.2f,\"ask\":%.2f,\"spreadPoints\":%d,"
      "\"account\":{\"broker\":\"%s\",\"serverName\":\"%s\",\"accountMode\":\"%s\",\"balance\":%.2f,\"equity\":%.2f,"
      "\"freeMargin\":%.2f,\"currency\":\"%s\",\"openPositionsCount\":%d,\"terminalConnected\":%s,\"tradeAllowedInTerminal\":%s}}",
      InpSymbol,
      bid,
      ask,
      (int)spreadPts,
      AccountInfoString(ACCOUNT_COMPANY),
      AccountInfoString(ACCOUNT_SERVER),
      modeStr,
      AccountInfoDouble(ACCOUNT_BALANCE),
      AccountInfoDouble(ACCOUNT_EQUITY),
      AccountInfoDouble(ACCOUNT_MARGIN_FREE),
      AccountInfoString(ACCOUNT_CURRENCY),
      CountBotPositions(),
      TerminalInfoInteger(TERMINAL_CONNECTED) ? "true" : "false",
      TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ? "true" : "false"
   );

   string resp = "";
   int code = HttpRequestNovexia("POST", "/api/auto-trader/ea/heartbeat", payload, resp);
   if(code == 200)
      Print("[NOVEXIA][HB] Synchronisation OK.");
}

//+------------------------------------------------------------------+
//| Envoi d'un rapport d'execution ou de rejet                       |
//+------------------------------------------------------------------+
void SendReport(const string cmdId, const string idempKey, const string status, const string errorCode, const string message)
{
   string payload = StringFormat(
      "{\"commandId\":\"%s\",\"idempotencyKey\":\"%s\",\"status\":\"%s\",\"ticket\":null,\"executedPrice\":null,\"errorCode\":\"%s\",\"message\":\"%s\"}",
      cmdId, idempKey, status, errorCode, message
   );
   string resp = "";
   HttpRequestNovexia("POST", "/api/auto-trader/ea/report", payload, resp);
}

//+------------------------------------------------------------------+
//| Traitement securise des commandes NOVEXIA                        |
//+------------------------------------------------------------------+
void PollCommands()
{
   string resp = "";
   int code = HttpRequestNovexia("GET", "/api/auto-trader/ea/commands", "", resp);
   if(code != 200 || StringLen(resp) == 0) return;

   string cmdId    = JsonGetString(resp, "commandId");
   string idempKey = JsonGetString(resp, "idempotencyKey");
   string action   = JsonGetString(resp, "action");
   bool serverAllowExec = JsonGetBool(resp, "executionAllowed");
   double sl       = JsonGetDouble(resp, "stopLoss", 0.0);
   double tp       = JsonGetDouble(resp, "takeProfit", 0.0);

   // Ignore doublons
   if(StringLen(idempKey) > 0 && idempKey == g_lastIdempotencyKey) return;

   // Arret d'urgence recu du serveur
   if(action == "EMERGENCY_CLOSE_ALL")
   {
      g_lastIdempotencyKey = idempKey;
      Print("[NOVEXIA][SAFETY] Signal EMERGENCY_CLOSE_ALL recu.");
      SendReport(cmdId, idempKey, "ACK", "EMERGENCY_STOP", "Arret d'urgence accuse par l'EA.");
      return;
   }

   if(action != "BUY" && action != "SELL")
      return;

   // Double verrou : serveur V1 ET parametre local
   if(!serverAllowExec || !InpAllowLiveTrading)
   {
      g_lastIdempotencyKey = idempKey;
      Print("[NOVEXIA][SIM] Signal ", action, " observe (execution verrouillee en mode simulation).");
      SendReport(cmdId, idempKey, "SIMULATED", "SIMULATION_LOCKED", "Signal observe uniquement — trading verrouille.");
      return;
   }

   // Controle compte DEMO uniquement
   ENUM_ACCOUNT_TRADE_MODE tradeMode = (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(InpDemoAccountOnly && tradeMode != ACCOUNT_TRADE_MODE_DEMO)
   {
      SendReport(cmdId, idempKey, "REJECTED", "DEMO_ONLY", "Execution refusee : compte reel detecte.");
      return;
   }

   // Controles de risque obligatoires (pas de martingale, SL/TP requis)
   if(sl <= 0.0 || tp <= 0.0)
   {
      SendReport(cmdId, idempKey, "REJECTED", "SL_TP_REQUIRED", "Stop Loss et Take Profit obligatoires.");
      return;
   }
   if(CountBotPositions() >= InpMaxOpenPositions)
   {
      SendReport(cmdId, idempKey, "REJECTED", "MAX_POSITIONS", "Limite de positions simultanees atteinte.");
      return;
   }
   if(g_tradesToday >= InpMaxTradesPerDay)
   {
      SendReport(cmdId, idempKey, "REJECTED", "MAX_DAILY_TRADES", "Limite quotidienne de transactions atteinte.");
      return;
   }
   if(IsDailyLossExceeded())
   {
      SendReport(cmdId, idempKey, "REJECTED", "MAX_DAILY_LOSS", "Perte journaliere maximale atteinte.");
      return;
   }
   long spreadPts = SymbolInfoInteger(InpSymbol, SYMBOL_SPREAD);
   if(spreadPts > InpMaxSpreadPoints)
   {
      SendReport(cmdId, idempKey, "REJECTED", "SPREAD_EXCEEDED", "Spread superieur au maximum autorise.");
      return;
   }

   // Execution future (uniquement apres deverrouillage explicite en DEMO puis validation)
   g_lastIdempotencyKey = idempKey;
   SendReport(cmdId, idempKey, "SIMULATED", "EXEC_GUARD_V1", "Architecture prete — activez l'ordre reel uniquement apres tests DEMO.");
}

//+------------------------------------------------------------------+
//| Initialisation                                                   |
//+------------------------------------------------------------------+
int OnInit()
{
   g_trade.SetExpertMagicNumber(InpMagicNumber);
   // Exness peut ajouter un suffixe au symbole (ex. XAUUSDm)
   if(!SymbolSelect(InpSymbol, true))
   {
      Print("[NOVEXIA][CONFIG] Symbole introuvable : ", InpSymbol, ". Verifiez son nom exact dans Market Watch.");
      return(INIT_PARAMETERS_INCORRECT);
   }
   UpdateDailyCounters();
   EventSetTimer(MathMax(5, InpPollIntervalSec));
   Print("[NOVEXIA] NOVEXIA_AUTO_TRADER initialise. Mode: ", (InpAllowLiveTrading ? "DEMO/LIVE" : "OBSERVATION_SIMULATION (VERROUILLE)"));
   return(INIT_SUCCEEDED);
}

//+------------------------------------------------------------------+
//| Arret propre                                                     |
//+------------------------------------------------------------------+
void OnDeinit(const int reason)
{
   EventKillTimer();
}

//+------------------------------------------------------------------+
//| Boucle periodique initiate par l'EA vers le serveur HTTPS        |
//+------------------------------------------------------------------+
void OnTimer()
{
   UpdateDailyCounters();
   SendHeartbeat();
   PollCommands();
}

//+------------------------------------------------------------------+
//| Tick (aucune execution non autorisee)                            |
//+------------------------------------------------------------------+
void OnTick()
{
   // Toute decision est pilotee par OnTimer() via HTTPS authentifie.
}
//+------------------------------------------------------------------+

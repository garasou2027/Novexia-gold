package com.novexia.goldia.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import java.net.URI

/**
 * WebViewClient de production pour NOVEXIA GOLD IA.
 *
 * Rôle :
 * - Remplace définitivement l'écran brut Android "net::ERR_NAME_NOT_RESOLVED"
 *   par une page d'erreur sombre/or avec bouton « Réessayer ».
 * - Déclenche une reconnexion automatique dès que Wi-Fi ou 4G/5G revient.
 * - Refuse les redirections SSL invalides et n'autorise que l'URL HTTPS de
 *   production (jamais ais-pre-... / ais-dev-...).
 *
 * IMPORTANT :
 * Remplacez `PRODUCTION_URL` par l'URL HTTPS publique définitive issue du
 * déploiement Cloud Run / domaine personnalisé avant de compiler l'APK / AAB.
 */
class NovexiaWebViewClient(
    private val context: Context,
    private val productionUrl: String,
    private val webView: WebView,
) : WebViewClient() {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val allowedHost: String? = try {
        URI(productionUrl).host?.lowercase()
    } catch (_: Exception) {
        null
    }
    private var showingErrorPage = false
    private var connectivityCallback: ConnectivityManager.NetworkCallback? = null

    init {
        registerNetworkObserver()
    }

    fun unregister() {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        connectivityCallback?.let { cb ->
            try {
                cm?.unregisterNetworkCallback(cb)
            } catch (_: Exception) {
                // Already unregistered
            }
        }
        connectivityCallback = null
    }

    private fun registerNetworkObserver() {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return
        val req = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                mainHandler.post {
                    if (showingErrorPage) {
                        showingErrorPage = false
                        webView.loadUrl(productionUrl)
                    }
                }
            }
        }
        try {
            cm.registerNetworkCallback(req, cb)
            connectivityCallback = cb
        } catch (_: Exception) {
            connectivityCallback = null
        }
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url ?: return false
        val scheme = uri.scheme?.lowercase() ?: return true
        if (scheme != "https") return true
        val host = uri.host?.lowercase() ?: return true
        // Keep internal production host inside WebView; ignore/delegate unexpected hosts safely
        return allowedHost != null && host != allowedHost
    }

    override fun onPageFinished(view: WebView, url: String) {
        super.onPageFinished(view, url)
        if (url.startsWith("https://")) {
            showingErrorPage = false
        }
    }

    override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError,
    ) {
        if (!request.isForMainFrame) return
        val code = error.errorCode
        val offline = code == ERROR_HOST_LOOKUP || code == ERROR_CONNECT || code == ERROR_IO
        showBrandedErrorPage(
            view,
            title = if (offline) "Connexion temporairement interrompue" else "Serveur indisponible",
            message = if (offline) {
                "Vérifiez votre connexion Wi-Fi ou mobile. NOVEXIA GOLD IA se reconnectera automatiquement dès le retour du réseau."
            } else {
                "Le serveur NOVEXIA GOLD IA ne répond pas pour le moment. Appuyez sur Réessayer dans quelques secondes."
            },
        )
    }

    override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse,
    ) {
        if (!request.isForMainFrame) return
        if (errorResponse.statusCode >= 500) {
            showBrandedErrorPage(
                view,
                title = "Maintenance ou indisponibilité temporaire",
                message = "Nos serveurs rencontrent une interruption momentanée. Réessayez dans quelques instants.",
            )
        }
    }

    override fun onReceivedSslError(
        view: WebView,
        handler: SslErrorHandler,
        error: SslError,
    ) {
        // Never bypass SSL verification in production
        handler.cancel()
        showBrandedErrorPage(
            view,
            title = "Connexion sécurisée impossible",
            message = "Le certificat HTTPS du serveur n'a pas pu être validé. Vérifiez la date de votre appareil ou réessayez plus tard.",
        )
    }

    private fun showBrandedErrorPage(view: WebView, title: String, message: String) {
        showingErrorPage = true
        val safeUrl = productionUrl.replace("\"", "&quot;")
        val html = """
            <!doctype html>
            <html lang="fr">
            <head>
              <meta charset="utf-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1" />
              <title>NOVEXIA GOLD IA</title>
              <style>
                body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
                  background:#06080D; color:#E6E9EF; font-family:system-ui,-apple-system,sans-serif; padding:24px; box-sizing:border-box; }
                .card { width:100%; max-width:380px; background:#0D1119; border:1px solid rgba(255,255,255,.12);
                  border-radius:20px; padding:28px; text-align:center; }
                .logo { width:44px; height:44px; border-radius:12px; background:#D4AF37; color:#06080D;
                  font-weight:900; font-size:20px; line-height:44px; margin:0 auto 18px; }
                h1 { font-size:20px; margin:0 0 10px; color:#FFFFFF; }
                p { font-size:14px; line-height:1.55; color:#94A3B8; margin:0 0 22px; }
                a { display:block; width:100%; padding:13px 16px; border-radius:12px; background:#D4AF37;
                  color:#06080D; font-weight:800; font-size:14px; text-decoration:none; box-sizing:border-box; }
              </style>
            </head>
            <body>
              <div class="card">
                <div class="logo">N</div>
                <h1>$title</h1>
                <p>$message</p>
                <a href="$safeUrl">Réessayer</a>
              </div>
            </body>
            </html>
        """.trimIndent()
        view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
    }
}

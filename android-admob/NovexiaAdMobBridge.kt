package com.novexia.goldia.admob

import android.app.Activity
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.FrameLayout
import com.google.android.gms.ads.AdError
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.AdSize
import com.google.android.gms.ads.AdView
import com.google.android.gms.ads.FullScreenContentCallback
import com.google.android.gms.ads.LoadAdError
import com.google.android.gms.ads.MobileAds
import com.google.android.gms.ads.interstitial.InterstitialAd
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback
import com.google.android.gms.ads.rewarded.RewardedAd
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback
import com.google.android.gms.ads.rewarded.ServerSideVerificationOptions
import com.google.android.ump.ConsentInformation
import com.google.android.ump.ConsentRequestParameters
import com.google.android.ump.UserMessagingPlatform

/**
 * Pont natif Android officiel pour NOVEXIA XAUUSD PRO AI.
 * Utilise exclusivement Google Mobile Ads SDK et Google UMP (consentement RGPD).
 *
 * Enregistrement dans votre MainActivity :
 *   webView.settings.javaScriptEnabled = true
 *   val bridge = NovexiaAdMobBridge(this, webView, bannerContainer)
 *   webView.addJavascriptInterface(bridge, "NovexiaAdMobNative")
 *
 * Puis injectez le wrapper JS window.NovexiaAdMobBridge après le chargement de la page
 * (voir README.md).
 */
class NovexiaAdMobBridge(
    private val activity: Activity,
    private val webView: WebView,
    private val bannerContainer: FrameLayout,
) {
    private var sdkInitialized = false
    private var bannerView: AdView? = null
    private var interstitialAd: InterstitialAd? = null
    private var rewardedAd: RewardedAd? = null
    private var consentInformation: ConsentInformation =
        UserMessagingPlatform.getConsentInformation(activity)

    @JavascriptInterface
    fun init(appId: String, useTestMode: Boolean) {
        if (sdkInitialized) return
        activity.runOnUiThread {
            if (!consentInformation.canRequestAds()) {
                return@runOnUiThread
            }
            MobileAds.initialize(activity) {
                sdkInitialized = true
            }
        }
    }

    @JavascriptInterface
    fun requestConsent(callbackId: String) {
        activity.runOnUiThread {
            val params = ConsentRequestParameters.Builder().build()
            consentInformation.requestConsentInfoUpdate(
                activity,
                params,
                {
                    UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity) {
                        val choice = if (consentInformation.canRequestAds()) "GRANTED" else "DECLINED"
                        dispatchJsCallback(callbackId, "{\"choice\":\"$choice\"}")
                    }
                },
                {
                    dispatchJsCallback(callbackId, "{\"choice\":\"UNKNOWN\"}")
                },
            )
        }
    }

    @JavascriptInterface
    fun showBanner(adUnitId: String) {
        activity.runOnUiThread {
            if (!consentInformation.canRequestAds()) return@runOnUiThread
            if (bannerView != null) {
                bannerView?.visibility = android.view.View.VISIBLE
                return@runOnUiThread
            }
            val adView = AdView(activity)
            adView.adUnitId = adUnitId
            adView.setAdSize(computeAdaptiveBannerSize())

            val lp = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
            )
            bannerContainer.removeAllViews()
            bannerContainer.addView(adView, lp)
            bannerContainer.visibility = android.view.View.VISIBLE
            bannerView = adView
            adView.loadAd(AdRequest.Builder().build())
        }
    }

    @JavascriptInterface
    fun hideBanner() {
        activity.runOnUiThread {
            bannerView?.visibility = android.view.View.GONE
            bannerContainer.visibility = android.view.View.GONE
        }
    }

    @JavascriptInterface
    fun loadAndShowInterstitial(adUnitId: String, callbackId: String) {
        activity.runOnUiThread {
            if (!consentInformation.canRequestAds()) {
                dispatchJsCallback(callbackId, "false")
                return@runOnUiThread
            }
            InterstitialAd.load(
                activity,
                adUnitId,
                AdRequest.Builder().build(),
                object : InterstitialAdLoadCallback() {
                    override fun onAdLoaded(ad: InterstitialAd) {
                        interstitialAd = ad
                        ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                            override fun onAdDismissedFullScreenContent() {
                                interstitialAd = null
                            }
                            override fun onAdFailedToShowFullScreenContent(error: AdError) {
                                interstitialAd = null
                            }
                        }
                        ad.show(activity)
                        dispatchJsCallback(callbackId, "true")
                    }

                    override fun onAdFailedToLoad(error: LoadAdError) {
                        interstitialAd = null
                        dispatchJsCallback(callbackId, "false")
                    }
                },
            )
        }
    }

    @JavascriptInterface
    fun isRewardedAvailable(): Boolean {
        return rewardedAd != null
    }

    @JavascriptInterface
    fun preloadRewarded(adUnitId: String, callbackId: String) {
        activity.runOnUiThread {
            if (!consentInformation.canRequestAds()) {
                dispatchJsCallback(callbackId, "{\"available\":false}")
                return@runOnUiThread
            }
            if (rewardedAd != null) {
                dispatchJsCallback(callbackId, "{\"available\":true}")
                return@runOnUiThread
            }
            RewardedAd.load(
                activity,
                adUnitId,
                AdRequest.Builder().build(),
                object : RewardedAdLoadCallback() {
                    override fun onAdLoaded(ad: RewardedAd) {
                        rewardedAd = ad
                        dispatchJsCallback(callbackId, "{\"available\":true}")
                    }

                    override fun onAdFailedToLoad(error: LoadAdError) {
                        rewardedAd = null
                        dispatchJsCallback(callbackId, "{\"available\":false}")
                    }
                },
            )
        }
    }

    @JavascriptInterface
    fun loadAndShowRewarded(adUnitId: String, userId: String, customData: String, callbackId: String) {
        activity.runOnUiThread {
            if (!consentInformation.canRequestAds()) {
                dispatchJsCallback(callbackId, "{\"rewarded\":false,\"error\":\"CONSENT_REQUIRED\"}")
                return@runOnUiThread
            }

            val showLoadedAd: (RewardedAd) -> Unit = { ad ->
                // Bind official AdMob Server-Side Verification (SSV) metadata so Google signs
                // user_id + custom_data + unique transaction_id and calls your SSV backend URL.
                if (userId.isNotBlank()) {
                    val ssvOptions = ServerSideVerificationOptions.Builder()
                        .setUserId(userId)
                        .setCustomData(customData)
                        .build()
                    ad.setServerSideVerificationOptions(ssvOptions)
                }
                var earned = false
                ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                    override fun onAdDismissedFullScreenContent() {
                        rewardedAd = null
                        dispatchJsCallback(callbackId, "{\"rewarded\":$earned}")
                    }
                    override fun onAdFailedToShowFullScreenContent(error: AdError) {
                        rewardedAd = null
                        dispatchJsCallback(callbackId, "{\"rewarded\":false,\"error\":\"SHOW_FAILED\"}")
                    }
                }
                ad.show(activity) {
                    earned = true
                }
            }

            val cached = rewardedAd
            if (cached != null) {
                showLoadedAd(cached)
                return@runOnUiThread
            }

            RewardedAd.load(
                activity,
                adUnitId,
                AdRequest.Builder().build(),
                object : RewardedAdLoadCallback() {
                    override fun onAdLoaded(ad: RewardedAd) {
                        rewardedAd = ad
                        showLoadedAd(ad)
                    }

                    override fun onAdFailedToLoad(error: LoadAdError) {
                        rewardedAd = null
                        dispatchJsCallback(callbackId, "{\"rewarded\":false,\"error\":\"LOAD_FAILED\"}")
                    }
                },
            )
        }
    }

    private fun computeAdaptiveBannerSize(): AdSize {
        val display = activity.windowManager.defaultDisplay
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        display.getMetrics(metrics)
        val density = metrics.density
        val adWidth = (metrics.widthPixels / density).toInt()
        return AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(activity, adWidth)
    }

    private fun dispatchJsCallback(callbackId: String, jsonPayload: String) {
        val safeId = callbackId.replace("\"", "")
        webView.post {
            webView.evaluateJavascript(
                "window.__novexiaAdMobResolve && window.__novexiaAdMobResolve(\"$safeId\", $jsonPayload);",
                null,
            )
        }
    }

    fun destroy() {
        bannerView?.destroy()
        bannerView = null
        interstitialAd = null
        rewardedAd = null
    }
}

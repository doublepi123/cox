package dev.doublepi.cox.mobile

import android.graphics.Bitmap
import android.graphics.Color
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.util.Locale

internal val PREFLIGHT_PATHS = setOf("/.well-known/t3/environment", "/api/auth/session")

internal fun validatePreflightTarget(identity: WorkspaceIdentity, requestUrl: String): URI {
    val uri = URI(requestUrl)
    require(identity.permits(requestUrl) && canonicalOrigin(requestUrl) == identity.origin)
    require(uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null)
    require(uri.rawPath in PREFLIGHT_PATHS)
    return uri
}

internal class WorkspacePreflight(
    private val plugin: CoxWorkspaceWebViewPlugin,
    private val evictPooledView: (String) -> Unit,
    private val restoreLauncherBars: () -> Unit,
) {
    private var signInOverlay: FrameLayout? = null
    private var signInWebView: WebView? = null
    private var backCallback: OnBackPressedCallback? = null
    internal val hasActiveSignIn: Boolean
        get() = signInOverlay != null

    private fun verifyLauncherCaller() {
        val page = URI(plugin.bridge.webView.url ?: "")
        require(page.scheme == "https" && page.host == "localhost")
    }

    fun requestProfileUrl(call: PluginCall) {
        plugin.activity.runOnUiThread {
            try {
                verifyLauncherCaller()
                val identity = WorkspaceIdentity.parse(
                    requireNotNull(call.getString("profileId")),
                    requireNotNull(call.getString("origin")),
                    call.getBoolean("allowInsecureHttp", false) == true,
                )
                val requestUrl = requireNotNull(call.getString("url"))
                val targetUri = validatePreflightTarget(identity, requestUrl)
                val cookieHeader = if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                    ProfileStore.getInstance().getOrCreateProfile(identity.profileName)
                        .cookieManager.getCookie(requestUrl)
                } else null
                Thread {
                    try {
                        val connection = targetUri.toURL().openConnection()
                        require(connection is HttpURLConnection)
                        val payload = try {
                            connection.instanceFollowRedirects = false
                            connection.connectTimeout = 15_000
                            connection.readTimeout = 15_000
                            connection.requestMethod = "GET"
                            connection.setRequestProperty("Accept", "application/json")
                            if (!cookieHeader.isNullOrBlank()) {
                                connection.setRequestProperty("Cookie", cookieHeader)
                            }
                            val status = connection.responseCode
                            val headers = JSObject()
                            for ((key, values) in connection.headerFields) {
                                if (key == null || key.equals("set-cookie", ignoreCase = true)) continue
                                headers.put(key.lowercase(Locale.ROOT), values.joinToString(", "))
                            }
                            val body = if (status in 300..399) "" else {
                                val stream = if (status >= 400) connection.errorStream else connection.inputStream
                                stream?.use { input ->
                                    val bytes = input.readNBytes(1_000_001)
                                    String(bytes, Charsets.UTF_8)
                                } ?: ""
                            }
                            JSObject().put("status", status).put("headers", headers).put("body", body)
                        } finally {
                            connection.disconnect()
                        }
                        plugin.activity.runOnUiThread { call.resolve(payload) }
                    } catch (error: Exception) {
                        plugin.activity.runOnUiThread {
                            call.reject("The server could not be reached.", "network_error", error)
                        }
                    }
                }.start()
            } catch (error: Exception) {
                call.reject("Invalid preflight request.", "invalid_request", error)
            }
        }
    }

    fun signInToGateway(call: PluginCall) {
        plugin.activity.runOnUiThread {
            try {
                verifyLauncherCaller()
                require(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE))
                val identity = WorkspaceIdentity.parse(
                    requireNotNull(call.getString("profileId")),
                    requireNotNull(call.getString("origin")),
                    false,
                )
                require(identity.origin.startsWith("https://"))
                closeSignIn()
                evictPooledView(identity.profileName)
                val activity = plugin.activity
                val profile = ProfileStore.getInstance().getOrCreateProfile(identity.profileName)
                val webView = WebView(activity)
                WebViewCompat.setProfile(webView, identity.profileName)
                check(WebViewCompat.getProfile(webView).name == identity.profileName)
                webView.settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    allowFileAccess = false
                    allowContentAccess = false
                    setSupportMultipleWindows(false)
                    javaScriptCanOpenWindowsAutomatically = false
                }
                webView.webChromeClient = object : WebChromeClient() {
                    override fun onCreateWindow(
                        view: WebView,
                        isDialog: Boolean,
                        isUserGesture: Boolean,
                        resultMsg: android.os.Message,
                    ): Boolean = false
                }
                val isZh = Locale.getDefault().language.lowercase(Locale.ROOT).startsWith("zh")
                val mainFailureText = if (isZh) {
                    "登录页面加载失败，请检查网络连接后重试。"
                } else {
                    "Sign-in page failed to load. Check your connection and try again."
                }
                val challengeFailureText = if (isZh) {
                    "人机验证资源加载失败，请检查网络连接后重试。"
                } else {
                    "Verification resources failed to load. Check your connection and try again."
                }
                val verificationRequiredText = if (isZh) {
                    "请完成人机验证后继续。"
                } else {
                    "Complete the verification to continue."
                }
                var settled = false
                var failedMainUrl: String? = null
                var erroredMainUrl: String? = null
                var challengedMainUrl: String? = null
                var statusView: TextView? = null
                val showStatus = { message: String ->
                    statusView?.let { view ->
                        view.text = message
                        view.visibility = View.VISIBLE
                    }
                }
                val finish = { errorCode: String?, errorMessage: String? ->
                    if (!settled) {
                        settled = true
                        profile.cookieManager.flush()
                        closeSignIn()
                        if (errorCode == null) call.resolve()
                        else call.reject(errorMessage ?: "Cloudflare Access sign-in failed.", errorCode)
                    }
                }
                webView.webViewClient = object : WebViewClient() {
                    private fun permitsHttps(url: String): Boolean {
                        val uri = try { URI(url) } catch (_: Exception) { return false }
                        return uri.scheme?.lowercase(Locale.ROOT) == "https" &&
                            uri.host != null && uri.rawUserInfo == null
                    }

                    private fun permitsSubframe(url: String): Boolean =
                        permitsHttps(url) || (!settled && isGatewayFrameDocument(url))

                    private fun blocked(): WebResourceResponse = WebResourceResponse(
                        "text/plain", "UTF-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0))
                    )

                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url.toString()
                        if (request.isForMainFrame) return !permitsHttps(url)
                        return !permitsSubframe(url)
                    }

                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                        val url = request.url.toString()
                        if (request.isForMainFrame) {
                            if (permitsHttps(url)) return null
                            return blocked()
                        }
                        if (permitsSubframe(url)) return null
                        return blocked()
                    }

                    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                        failedMainUrl = null
                        erroredMainUrl = null
                        challengedMainUrl = null
                        statusView?.let { view ->
                            view.text = ""
                            view.visibility = View.GONE
                        }
                        if (!permitsHttps(url)) view.stopLoading()
                    }

                    override fun onReceivedError(
                        view: WebView,
                        request: WebResourceRequest,
                        error: WebResourceError,
                    ) {
                        if (request.isForMainFrame) {
                            failedMainUrl = request.url.toString()
                            showStatus(mainFailureText)
                            Log.w("CoxMobile", "Cloudflare Access sign-in page failed to load (${error.errorCode})")
                        } else if (isCloudflareChallengeResource(request.url.toString())) {
                            showStatus(challengeFailureText)
                            Log.w("CoxMobile", "Cloudflare Access verification resource failed to load (${error.errorCode})")
                        }
                    }

                    override fun onReceivedHttpError(
                        view: WebView,
                        request: WebResourceRequest,
                        errorResponse: WebResourceResponse,
                    ) {
                        val url = request.url.toString()
                        if (request.isForMainFrame) {
                            if (errorResponse.statusCode >= 400) erroredMainUrl = url
                            if (isCloudflareChallengeResponse(errorResponse.responseHeaders)) {
                                challengedMainUrl = url
                                showStatus(verificationRequiredText)
                                Log.w("CoxMobile", "Cloudflare Access challenge page returned for the main frame")
                            } else if (errorResponse.statusCode >= 500) {
                                showStatus(mainFailureText)
                                Log.w("CoxMobile", "Cloudflare Access sign-in page returned HTTP ${errorResponse.statusCode}")
                            }
                        } else if (isCloudflareChallengeResource(url) && errorResponse.statusCode >= 500) {
                            showStatus(challengeFailureText)
                            Log.w("CoxMobile", "Cloudflare Access verification resource returned HTTP ${errorResponse.statusCode}")
                        }
                    }

                    override fun onPageFinished(view: WebView, url: String) {
                        if (settled || view.url != url || failedMainUrl == url ||
                            erroredMainUrl == url || challengedMainUrl == url) return
                        if (!isGatewayOriginReturn(url, identity)) return
                        finish(null, null)
                    }
                }
                val density = activity.resources.displayMetrics.density
                val pad = (12 * density).toInt()
                val headerColor = Color.parseColor("#151518")
                webView.setBackgroundColor(headerColor)
                val header = LinearLayout(activity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setBackgroundColor(headerColor)
                    setPadding(pad, (8 * density).toInt(), pad, (8 * density).toInt())
                }
                header.addView(TextView(activity).apply {
                    text = "Cloudflare Access"
                    setTextColor(Color.parseColor("#F5F5F5"))
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                }, LinearLayout.LayoutParams(0, -2, 1f))
                header.addView(TextView(activity).apply {
                    text = if (isZh) "取消" else "Cancel"
                    gravity = Gravity.CENTER
                    minHeight = (34 * density).toInt()
                    setPadding((14 * density).toInt(), 0, (14 * density).toInt(), 0)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                    WorkspaceChrome.styleCapsuleControl(this, false)
                    setOnClickListener { finish("gateway_cancelled", "Cloudflare Access sign-in was cancelled.") }
                })
                val status = TextView(activity).apply {
                    setTextColor(Color.parseColor("#FCA5A5"))
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                    setBackgroundColor(Color.parseColor("#2A1618"))
                    setPadding(pad, (8 * density).toInt(), pad, (8 * density).toInt())
                    visibility = View.GONE
                }
                statusView = status
                val layout = LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(header, LinearLayout.LayoutParams(-1, -2))
                    addView(status, LinearLayout.LayoutParams(-1, -2))
                    addView(webView, LinearLayout.LayoutParams(-1, 0, 1f))
                }
                val root = FrameLayout(activity).apply {
                    setBackgroundColor(headerColor)
                    fitsSystemWindows = false
                    isClickable = true
                    addView(layout, FrameLayout.LayoutParams(-1, -1))
                }
                WorkspaceChrome.applySystemBars(activity, headerColor)
                if (activity is ComponentActivity) {
                    val callback = object : OnBackPressedCallback(true) {
                        override fun handleOnBackPressed() {
                            if (webView.canGoBack()) webView.goBack()
                            else finish("gateway_cancelled", "Cloudflare Access sign-in was cancelled.")
                        }
                    }
                    activity.onBackPressedDispatcher.addCallback(activity, callback)
                    backCallback = callback
                }
                signInWebView = webView
                signInOverlay = root
                activity.addContentView(root, ViewGroup.LayoutParams(-1, -1))
                webView.loadUrl(identity.origin)
            } catch (error: Exception) {
                closeSignIn()
                call.reject("Cloudflare Access sign-in could not be opened.", "gateway_unavailable", error)
            }
        }
    }

    fun closeSignIn() {
        val hadOverlay = signInOverlay != null
        backCallback?.remove()
        backCallback = null
        signInWebView?.let { view ->
            (view.parent as? ViewGroup)?.removeView(view)
            view.stopLoading()
            view.destroy()
        }
        signInWebView = null
        signInOverlay?.let { root ->
            root.removeAllViews()
            (root.parent as? ViewGroup)?.removeView(root)
        }
        signInOverlay = null
        if (hadOverlay) {
            restoreLauncherBars()
        }
    }
}

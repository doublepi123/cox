package dev.doublepi.cox.mobile

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONTokener
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI

@CapacitorPlugin(name = "CoxLauncherUpdates")
class CoxLauncherUpdatesPlugin : Plugin() {
    @PluginMethod
    fun getInstalledClient(call: PluginCall) {
        activity.runOnUiThread {
            try {
                requireLauncher()
                val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    context.packageManager.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    context.packageManager.getPackageInfo(context.packageName, 0)
                }
                val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    info.longVersionCode
                } else {
                    info.versionCode.toLong()
                }
                val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
                } else {
                    @Suppress("DEPRECATION")
                    context.packageManager.getInstallerPackageName(context.packageName)
                }
                val channel = when {
                    (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 -> "unknown"
                    installer == null || installer == "com.android.vending" || installer in APK_INSTALLERS -> "android"
                    else -> "unknown"
                }
                call.resolve(JSObject().put("channel", channel).put("version", info.versionName ?: "")
                    .put("build", versionCode.toString()))
            } catch (error: Exception) {
                call.reject("Installed client information is unavailable.", "updates_unavailable", error)
            }
        }
    }

    @PluginMethod
    fun fetchClientManifest(call: PluginCall) {
        val owner = activity
        owner.runOnUiThread {
            try {
                requireLauncher()
            } catch (error: Exception) {
                call.reject("The launcher cannot fetch updates.", "updates_unavailable", error)
                return@runOnUiThread
            }
            Thread {
                try {
                    var target = URI(MANIFEST_URL)
                    var redirects = 0
                    var body: ByteArray? = null
                    while (body == null) {
                        require(target.scheme == "https" && target.host in ALLOWED_HOSTS && target.rawUserInfo == null)
                        val connection = target.toURL().openConnection() as HttpURLConnection
                        try {
                            connection.instanceFollowRedirects = false
                            connection.connectTimeout = 15_000
                            connection.readTimeout = 20_000
                            connection.requestMethod = "GET"
                            connection.setRequestProperty("Accept", "application/json")
                            val status = connection.responseCode
                            if (status in 300..399) {
                                require(redirects++ < MAX_REDIRECTS)
                                target = target.resolve(requireNotNull(connection.getHeaderField("Location")))
                            } else {
                                require(status in 200..299)
                                body = connection.inputStream.use(::readLimited)
                                require(body!!.size <= MAX_MANIFEST_BYTES)
                            }
                        } finally {
                            connection.disconnect()
                        }
                    }
                    val manifest = JSONTokener(String(requireNotNull(body), Charsets.UTF_8)).nextValue()
                    owner.runOnUiThread { call.resolve(JSObject().put("manifest", manifest)) }
                } catch (error: Exception) {
                    owner.runOnUiThread {
                        call.reject("The update manifest could not be fetched.", "updates_unavailable", error)
                    }
                }
            }.start()
        }
    }

    @PluginMethod
    fun openPrivacyPolicy(call: PluginCall) {
        activity.runOnUiThread {
            try {
                requireLauncher()
                val view = Intent(Intent.ACTION_VIEW, Uri.parse(PRIVACY_POLICY_URL)).addCategory(Intent.CATEGORY_BROWSABLE)
                activity.startActivity(view)
                call.resolve()
            } catch (error: Exception) {
                call.reject("The privacy policy could not be opened.", "privacy_unavailable", error)
            }
        }
    }

    @PluginMethod
    fun openClientRelease(call: PluginCall) {
        activity.runOnUiThread {
            try {
                requireLauncher()
                val channel = requireNotNull(call.getString("channel"))
                require(channel in setOf("android", "testflight", "sideload", "unknown"))
                val version = call.getString("version") ?: ""
                val url = if (channel == "unknown") {
                    ALIAS_RELEASE_URL
                } else {
                    require(VERSION.matches(version))
                    "https://github.com/doublepi123/cox/releases/tag/mobile-v$version"
                }
                val view = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
                activity.startActivity(view)
                call.resolve()
            } catch (error: Exception) {
                call.reject("The official Cox Mobile release page could not be opened.", "updates_unavailable", error)
            }
        }
    }

    private fun requireLauncher() {
        val page = URI(bridge.webView.url ?: "")
        require(page.scheme == "https" && page.host == "localhost")
    }

    private fun readLimited(input: InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8_192)
        while (output.size() <= MAX_MANIFEST_BYTES) {
            val count = input.read(buffer, 0, minOf(buffer.size, MAX_MANIFEST_BYTES + 1 - output.size()))
            if (count < 0) break
            output.write(buffer, 0, count)
        }
        return output.toByteArray()
    }

    private companion object {
        const val PRIVACY_POLICY_URL = "https://doublepi.dev/cox/privacy/"
        const val MANIFEST_URL = "https://github.com/doublepi123/cox/releases/download/cox-mobile-latest/mobile-updates.json"
        const val ALIAS_RELEASE_URL = "https://github.com/doublepi123/cox/releases/tag/cox-mobile-latest"
        const val MAX_MANIFEST_BYTES = 1_048_576
        const val MAX_REDIRECTS = 5
        val ALLOWED_HOSTS = setOf("github.com", "release-assets.githubusercontent.com")
        val APK_INSTALLERS = setOf(
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
            "com.android.permissioncontroller",
        )
        val VERSION = Regex("[0-9]+\\.[0-9]+\\.[0-9]+")
    }
}

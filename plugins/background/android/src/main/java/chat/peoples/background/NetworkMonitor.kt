// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppState.kt
// (registerActiveNetworkListener, registerValidatedInternetListener) and state/ValidatedInternetNetworkTracker.kt
// (providesValidatedNonVpnInternet, networkTypesFor)
package chat.peoples.background

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest

/**
 * Passes Android's network callbacks to Rust, which decides what they mean
 * (core/crates/domain/src/notify/background/network.rs). One per process, for the app and the service alike.
 */
internal object NetworkMonitor {
    internal const val INTERNET = 1
    internal const val VALIDATED = 2
    internal const val NOT_VPN = 4
    internal const val WIFI = 8
    internal const val CELLULAR = 16
    internal const val NOT_METERED = 32

    private var started = false

    /** Registers both callbacks once, and seeds Rust with what there is now. Callbacks wait for the seed. */
    @Synchronized
    fun start(context: Context) {
        if (started) return
        val manager = context.applicationContext.getSystemService(ConnectivityManager::class.java) ?: return
        val registered =
            runCatching {
                manager.registerDefaultNetworkCallback(defaultCallback)
                val request =
                    NetworkRequest
                        .Builder()
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                        .build()
                manager.registerNetworkCallback(request, validatedCallback)
            }.isSuccess
        if (!registered) return
        started = true
        seed(manager)
    }

    private fun seed(manager: ConnectivityManager) {
        val default = manager.activeNetwork
        val defaultCapabilities = default?.let { manager.getNetworkCapabilities(it) }
        @Suppress("DEPRECATION")
        val validated =
            manager.allNetworks
                .filter { network -> manager.getNetworkCapabilities(network)?.let(::validatedNonVpnInternet) == true }
                .map { it.networkHandle }
                .toLongArray()
        BackgroundNative.networkSeed(
            defaultHandle = if (defaultCapabilities == null) 0L else default.networkHandle,
            defaultCapabilities = defaultCapabilities?.let(::bits) ?: 0,
            validated = validated,
        )
    }

    internal fun validatedNonVpnInternet(capabilities: NetworkCapabilities): Boolean =
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)

    internal fun bits(capabilities: NetworkCapabilities): Int {
        var bits = 0
        if (capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) bits = bits or INTERNET
        if (capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) bits = bits or VALIDATED
        if (capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) bits = bits or NOT_VPN
        if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) bits = bits or WIFI
        if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) bits = bits or CELLULAR
        if (capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) bits = bits or NOT_METERED
        return bits
    }

    private val defaultCallback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                synchronized(NetworkMonitor) { BackgroundNative.defaultAvailable(network.networkHandle) }
            }

            override fun onCapabilitiesChanged(
                network: Network,
                networkCapabilities: NetworkCapabilities,
            ) {
                synchronized(NetworkMonitor) {
                    BackgroundNative.defaultCapabilities(network.networkHandle, bits(networkCapabilities))
                }
            }

            override fun onLost(network: Network) {
                synchronized(NetworkMonitor) {
                    // Android may name the next default before it tells the loss of the last one.
                    BackgroundNative.defaultLost(network.networkHandle, 0L)
                }
            }
        }

    private val validatedCallback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(
                network: Network,
                networkCapabilities: NetworkCapabilities,
            ) {
                synchronized(NetworkMonitor) {
                    BackgroundNative.validatedChanged(network.networkHandle, validatedNonVpnInternet(networkCapabilities))
                }
            }

            override fun onLost(network: Network) {
                synchronized(NetworkMonitor) { BackgroundNative.validatedLost(network.networkHandle) }
            }
        }
}

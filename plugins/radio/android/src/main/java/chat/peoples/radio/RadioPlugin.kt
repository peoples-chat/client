// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043). White Noise has no radio.
package chat.peoples.radio

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.pm.PackageManager
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.concurrent.ConcurrentHashMap

@InvokeArg
internal class ScanArgs {
    var durationMs: Long = 5_000
}

@InvokeArg
internal class AddressArgs {
    lateinit var address: String
}

@InvokeArg
internal class ConnectArgs {
    lateinit var address: String
    var mtu: Int = 512
    lateinit var events: Channel
}

@InvokeArg
internal class WriteArgs {
    lateinit var address: String
    lateinit var value: IntArray
}

@InvokeArg
internal class LogArgs {
    lateinit var line: String
}

/** The tag the radio log's lines go to logcat with (#498). */
internal const val LOG_TAG = "PeoplesRadio"

@InvokeArg
internal class KeepArgs {
    var keep: Boolean = false
}

@InvokeArg
internal class UsbNameArgs {
    lateinit var name: String
}

@InvokeArg
internal class UsbOpenArgs {
    lateinit var name: String
    var ask: Boolean = false
    lateinit var events: Channel
}

@InvokeArg
internal class UsbWriteArgs {
    lateinit var name: String
    lateinit var value: IntArray
}

/**
 * MeshCore radios over Bluetooth Low Energy: the scan, the paired devices, the link to one, and the foreground service.
 * Only Rust calls these (plugins/radio/src/lib.rs). Each asks for the permission it needs when it is needed: nearby devices
 * (BLUETOOTH_SCAN, never for the location, and BLUETOOTH_CONNECT) from Android 12, and the precise location for a scan
 * before that; nothing else on older Androids, where Bluetooth is granted at install. A radio on the USB port (#1072)
 * needs no permission of the app's own: the system asks the user about each device when it is opened (`usbOpen`).
 */
@TauriPlugin(
    permissions = [
        Permission(
            strings = [Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT],
            alias = RadioPolicy.NEARBY_DEVICES,
        ),
        Permission(strings = [Manifest.permission.ACCESS_FINE_LOCATION], alias = RadioPolicy.LOCATION),
    ],
)
@SuppressLint("MissingPermission")
class RadioPlugin(private val activity: Activity) : Plugin(activity) {
    private val main = Handler(Looper.getMainLooper())

    private val adapter: BluetoothAdapter?
        get() =
            if (activity.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) {
                activity.getSystemService(BluetoothManager::class.java)?.adapter
            } else {
                null
            }

    @Command
    fun scan(invoke: Invoke) {
        val alias = RadioPolicy.scanAlias(Build.VERSION.SDK_INT)
        if (getPermissionState(alias) == PermissionState.GRANTED) {
            startScan(invoke)
        } else {
            requestPermissionForAlias(alias, invoke, "scanAnswered")
        }
    }

    @PermissionCallback
    fun scanAnswered(invoke: Invoke) {
        if (getPermissionState(RadioPolicy.scanAlias(Build.VERSION.SDK_INT)) == PermissionState.GRANTED) {
            startScan(invoke)
        } else {
            invoke.reject("the app may not look for nearby devices", RadioPolicy.NO_PERMISSION)
        }
    }

    private fun startScan(invoke: Invoke) {
        val adapter = usableAdapter(invoke) ?: return
        val scanner = adapter.bluetoothLeScanner
        if (scanner == null) {
            invoke.reject("Bluetooth is off", RadioPolicy.BLUETOOTH_OFF)
            return
        }
        val duration = invoke.parseArgs(ScanArgs::class.java).durationMs.coerceIn(1_000, 30_000)
        val found = ConcurrentHashMap<String, JSObject>()
        val callback =
            object : ScanCallback() {
                override fun onScanResult(
                    callbackType: Int,
                    result: ScanResult,
                ) {
                    val record = result.scanRecord
                    val name = record?.deviceName ?: result.device.name
                    if (!RadioPolicy.isRadio(record?.serviceUuids?.map { it.uuid }, name)) return
                    val radio = JSObject()
                    radio.put("address", result.device.address)
                    if (name != null) radio.put("name", name)
                    radio.put("rssi", result.rssi)
                    found[result.device.address] = radio
                }

                override fun onBatchScanResults(results: MutableList<ScanResult>) {
                    for (result in results) onScanResult(0, result)
                }

                override fun onScanFailed(errorCode: Int) {
                    main.post { invoke.reject("the scan failed ($errorCode)", RadioPolicy.LINK) }
                }
            }
        // No filter: some radios name the service only in their scan response. The radio is recognised in the callback.
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        try {
            scanner.startScan(null, settings, callback)
        } catch (error: SecurityException) {
            invoke.reject("the app may not look for nearby devices", RadioPolicy.NO_PERMISSION)
            return
        }
        main.postDelayed({
            runCatching { scanner.stopScan(callback) }
            val radios = JSArray()
            for (radio in found.values) radios.put(radio)
            val answer = JSObject()
            answer.put("radios", radios)
            invoke.resolve(answer)
        }, duration)
    }

    @Command
    fun bonded(invoke: Invoke) {
        withConnectPermission(invoke) {
            val adapter = usableAdapter(invoke) ?: return@withConnectPermission
            val devices = JSArray()
            for (device in adapter.bondedDevices.orEmpty()) {
                if (device.type == BluetoothDevice.DEVICE_TYPE_CLASSIC) continue
                val entry = JSObject()
                entry.put("address", device.address)
                device.name?.let { entry.put("name", it) }
                devices.put(entry)
            }
            val answer = JSObject()
            answer.put("devices", devices)
            invoke.resolve(answer)
        }
    }

    @Command
    fun connect(invoke: Invoke) {
        withConnectPermission(invoke) {
            val adapter = usableAdapter(invoke) ?: return@withConnectPermission
            val args = invoke.parseArgs(ConnectArgs::class.java)
            if (!BluetoothAdapter.checkBluetoothAddress(args.address)) {
                invoke.reject("not a Bluetooth address", RadioPolicy.LINK)
                return@withConnectPermission
            }
            // A link that is still open to this radio goes first.
            connections.remove(args.address)?.close()
            val device = adapter.getRemoteDevice(args.address)
            val answer =
                object : ConnectAnswer {
                    override fun connected(mtu: Int) {
                        val result = JSObject()
                        result.put("mtu", mtu)
                        invoke.resolve(result)
                    }

                    override fun failed(
                        code: String,
                        message: String,
                    ) {
                        invoke.reject(message, code)
                    }
                }
            val connection =
                RadioConnection(activity.applicationContext, device, args.mtu, args.events, answer) { ended ->
                    connections.remove(ended.address, ended)
                }
            connections[args.address] = connection
            connection.open()
        }
    }

    @Command
    fun write(invoke: Invoke) {
        val args = invoke.parseArgs(WriteArgs::class.java)
        val connection = connections[args.address]
        if (connection == null) {
            invoke.reject("the radio isn't connected", RadioPolicy.NOT_CONNECTED)
            return
        }
        val value = ByteArray(args.value.size) { args.value[it].toByte() }
        connection.write(value) { error ->
            if (error == null) invoke.resolve() else invoke.reject("couldn't write to the radio", error)
        }
    }

    @Command
    fun disconnect(invoke: Invoke) {
        val address = invoke.parseArgs(AddressArgs::class.java).address
        connections.remove(address)?.close()
        invoke.resolve()
    }

    /** A line of the radio log (#498), to logcat: `adb logcat -s PeoplesRadio` follows a phone live. */
    @Command
    fun log(invoke: Invoke) {
        Log.i(LOG_TAG, invoke.parseArgs(LogArgs::class.java).line)
        invoke.resolve()
    }

    @Command
    fun keepLinks(invoke: Invoke) {
        if (invoke.parseArgs(KeepArgs::class.java).keep) {
            RadioLinkService.start(activity)
        } else {
            RadioLinkService.stop(activity)
        }
        invoke.resolve()
    }

    /** The USB devices plugged in now with a serial interface (#1072). Asks nothing. */
    @Command
    fun usbDevices(invoke: Invoke) {
        val devices = JSArray()
        for (device in plugged()) {
            if (serialOf(device) != null) devices.put(listed(device))
        }
        val answer = JSObject()
        answer.put("devices", devices)
        invoke.resolve(answer)
    }

    /** Opens a radio on the USB port, after the system's USB dialog when the app may not use it yet (#1072). */
    @Command
    fun usbOpen(invoke: Invoke) {
        val args = invoke.parseArgs(UsbOpenArgs::class.java)
        val manager = usbManager
        val device = plugged().firstOrNull { it.deviceName == args.name }
        if (manager == null || device == null) {
            invoke.reject("the USB device is gone", RadioPolicy.LINK)
            return
        }
        val serial = serialOf(device)
        if (serial == null) {
            invoke.reject("the USB device has no serial port", RadioPolicy.NOT_SERIAL)
            return
        }
        // A link that is still open to this device goes first.
        usbLinks.remove(args.name)?.close()
        val open = {
            val link = UsbSerialLink(activity.applicationContext, manager, device, serial, args.events) { ended ->
                usbLinks.remove(ended.name, ended)
            }
            usbLinks[args.name] = link
            val failed = link.open()
            if (failed == null) {
                invoke.resolve()
            } else {
                usbLinks.remove(args.name, link)
                invoke.reject("couldn't open the USB device", failed)
            }
        }
        if (manager.hasPermission(device)) {
            open()
            return
        }
        if (!RadioPolicy.showsUsbDialog(args.ask, usbAsked.contains(args.name))) {
            invoke.reject("the app may not use the USB device", RadioPolicy.USB_REFUSED)
            return
        }
        usbAsked.add(args.name)
        askForUsb(activity.applicationContext, manager, device) { allowed ->
            main.post {
                if (allowed) open() else invoke.reject("the app may not use the USB device", RadioPolicy.USB_REFUSED)
            }
        }
    }

    @Command
    fun usbWrite(invoke: Invoke) {
        val args = invoke.parseArgs(UsbWriteArgs::class.java)
        val link = usbLinks[args.name]
        if (link == null) {
            invoke.reject("the radio isn't connected", RadioPolicy.NOT_CONNECTED)
            return
        }
        val value = ByteArray(args.value.size) { args.value[it].toByte() }
        link.write(value) { error ->
            if (error == null) invoke.resolve() else invoke.reject("couldn't write to the radio", error)
        }
    }

    @Command
    fun usbClose(invoke: Invoke) {
        usbLinks.remove(invoke.parseArgs(UsbNameArgs::class.java).name)?.close()
        invoke.resolve()
    }

    private val usbManager: UsbManager?
        get() =
            if (activity.packageManager.hasSystemFeature(PackageManager.FEATURE_USB_HOST)) {
                activity.getSystemService(UsbManager::class.java)
            } else {
                null
            }

    /** The USB devices plugged in now. A device that came out is asked about again when it is plugged in again. */
    private fun plugged(): List<UsbDevice> {
        val devices = usbManager?.deviceList.orEmpty()
        usbAsked.retainAll(devices.keys)
        return devices.values.toList()
    }

    /** The user answered the question `bonded` or `connect` asked: the command runs again, or is refused. */
    @PermissionCallback
    fun connectAnswered(invoke: Invoke) {
        if (getPermissionState(RadioPolicy.NEARBY_DEVICES) != PermissionState.GRANTED) {
            invoke.reject("the app may not connect to nearby devices", RadioPolicy.NO_PERMISSION)
            return
        }
        when (invoke.command) {
            "bonded" -> bonded(invoke)
            "connect" -> connect(invoke)
            else -> invoke.reject("nothing waited for the permission", RadioPolicy.LINK)
        }
    }

    private fun withConnectPermission(
        invoke: Invoke,
        then: () -> Unit,
    ) {
        val needed = RadioPolicy.connectNeedsPermission(Build.VERSION.SDK_INT)
        if (!needed || getPermissionState(RadioPolicy.NEARBY_DEVICES) == PermissionState.GRANTED) {
            then()
            return
        }
        requestPermissionForAlias(RadioPolicy.NEARBY_DEVICES, invoke, "connectAnswered")
    }

    /** The adapter, when the phone has Bluetooth LE and it is on; otherwise the invoke is answered. */
    private fun usableAdapter(invoke: Invoke): BluetoothAdapter? {
        val adapter = adapter
        if (adapter == null) {
            invoke.reject("this phone has no Bluetooth Low Energy", RadioPolicy.LINK)
            return null
        }
        if (!adapter.isEnabled) {
            invoke.reject("Bluetooth is off", RadioPolicy.BLUETOOTH_OFF)
            return null
        }
        return adapter
    }

    companion object {
        /** The open links, by address: one per radio, for the life of the process. */
        private val connections = ConcurrentHashMap<String, RadioConnection>()

        /** The open links over the USB cable, by device name (#1072). */
        private val usbLinks = ConcurrentHashMap<String, UsbSerialLink>()

        /** The devices the USB dialog was shown for while they stay plugged in, by name. */
        private val usbAsked: MutableSet<String> = ConcurrentHashMap.newKeySet()
    }
}

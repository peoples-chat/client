// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1072). White Noise has no radio. CDC-ACM is the USB class of a serial port (USB CDC 1.2, PSTN 1.2:
// SET_LINE_CODING and SET_CONTROL_LINE_STATE); Android's USB host API does the rest.
package chat.peoples.radio

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import androidx.core.content.ContextCompat
import app.tauri.plugin.Channel
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** What the rules see of a device's interfaces. */
internal fun interfacesOf(device: UsbDevice): List<UsbInterfaceInfo> =
    (0 until device.interfaceCount).map { index ->
        val usb = device.getInterface(index)
        UsbInterfaceInfo(
            id = index,
            interfaceClass = usb.interfaceClass,
            endpoints =
                (0 until usb.endpointCount).map { number ->
                    val endpoint = usb.getEndpoint(number)
                    UsbEndpointInfo(endpoint.address, endpoint.type, endpoint.direction)
                },
        )
    }

/** The device's serial interfaces, or null when it has none. */
internal fun serialOf(device: UsbDevice): SerialInterfaces? = RadioPolicy.serialOf(interfacesOf(device))

/**
 * The system's USB dialog for one device: whether the app may use it. Android asks again each time the device is plugged
 * in. `answered` hears the user's choice once.
 */
internal fun askForUsb(
    context: Context,
    manager: UsbManager,
    device: UsbDevice,
    answered: (Boolean) -> Unit,
) {
    val action = "${context.packageName}.RADIO_USB_PERMISSION"
    val receiver =
        object : BroadcastReceiver() {
            override fun onReceive(
                context: Context,
                intent: Intent,
            ) {
                if (usbDeviceOf(intent)?.deviceName != device.deviceName) return
                runCatching { context.unregisterReceiver(this) }
                answered(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false))
            }
        }
    // Sent by the system through the app's own pending intent: it arrives without the receiver being exported.
    ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
    // The system adds the device and the answer to the intent, so it is mutable, and explicit by its package.
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    val intent = PendingIntent.getBroadcast(context, device.deviceId, Intent(action).setPackage(context.packageName), flags)
    try {
        manager.requestPermission(device, intent)
    } catch (error: RuntimeException) {
        runCatching { context.unregisterReceiver(receiver) }
        answered(false)
    }
}

@Suppress("DEPRECATION")
internal fun usbDeviceOf(intent: Intent): UsbDevice? =
    if (Build.VERSION.SDK_INT >= RadioPolicy.VALUE_CALLS_SDK) {
        intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
    } else {
        intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
    }

/**
 * One radio's link over the USB cable: claims the device's serial interfaces, sets the line (115200 baud, 8N1, DTR and
 * RTS up), reads on a thread of its own and writes on another. It only moves bytes: the frames are Rust's
 * (core/crates/meshcore/src/cable.rs). The app may use the device already (the plugin asked).
 */
internal class UsbSerialLink(
    private val context: Context,
    private val manager: UsbManager,
    private val device: UsbDevice,
    private val serial: SerialInterfaces,
    private val events: Channel,
    private val onEnded: (UsbSerialLink) -> Unit,
) {
    private val lock = Any()
    private var connection: UsbDeviceConnection? = null
    private var claimed: List<UsbInterface> = emptyList()
    private var input: UsbEndpoint? = null
    private var output: UsbEndpoint? = null
    private var ended = false
    private val writer: ExecutorService = Executors.newSingleThreadExecutor()
    private var detached: BroadcastReceiver? = null

    val name: String get() = device.deviceName

    /** Opens the link; null once it is open, else the error code. */
    fun open(): String? {
        val connection = manager.openDevice(device) ?: return RadioPolicy.LINK
        val interfaces = listOfNotNull(serial.control, serial.data).map { device.getInterface(it) }
        if (!interfaces.all { connection.claimInterface(it, true) }) {
            connection.close()
            return RadioPolicy.LINK
        }
        val data = device.getInterface(serial.data)
        val endpoints = (0 until data.endpointCount).map { data.getEndpoint(it) }
        val input = endpoints.firstOrNull { it.address == serial.bulkIn }
        val output = endpoints.firstOrNull { it.address == serial.bulkOut }
        if (input == null || output == null) {
            for (claimed in interfaces) connection.releaseInterface(claimed)
            connection.close()
            return RadioPolicy.NOT_SERIAL
        }
        // A device without a communications interface has its line set already; one that refuses keeps its own.
        serial.control?.let { control ->
            val coding = RadioPolicy.lineCoding(RadioPolicy.BAUD_RATE)
            connection.controlTransfer(
                RadioPolicy.CDC_REQUEST_TYPE,
                RadioPolicy.CDC_SET_LINE_CODING,
                0,
                control,
                coding,
                coding.size,
                RadioPolicy.USB_WRITE_WITHIN_MS,
            )
            connection.controlTransfer(
                RadioPolicy.CDC_REQUEST_TYPE,
                RadioPolicy.CDC_SET_CONTROL_LINE_STATE,
                RadioPolicy.CDC_DTR_RTS,
                control,
                null,
                0,
                RadioPolicy.USB_WRITE_WITHIN_MS,
            )
        }
        synchronized(lock) {
            this.connection = connection
            this.claimed = interfaces
            this.input = input
            this.output = output
        }
        watchForDetach()
        Thread({ read() }, "radio-usb-read").apply { isDaemon = true }.start()
        return null
    }

    private fun watchForDetach() {
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(
                    context: Context,
                    intent: Intent,
                ) {
                    if (usbDeviceOf(intent)?.deviceName == device.deviceName) end(tell = true)
                }
            }
        detached = receiver
        // A system broadcast: it arrives without the receiver being exported.
        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(UsbManager.ACTION_USB_DEVICE_DETACHED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    /**
     * Passes what the radio sends to Rust until the link ends. A read that times out only looks whether it ended; one that
     * fails at once looks whether the device is still there, should the detach broadcast be late.
     */
    private fun read() {
        val (connection, input) = synchronized(lock) { Pair(connection, input) }
        if (connection == null || input == null) return
        val buffer = ByteArray(maxOf(input.maxPacketSize, 64) * 4)
        while (!synchronized(lock) { ended }) {
            val started = System.nanoTime()
            val count = connection.bulkTransfer(input, buffer, buffer.size, RadioPolicy.USB_READ_WAIT_MS)
            if (count < 0 && RadioPolicy.failedAtOnce(started, System.nanoTime())) {
                if (!manager.deviceList.containsKey(device.deviceName)) {
                    end(tell = true)
                    return
                }
                Thread.sleep(RadioPolicy.USB_RETRY_AFTER_MS)
            }
            if (count <= 0) continue
            val bytes = JSArray()
            for (index in 0 until count) bytes.put(buffer[index].toInt() and 0xff)
            val event = JSObject()
            event.put("type", "notified")
            event.put("value", bytes)
            events.send(event)
        }
    }

    /** Writes `value`; `done` hears null once it is written, or an error code. A failed write ends the link. */
    fun write(
        value: ByteArray,
        done: (String?) -> Unit,
    ) {
        val (connection, output) =
            synchronized(lock) {
                if (ended) {
                    done(RadioPolicy.NOT_CONNECTED)
                    return
                }
                Pair(connection, output)
            }
        if (connection == null || output == null) {
            done(RadioPolicy.NOT_CONNECTED)
            return
        }
        writer.execute {
            var offset = 0
            while (offset < value.size) {
                val count =
                    connection.bulkTransfer(output, value, offset, value.size - offset, RadioPolicy.USB_WRITE_WITHIN_MS)
                if (count <= 0) {
                    done(RadioPolicy.LINK)
                    end(tell = true)
                    return@execute
                }
                offset += count
            }
            done(null)
        }
    }

    /** Ends the link: asked for by the app. Nothing more is sent to Rust, which asked. */
    fun close() {
        end(tell = false)
    }

    /** Lets go of the device; `tell`s Rust that the link ended. */
    private fun end(tell: Boolean) {
        val (connection, claimed, receiver) =
            synchronized(lock) {
                if (ended) return
                ended = true
                Triple(connection, claimed, detached).also { detached = null }
            }
        receiver?.let { runCatching { context.unregisterReceiver(it) } }
        writer.shutdown()
        if (connection != null) {
            for (usb in claimed) runCatching { connection.releaseInterface(usb) }
            connection.close()
        }
        if (tell) {
            val event = JSObject()
            event.put("type", "closed")
            events.send(event)
        }
        onEnded(this)
    }
}

/** A device as `usbDevices` lists it. Its serial number is left out: Android shows it only once the app may use it. */
internal fun listed(device: UsbDevice): JSObject {
    val entry = JSObject()
    entry.put("name", device.deviceName)
    runCatching { device.productName }.getOrNull()?.let { entry.put("product", it) }
    runCatching { device.manufacturerName }.getOrNull()?.let { entry.put("manufacturer", it) }
    entry.put("vendorId", device.vendorId)
    entry.put("productId", device.productId)
    return entry
}

// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043). White Noise has no radio. The UUIDs are meshcore-rs 0.2.0's (src/meshcore/ble.rs), from
// MeshCore's companion firmware; core/crates/meshcore/src/ble.rs has the same.
package chat.peoples.radio

import java.util.UUID

/** The pure rules of the radio link, without Android: what to ask for, what counts as a radio, and the error codes. */
internal object RadioPolicy {
    /** MeshCore's companion service, the Nordic UART service. */
    val SERVICE: UUID = UUID.fromString("6e400001-b5a3-f393-e0a9-e50e24dcca9e")

    /** The characteristic the app writes frames to. */
    val RX: UUID = UUID.fromString("6e400002-b5a3-f393-e0a9-e50e24dcca9e")

    /** The characteristic the radio notifies frames on. */
    val TX: UUID = UUID.fromString("6e400003-b5a3-f393-e0a9-e50e24dcca9e")

    /** The client characteristic configuration descriptor, which turns notifications on. */
    val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    /** What a MeshCore companion radio calls itself unless renamed: radios that leave the service out of their advert. */
    const val NAME_PREFIX = "MeshCore-"

    /** Android's MTU before anyone asks for more. */
    const val DEFAULT_MTU = 23

    /** How long the system's PIN dialog may wait for the user. */
    const val BOND_WITHIN_MS = 90_000L

    // The codes Rust reads (plugins/radio/src/lib.rs, src-tauri/src/plugins/radio.rs).
    const val BLUETOOTH_OFF = "bluetoothOff"
    const val NO_PERMISSION = "noPermission"
    const val NOT_BONDED = "notBonded"
    const val NOT_MESHCORE = "notMeshCore"
    const val NOT_CONNECTED = "notConnected"
    const val LINK = "link"

    /** Android 12 (API 31) brought BLUETOOTH_SCAN and BLUETOOTH_CONNECT. */
    const val NEARBY_DEVICES_SDK = 31

    /** Android 13 (API 33) brought the GATT calls that take the value. */
    const val VALUE_CALLS_SDK = 33

    /** The permission alias a scan needs on Android `sdk`: nearby devices from 12 on, the precise location before. */
    fun scanAlias(sdk: Int): String = if (sdk >= NEARBY_DEVICES_SDK) NEARBY_DEVICES else LOCATION

    /** Whether connecting needs a runtime permission on Android `sdk`: before 12, BLUETOOTH is granted at install. */
    fun connectNeedsPermission(sdk: Int): Boolean = sdk >= NEARBY_DEVICES_SDK

    const val NEARBY_DEVICES = "nearbyDevices"
    const val LOCATION = "location"

    /** Whether a device a scan heard is a MeshCore companion radio: its advert names the service, or it has the name. */
    fun isRadio(
        serviceUuids: List<UUID>?,
        name: String?,
    ): Boolean = serviceUuids?.contains(SERVICE) == true || name?.startsWith(NAME_PREFIX) == true

    /** What the bond's end means: bonded, still waiting, or refused. */
    fun bondOutcome(
        previous: Int,
        current: Int,
    ): BondOutcome =
        when {
            current == BOND_BONDED -> BondOutcome.Bonded
            current == BOND_NONE && previous == BOND_BONDING -> BondOutcome.Refused
            else -> BondOutcome.Waiting
        }

    /** The write type for a characteristic of `properties`: with a response when it allows one, so that a frame is known
     * to have reached the radio. */
    fun writeType(properties: Int): Int =
        if (properties and PROPERTY_WRITE != 0) WRITE_TYPE_DEFAULT else WRITE_TYPE_NO_RESPONSE

    // A radio on the USB port (#1072): USB host and CDC-ACM, as MeshCore's companion firmware offers on boards with
    // native USB (nRF52, ESP32-S3). The codes Rust reads besides those above.
    const val USB_REFUSED = "usbRefused"
    const val NOT_SERIAL = "notSerial"

    /** The line MeshCore's companion firmware expects: 115200 baud (`BAUD_RATE` in core/crates/meshcore/src/meshcore.rs). */
    const val BAUD_RATE = 115_200

    /** How long one write to the radio may take. */
    const val USB_WRITE_WITHIN_MS = 2_000

    /** How long one read waits before it looks whether the link was closed. */
    const val USB_READ_WAIT_MS = 200

    /** How long to wait after a read that failed at once, before the next. */
    const val USB_RETRY_AFTER_MS = 50L

    /** Whether a read that returned nothing, from `startedNs` to `endedNs`, failed rather than timed out: it took less
     * than half its wait. */
    fun failedAtOnce(
        startedNs: Long,
        endedNs: Long,
    ): Boolean = endedNs - startedNs < USB_READ_WAIT_MS * 1_000_000L / 2

    /**
     * The serial interfaces of a USB device with `interfaces`, or null when it has none: a CDC data interface with a bulk
     * endpoint each way, and the communications interface that sets its line, when there is one. Composite devices (an
     * ESP32-S3's serial and JTAG) have other interfaces beside them.
     */
    fun serialOf(interfaces: List<UsbInterfaceInfo>): SerialInterfaces? {
        val data =
            interfaces.firstOrNull { it.interfaceClass == USB_CLASS_CDC_DATA && it.bulkIn() != null && it.bulkOut() != null }
                ?: return null
        val control = interfaces.firstOrNull { it.interfaceClass == USB_CLASS_COMM }
        return SerialInterfaces(control?.id, data.id, data.bulkIn()!!, data.bulkOut()!!)
    }

    /** CDC's SET_LINE_CODING: `baud`, one stop bit, no parity, eight data bits. */
    fun lineCoding(baud: Int): ByteArray =
        byteArrayOf(
            (baud and 0xff).toByte(),
            (baud shr 8 and 0xff).toByte(),
            (baud shr 16 and 0xff).toByte(),
            (baud shr 24 and 0xff).toByte(),
            0,
            0,
            8,
        )

    /**
     * Whether opening a device the app may not use yet shows the system's USB dialog: always when the user chose it
     * (`ask`); when the app looks for the paired radio again, once for each time the cable is plugged in, so that a
     * "Deny" is not asked again every few seconds.
     */
    fun showsUsbDialog(
        ask: Boolean,
        askedBefore: Boolean,
    ): Boolean = ask || !askedBefore

    // CDC's class codes and requests, and UsbConstants', here so that the rules run without Android.
    const val USB_CLASS_COMM = 0x02
    const val USB_CLASS_CDC_DATA = 0x0a
    const val USB_ENDPOINT_XFER_BULK = 2
    const val USB_DIR_IN = 0x80
    const val USB_DIR_OUT = 0x00

    /** A class request to an interface, host to device. */
    const val CDC_REQUEST_TYPE = 0x21
    const val CDC_SET_LINE_CODING = 0x20
    const val CDC_SET_CONTROL_LINE_STATE = 0x22

    /** DTR and RTS: the firmware's USB serial sends only to a host that raised DTR. */
    const val CDC_DTR_RTS = 0x03

    // BluetoothDevice and BluetoothGattCharacteristic constants, here so that the rules run without Android.
    const val BOND_NONE = 10
    const val BOND_BONDING = 11
    const val BOND_BONDED = 12
    const val PROPERTY_WRITE = 0x08
    const val WRITE_TYPE_DEFAULT = 2
    const val WRITE_TYPE_NO_RESPONSE = 1
}

internal enum class BondOutcome { Bonded, Waiting, Refused }

/** A USB endpoint: its address (number and direction) and transfer type. */
internal data class UsbEndpointInfo(
    val address: Int,
    val type: Int,
    val direction: Int,
)

/** A USB interface: its number and class, and its endpoints. */
internal data class UsbInterfaceInfo(
    val id: Int,
    val interfaceClass: Int,
    val endpoints: List<UsbEndpointInfo>,
) {
    fun bulkIn(): Int? = bulk(RadioPolicy.USB_DIR_IN)

    fun bulkOut(): Int? = bulk(RadioPolicy.USB_DIR_OUT)

    private fun bulk(direction: Int): Int? =
        endpoints.firstOrNull { it.type == RadioPolicy.USB_ENDPOINT_XFER_BULK && it.direction == direction }?.address
}

/** Where a serial device's line is: the interface that sets it (none on some devices), and the data interface's two
 * bulk endpoints, by address. */
internal data class SerialInterfaces(
    val control: Int?,
    val data: Int,
    val bulkIn: Int,
    val bulkOut: Int,
)

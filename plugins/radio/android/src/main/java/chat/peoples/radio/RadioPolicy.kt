// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043). White Noise has no radio. The UUIDs are meshcore-rs 0.2.0's (src/meshcore/ble.rs), from
// MeshCore's companion firmware; src-tauri/src/radio/ble.rs has the same.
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

    // BluetoothDevice and BluetoothGattCharacteristic constants, here so that the rules run without Android.
    const val BOND_NONE = 10
    const val BOND_BONDING = 11
    const val BOND_BONDED = 12
    const val PROPERTY_WRITE = 0x08
    const val WRITE_TYPE_DEFAULT = 2
    const val WRITE_TYPE_NO_RESPONSE = 1
}

internal enum class BondOutcome { Bonded, Waiting, Refused }

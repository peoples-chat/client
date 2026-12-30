// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043). White Noise has no radio.
package chat.peoples.radio

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothProfile
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import app.tauri.plugin.Channel
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject

/** What a connection tells the one who opened it, once: the MTU, or why it failed. */
internal interface ConnectAnswer {
    fun connected(mtu: Int)

    fun failed(
        code: String,
        message: String,
    )
}

/** A write waiting for its turn: GATT takes one operation at a time. */
internal class PendingWrite(
    val value: ByteArray,
    val done: (String?) -> Unit,
)

/**
 * One radio's link: bonds (the system shows its PIN dialog), connects over LE, asks for the MTU, finds MeshCore's service,
 * turns the TX characteristic's notifications on, and then moves values both ways. It only moves bytes: what they mean is
 * Rust's (core/crates/meshcore/src/ble.rs). Permissions are checked by the plugin before a connection is made.
 */
@SuppressLint("MissingPermission")
internal class RadioConnection(
    private val context: Context,
    private val device: BluetoothDevice,
    private val wantedMtu: Int,
    private val events: Channel,
    private val answer: ConnectAnswer,
    private val onEnded: (RadioConnection) -> Unit,
) : BluetoothGattCallback() {
    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private var gatt: BluetoothGatt? = null
    private var rx: BluetoothGattCharacteristic? = null
    private var mtu = RadioPolicy.DEFAULT_MTU
    private var answered = false
    private var ready = false
    private var ended = false
    private val writes = ArrayDeque<PendingWrite>()
    private var writing: PendingWrite? = null
    private var bondReceiver: BroadcastReceiver? = null
    private val bondTimeout = Runnable { fail(RadioPolicy.NOT_BONDED, "the PIN wasn't entered in time") }

    val address: String get() = device.address

    /** Bonds first if the phone isn't bonded with the radio yet, then connects. */
    fun open() {
        if (device.bondState == RadioPolicy.BOND_BONDED) {
            step("bonded already")
            connectGatt()
            return
        }
        step("bonding: the system asks for the PIN")
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(
                    context: Context,
                    intent: Intent,
                ) {
                    val bonded: BluetoothDevice? = deviceOf(intent)
                    if (bonded?.address != device.address) return
                    val previous = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, RadioPolicy.BOND_NONE)
                    val current = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, RadioPolicy.BOND_NONE)
                    when (RadioPolicy.bondOutcome(previous, current)) {
                        BondOutcome.Bonded -> {
                            step("bonded")
                            stopWaitingForBond()
                            connectGatt()
                        }
                        BondOutcome.Refused -> fail(RadioPolicy.NOT_BONDED, "the phone didn't pair with the radio")
                        BondOutcome.Waiting -> Unit
                    }
                }
            }
        bondReceiver = receiver
        // A system broadcast: it arrives without the receiver being exported.
        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        main.postDelayed(bondTimeout, RadioPolicy.BOND_WITHIN_MS)
        if (!device.createBond() && device.bondState != RadioPolicy.BOND_BONDING) {
            fail(RadioPolicy.NOT_BONDED, "the phone couldn't start pairing")
        }
    }

    private fun connectGatt() {
        synchronized(lock) {
            if (ended) return
            gatt = device.connectGatt(context, false, this, BluetoothDevice.TRANSPORT_LE)
        }
    }

    override fun onConnectionStateChange(
        gatt: BluetoothGatt,
        status: Int,
        newState: Int,
    ) {
        if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
            step("connected over LE, asking for an MTU of $wantedMtu")
            if (!gatt.requestMtu(wantedMtu)) gatt.discoverServices()
            return
        }
        if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
            step("the link ended (GATT status $status)")
            fail(RadioPolicy.LINK, "the link ended (status $status)")
        }
    }

    override fun onMtuChanged(
        gatt: BluetoothGatt,
        mtu: Int,
        status: Int,
    ) {
        val agreed = if (status == BluetoothGatt.GATT_SUCCESS) mtu else RadioPolicy.DEFAULT_MTU
        synchronized(lock) { this.mtu = agreed }
        step("MTU $agreed granted (GATT status $status)")
        gatt.discoverServices()
    }

    override fun onServicesDiscovered(
        gatt: BluetoothGatt,
        status: Int,
    ) {
        val service = gatt.getService(RadioPolicy.SERVICE)
        val rx = service?.getCharacteristic(RadioPolicy.RX)
        val tx = service?.getCharacteristic(RadioPolicy.TX)
        val cccd = tx?.getDescriptor(RadioPolicy.CCCD)
        if (status != BluetoothGatt.GATT_SUCCESS || rx == null || tx == null || cccd == null) {
            fail(RadioPolicy.NOT_MESHCORE, "the device has no MeshCore companion service")
            return
        }
        synchronized(lock) { this.rx = rx }
        step("services found: MeshCore's companion service")
        gatt.setCharacteristicNotification(tx, true)
        val enable = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
        val started =
            if (Build.VERSION.SDK_INT >= RadioPolicy.VALUE_CALLS_SDK) {
                gatt.writeDescriptor(cccd, enable) == BluetoothGatt.GATT_SUCCESS
            } else {
                @Suppress("DEPRECATION")
                cccd.value = enable
                @Suppress("DEPRECATION")
                gatt.writeDescriptor(cccd)
            }
        if (!started) fail(RadioPolicy.LINK, "couldn't turn the radio's notifications on")
    }

    override fun onDescriptorWrite(
        gatt: BluetoothGatt,
        descriptor: BluetoothGattDescriptor,
        status: Int,
    ) {
        if (descriptor.uuid != RadioPolicy.CCCD) return
        if (status != BluetoothGatt.GATT_SUCCESS) {
            fail(RadioPolicy.NOT_BONDED, "the radio refused its notifications (status $status)")
            return
        }
        val agreed =
            synchronized(lock) {
                if (answered) return
                answered = true
                ready = true
                mtu
            }
        step("notifications on")
        stopWaitingForBond()
        answer.connected(agreed)
    }

    /** A step of the link, for the radio log (#498): Rust writes it, and sends it back to logcat. */
    private fun step(text: String) {
        val event = JSObject()
        event.put("type", "step")
        event.put("step", text)
        events.send(event)
    }

    override fun onCharacteristicChanged(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        value: ByteArray,
    ) {
        if (characteristic.uuid == RadioPolicy.TX) notified(value)
    }

    @Deprecated("Android 12 and older call this one")
    @Suppress("DEPRECATION")
    override fun onCharacteristicChanged(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
    ) {
        if (Build.VERSION.SDK_INT < RadioPolicy.VALUE_CALLS_SDK && characteristic.uuid == RadioPolicy.TX) {
            notified(characteristic.value ?: return)
        }
    }

    private fun notified(value: ByteArray) {
        val bytes = JSArray()
        for (byte in value) bytes.put(byte.toInt() and 0xff)
        val event = JSObject()
        event.put("type", "notified")
        event.put("value", bytes)
        events.send(event)
    }

    /** Queues `value` for the RX characteristic; `done` hears null once it is written, or an error code. */
    fun write(
        value: ByteArray,
        done: (String?) -> Unit,
    ) {
        synchronized(lock) {
            if (!ready || ended) {
                done(RadioPolicy.NOT_CONNECTED)
                return
            }
            writes.addLast(PendingWrite(value, done))
        }
        nextWrite()
    }

    private fun nextWrite() {
        val (gatt, rx, next) =
            synchronized(lock) {
                if (writing != null || ended) return
                val next = writes.removeFirstOrNull() ?: return
                writing = next
                Triple(gatt, rx, next)
            }
        if (gatt == null || rx == null) {
            finishWrite(RadioPolicy.NOT_CONNECTED)
            return
        }
        val type = RadioPolicy.writeType(rx.properties)
        val started =
            if (Build.VERSION.SDK_INT >= RadioPolicy.VALUE_CALLS_SDK) {
                gatt.writeCharacteristic(rx, next.value, type) == BluetoothGatt.GATT_SUCCESS
            } else {
                @Suppress("DEPRECATION")
                rx.writeType = type
                @Suppress("DEPRECATION")
                rx.value = next.value
                @Suppress("DEPRECATION")
                gatt.writeCharacteristic(rx)
            }
        if (!started) finishWrite(RadioPolicy.LINK)
    }

    override fun onCharacteristicWrite(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        status: Int,
    ) {
        if (characteristic.uuid != RadioPolicy.RX) return
        finishWrite(if (status == BluetoothGatt.GATT_SUCCESS) null else RadioPolicy.LINK)
    }

    private fun finishWrite(error: String?) {
        val done = synchronized(lock) { writing.also { writing = null } }
        done?.done?.invoke(error)
        nextWrite()
    }

    /** Ends the link: asked for by the app. Nothing more is sent to Rust, which asked. */
    fun close() {
        end(tell = false)
    }

    private fun fail(
        code: String,
        message: String,
    ) {
        val firstAnswer =
            synchronized(lock) {
                val first = !answered
                answered = true
                first
            }
        if (firstAnswer) answer.failed(code, message)
        end(tell = !firstAnswer)
    }

    /** Lets go of everything; `tell`s Rust that the link ended, when it was up. */
    private fun end(tell: Boolean) {
        val (gatt, pending) =
            synchronized(lock) {
                if (ended) return
                ended = true
                ready = false
                val pending = listOfNotNull(writing) + writes
                writes.clear()
                writing = null
                Pair(this.gatt, pending)
            }
        stopWaitingForBond()
        for (write in pending) write.done(RadioPolicy.NOT_CONNECTED)
        gatt?.disconnect()
        gatt?.close()
        if (tell) {
            val event = JSObject()
            event.put("type", "closed")
            events.send(event)
        }
        onEnded(this)
    }

    private fun stopWaitingForBond() {
        main.removeCallbacks(bondTimeout)
        val receiver = synchronized(lock) { bondReceiver.also { bondReceiver = null } } ?: return
        runCatching { context.unregisterReceiver(receiver) }
    }
}

@Suppress("DEPRECATION")
internal fun deviceOf(intent: Intent): BluetoothDevice? =
    if (Build.VERSION.SDK_INT >= RadioPolicy.VALUE_CALLS_SDK) {
        intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
    } else {
        intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
    }

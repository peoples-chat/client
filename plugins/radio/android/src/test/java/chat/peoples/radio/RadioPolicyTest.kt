// SPDX-License-Identifier: AGPL-3.0-only
package chat.peoples.radio

import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGattCharacteristic
import android.hardware.usb.UsbConstants
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

class RadioPolicyTest {
    @Test
    fun scanning_asks_for_nearby_devices_from_android_12_and_the_location_before() {
        assertEquals(RadioPolicy.LOCATION, RadioPolicy.scanAlias(26))
        assertEquals(RadioPolicy.LOCATION, RadioPolicy.scanAlias(30))
        assertEquals(RadioPolicy.NEARBY_DEVICES, RadioPolicy.scanAlias(31))
        assertEquals(RadioPolicy.NEARBY_DEVICES, RadioPolicy.scanAlias(36))
        assertFalse(RadioPolicy.connectNeedsPermission(30))
        assertTrue(RadioPolicy.connectNeedsPermission(31))
    }

    @Test
    fun a_radio_is_known_by_its_service_or_its_name() {
        assertTrue(RadioPolicy.isRadio(listOf(RadioPolicy.SERVICE), null))
        assertTrue(RadioPolicy.isRadio(null, "MeshCore-R3"))
        assertFalse(RadioPolicy.isRadio(listOf(UUID.randomUUID()), "Headphones"))
        assertFalse(RadioPolicy.isRadio(null, null))
    }

    @Test
    fun a_bond_ends_bonded_or_refused() {
        val none = RadioPolicy.BOND_NONE
        val bonding = RadioPolicy.BOND_BONDING
        val bonded = RadioPolicy.BOND_BONDED
        assertEquals(BondOutcome.Waiting, RadioPolicy.bondOutcome(none, bonding))
        assertEquals(BondOutcome.Bonded, RadioPolicy.bondOutcome(bonding, bonded))
        assertEquals(BondOutcome.Refused, RadioPolicy.bondOutcome(bonding, none))
        assertEquals(BondOutcome.Waiting, RadioPolicy.bondOutcome(none, none))
    }

    @Test
    fun the_constants_are_androids() {
        assertEquals(BluetoothDevice.BOND_NONE, RadioPolicy.BOND_NONE)
        assertEquals(BluetoothDevice.BOND_BONDING, RadioPolicy.BOND_BONDING)
        assertEquals(BluetoothDevice.BOND_BONDED, RadioPolicy.BOND_BONDED)
        assertEquals(BluetoothGattCharacteristic.PROPERTY_WRITE, RadioPolicy.PROPERTY_WRITE)
        assertEquals(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT, RadioPolicy.WRITE_TYPE_DEFAULT)
        assertEquals(BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE, RadioPolicy.WRITE_TYPE_NO_RESPONSE)
    }

    private val bulkIn = UsbEndpointInfo(0x81, RadioPolicy.USB_ENDPOINT_XFER_BULK, RadioPolicy.USB_DIR_IN)
    private val bulkOut = UsbEndpointInfo(0x02, RadioPolicy.USB_ENDPOINT_XFER_BULK, RadioPolicy.USB_DIR_OUT)
    private val notify = UsbEndpointInfo(0x83, 3, RadioPolicy.USB_DIR_IN)

    @Test
    fun a_radio_on_the_cable_is_known_by_its_cdc_serial_interfaces() {
        // An nRF52 radio (T1000-E, RAK4631): communications interface 0, data interface 1.
        val nrf =
            listOf(
                UsbInterfaceInfo(0, RadioPolicy.USB_CLASS_COMM, listOf(notify)),
                UsbInterfaceInfo(1, RadioPolicy.USB_CLASS_CDC_DATA, listOf(bulkOut, bulkIn)),
            )
        assertEquals(SerialInterfaces(0, 1, 0x81, 0x02), RadioPolicy.serialOf(nrf))
        // An ESP32-S3's composite device: JTAG first, then the serial port.
        val esp =
            listOf(UsbInterfaceInfo(0, 0xff, listOf(bulkIn, bulkOut))) +
                nrf.map { it.copy(id = it.id + 1) }
        assertEquals(SerialInterfaces(1, 2, 0x81, 0x02), RadioPolicy.serialOf(esp))
        // A data interface alone: its line is set already.
        assertEquals(SerialInterfaces(null, 1, 0x81, 0x02), RadioPolicy.serialOf(nrf.drop(1)))
        // No serial port: a keyboard, a vendor-specific bridge, a data interface with one way only.
        assertNull(RadioPolicy.serialOf(listOf(UsbInterfaceInfo(0, 3, listOf(notify)))))
        assertNull(RadioPolicy.serialOf(listOf(UsbInterfaceInfo(0, 0xff, listOf(bulkIn, bulkOut)))))
        assertNull(RadioPolicy.serialOf(listOf(UsbInterfaceInfo(1, RadioPolicy.USB_CLASS_CDC_DATA, listOf(bulkIn)))))
    }

    @Test
    fun the_line_is_115200_baud_8n1() {
        assertArrayEquals(
            byteArrayOf(0x00, 0xC2.toByte(), 0x01, 0x00, 0, 0, 8),
            RadioPolicy.lineCoding(RadioPolicy.BAUD_RATE),
        )
    }

    @Test
    fun the_usb_dialog_shows_when_chosen_and_once_for_each_time_plugged_in() {
        assertTrue(RadioPolicy.showsUsbDialog(ask = true, askedBefore = true))
        assertTrue(RadioPolicy.showsUsbDialog(ask = false, askedBefore = false))
        assertFalse(RadioPolicy.showsUsbDialog(ask = false, askedBefore = true))
    }

    @Test
    fun a_read_that_fails_at_once_is_told_from_one_that_timed_out() {
        assertTrue(RadioPolicy.failedAtOnce(0, 1_000_000))
        assertFalse(RadioPolicy.failedAtOnce(0, 200_000_000))
    }

    @Test
    fun the_usb_constants_are_androids() {
        assertEquals(UsbConstants.USB_CLASS_COMM, RadioPolicy.USB_CLASS_COMM)
        assertEquals(UsbConstants.USB_CLASS_CDC_DATA, RadioPolicy.USB_CLASS_CDC_DATA)
        assertEquals(UsbConstants.USB_ENDPOINT_XFER_BULK, RadioPolicy.USB_ENDPOINT_XFER_BULK)
        assertEquals(UsbConstants.USB_DIR_IN, RadioPolicy.USB_DIR_IN)
        assertEquals(UsbConstants.USB_DIR_OUT, RadioPolicy.USB_DIR_OUT)
    }

    @Test
    fun frames_are_written_with_a_response_when_the_radio_allows_one() {
        assertEquals(RadioPolicy.WRITE_TYPE_DEFAULT, RadioPolicy.writeType(0x08 or 0x04))
        assertEquals(RadioPolicy.WRITE_TYPE_NO_RESPONSE, RadioPolicy.writeType(0x04))
    }
}

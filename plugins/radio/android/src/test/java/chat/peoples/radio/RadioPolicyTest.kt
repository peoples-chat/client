// SPDX-License-Identifier: AGPL-3.0-only
package chat.peoples.radio

import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGattCharacteristic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    @Test
    fun frames_are_written_with_a_response_when_the_radio_allows_one() {
        assertEquals(RadioPolicy.WRITE_TYPE_DEFAULT, RadioPolicy.writeType(0x08 or 0x04))
        assertEquals(RadioPolicy.WRITE_TYPE_NO_RESPONSE, RadioPolicy.writeType(0x04))
    }
}

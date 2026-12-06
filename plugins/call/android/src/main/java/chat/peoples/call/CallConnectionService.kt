// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Telecom's side of the app's self-managed calls (android.telecom.ConnectionService); see
// plugins/call/README.md.
package chat.peoples.call

import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccountHandle
import android.util.Log

/** Telecom asks for a connection once the plugin reported a call (`addNewIncomingCall`, `placeCall`). */
class CallConnectionService : ConnectionService() {
    override fun onCreateIncomingConnection(
        account: PhoneAccountHandle?,
        request: ConnectionRequest,
    ): Connection = connect(request)?.also { it.ring() } ?: unknown()

    override fun onCreateOutgoingConnection(
        account: PhoneAccountHandle?,
        request: ConnectionRequest,
    ): Connection = connect(request)?.also { it.place() } ?: unknown()

    /** A call the back end no longer has (it ended before Telecom asked). */
    private fun unknown(): Connection = Connection.createFailedConnection(DisconnectCause(DisconnectCause.CANCELED))

    /** Another call holds the phone, or Telecom refused: the app's own screen carries the call alone. */
    override fun onCreateIncomingConnectionFailed(
        account: PhoneAccountHandle?,
        request: ConnectionRequest,
    ) = refused(request)

    override fun onCreateOutgoingConnectionFailed(
        account: PhoneAccountHandle?,
        request: ConnectionRequest,
    ) = refused(request)

    private fun callIdOf(request: ConnectionRequest): String? = request.address?.schemeSpecificPart

    private fun connect(request: ConnectionRequest): CallConnection? {
        val info = callIdOf(request)?.let { CallRegistry.waiting.remove(it) } ?: return null
        val connection = CallConnection(applicationContext, info)
        CallRegistry.connections[info.callId] = connection
        return connection
    }

    private fun refused(request: ConnectionRequest) {
        callIdOf(request)?.let { CallRegistry.waiting.remove(it) }
        Log.w("peoples.chat call", "Telecom did not take a call")
    }
}

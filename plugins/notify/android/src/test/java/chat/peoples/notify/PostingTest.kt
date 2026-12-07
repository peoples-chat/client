// SPDX-License-Identifier: AGPL-3.0-only
// Tests of the posting shared by the page and a process without it (Posting.kt), as White Noise's
// LocalNotificationPresenter posts with the application context alone
package chat.peoples.notify

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class ListScheduler : Scheduler {
    val waiting = mutableListOf<Pair<Long, Runnable>>()

    override fun later(delayMs: Long, work: Runnable) {
        waiting += delayMs to work
    }

    override fun cancel(work: Runnable) {
        waiting.removeAll { it.second === work }
    }

    fun runAll() {
        val due = waiting.toList()
        waiting.clear()
        due.forEach { it.second.run() }
    }
}

class PostingTest {
    @Test
    fun aNotificationWithoutADelayIsPostedAtOnce() {
        val scheduler = ListScheduler()
        val posts = PendingPosts(scheduler)
        val posted = mutableListOf<String>()
        posts.show("a", 0) { posted += "a" }
        assertEquals(listOf("a"), posted)
        assertTrue(scheduler.waiting.isEmpty())
    }

    @Test
    fun aNewerOneWithTheSameIdReplacesTheWaitingOne() {
        val scheduler = ListScheduler()
        val posts = PendingPosts(scheduler)
        val posted = mutableListOf<String>()
        posts.show("chat", 2_000) { posted += "first" }
        posts.show("chat", 2_000) { posted += "second" }
        assertEquals(1, scheduler.waiting.size)
        assertEquals(2_000L, scheduler.waiting.single().first)
        scheduler.runAll()
        assertEquals(listOf("second"), posted)
        assertTrue(posts.waitingIds().isEmpty())
    }

    @Test
    fun oneAtOnceTakesTheWaitingOneOfItsIdAway() {
        val scheduler = ListScheduler()
        val posts = PendingPosts(scheduler)
        val posted = mutableListOf<String>()
        posts.show("chat", 2_000) { posted += "late" }
        posts.show("chat", 0) { posted += "now" }
        scheduler.runAll()
        assertEquals(listOf("now"), posted)
    }

    @Test
    fun whatTheServiceScheduledThePageCanTakeAway() {
        val scheduler = ListScheduler()
        val posts = PendingPosts(scheduler)
        val posted = mutableListOf<String>()
        posts.show("a", 2_000) { posted += "a" }
        posts.show("b", 2_000) { posted += "b" }
        posts.remove(listOf("a", "unknown"))
        assertEquals(setOf("b"), posts.waitingIds())
        posts.removeAll()
        scheduler.runAll()
        assertTrue(posted.isEmpty())
    }

    /** The back end calls `show` by this signature (src-tauri/src/plugins/notify/android.rs): they must agree. */
    @Test
    fun theSignatureRustCallsIsTheMethods() {
        val method = ProcessNotifications::class.java.methods.single { it.name == "show" }
        assertTrue(java.lang.reflect.Modifier.isStatic(method.modifiers))
        val signature =
            method.parameterTypes.joinToString("", "(", ")") { descriptor(it) } + descriptor(method.returnType)
        assertEquals(ProcessNotifications.SHOW_SIGNATURE, signature)
        assertEquals(
            "the same text as SHOW_SIGNATURE in android.rs",
            "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;JJ" +
                "Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;ZZZZ" +
                "Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z",
            signature,
        )
    }

    @Test
    fun theFieldsArriveWhereThePluginsShowReadsThem() {
        val args =
            ProcessNotifications.args(
                "foreground-chat:me:g1", "me:g1", "Alice", "Hi", 2_000, 1_700_000_000_000, "me", "g1", "key", null,
                "aa", true, true, false, true, "peoples.chat", "New encrypted message", "messages_group", "Groups",
            )
        assertEquals("foreground-chat:me:g1", args.id)
        assertEquals("me:g1", args.threadId)
        assertEquals("Alice", args.title)
        assertEquals("Hi", args.body)
        assertEquals(2_000L, args.delayMs)
        assertEquals(1_700_000_000_000L, args.timestampMs)
        assertEquals("me", args.route.accountRef)
        assertEquals("g1", args.route.groupIdHex)
        assertEquals("key", args.route.notificationKey)
        assertEquals(null, args.route.messageIdHex)
        assertEquals("aa", args.accountIdHex)
        assertTrue(args.isMention)
        assertTrue(args.isMessage)
        assertFalse(args.isActionFailure)
        assertTrue(args.isGroupConversation)
        assertEquals("peoples.chat", args.publicTitle)
        assertEquals("New encrypted message", args.publicBody)
        assertEquals("messages_group", args.channelId)
        assertEquals("Groups", args.channelName)
    }
}

private fun descriptor(type: Class<*>): String =
    when (type) {
        java.lang.Long.TYPE -> "J"
        java.lang.Boolean.TYPE -> "Z"
        else -> "L" + type.name.replace('.', '/') + ";"
    }

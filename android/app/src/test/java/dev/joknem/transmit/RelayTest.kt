package dev.joknem.transmit

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.UUID

class RelayTest {
    private val code = "a".repeat(43)
    @Test fun acceptsOnlyCloudPairingLinks() {
        val origin = "https://192.0.2.1"
        val parsed = PairCode.parse("$origin/#$code")
        assertEquals(origin, parsed?.origin)
        assertEquals(code, parsed?.secret)
        for (invalid in listOf("http://192.0.2.1", "https://192.0.2.1:8080", "https://192.0.2.1@bad.test",
            "https://999.0.0.1", "https://1.2.03.4", "https://192.0.2.1/api"))
            assertNull(PairCode.parse("$invalid/#$code"))
        assertNull(PairCode.parse("$origin/#short"))
    }

    @Test fun makesSafeWindowsFilenames() {
        assertEquals("会议纪要.pdf", safeName(" 会议纪要.pdf "))
        assertEquals("_con.doc", safeName("con.doc"))
        assertEquals("文件", safeName("..."))
        assertFalse(safeName("../a\\b:?.jpg").contains('/'))
        val longName = safeName("测试报告".repeat(100) + ".docx")
        assertTrue(longName.toByteArray().size <= 230)
        assertTrue(longName.endsWith(".docx"))
    }

    @Test fun rejectsMissingFilesPriorToUpload() {
        assertThrows(IllegalArgumentException::class.java) {
            Relay("https://192.0.2.1", "sample").upload(File(UUID.randomUUID().toString()), UUID.randomUUID().toString(), "a") {}
        }
    }

    @Test fun resumesOnlyForTheSamePairing() {
        val original = Draft("local", "report.pdf", File("local"), 10L)
        val pending = original.forPairing("first")
        assertEquals(pending.uploadId, pending.forPairing("first").uploadId)
        val other = pending.forPairing("second")
        assertNotEquals(pending.uploadId, other.uploadId)
        assertEquals(original.file, other.file)
        assertEquals(original.id, other.id)
    }
}

package com.platform.app.core

import com.platform.app.core.model.CannedText
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The placeholder rule, which is a cross-surface contract rather than a
 * detail.
 *
 * The web, iOS and this app all have to fill the same six names the same way:
 * a value, else the default, else the placeholder is left out with its space.
 * An unknown name is left alone and never sent. The cases are the web's own
 * (`src/test/inbox/cannedResponsesFill.test.tsx`); iOS's `CannedTextTests`
 * has them too.
 */
class CannedTextTest {

    private val full = CannedText.Context(
        contactName = "مریم حسینی",
        contactEmail = "maryam@example.com",
        workspaceName = "Sample Workspace",
        agentName = "Sara Karimi",
        agentEmail = "operator@example.org",
    )

    @Test fun `every one of the six names resolves`() {
        assertEquals("مریم حسینی", CannedText.interpolate("{{contact.name}}", full))
        assertEquals("maryam@example.com", CannedText.interpolate("{{contact.email}}", full))
        assertEquals("Sample Workspace", CannedText.interpolate("{{workspace.name}}", full))
        assertEquals("Sara Karimi", CannedText.interpolate("{{agent.name}}", full))
        assertEquals("Sara", CannedText.interpolate("{{agent.first_name}}", full))
        assertEquals("operator@example.org", CannedText.interpolate("{{agent.email}}", full))
    }

    private val anonymous = CannedText.Context(
        workspaceName = "Acme", agentName = "Sara Karimi", agentEmail = "sara@acme.test",
    )

    @Test fun `a name with no value is left out with its space`() {
        mapOf(
            "Hi {{contact.name}}, thanks for writing!" to "Hi, thanks for writing!",
            "سلام {{contact.name}}، ممنون که پیام دادید!" to "سلام، ممنون که پیام دادید!",
            "Hello {{contact.name}}!" to "Hello!",
            "Dear {{ contact.name }} team" to "Dear team",
            "{{contact.name}} welcome to {{workspace.name}}" to "welcome to Acme",
            "Thanks,\n{{contact.name}} \nAcme" to "Thanks,\n\nAcme",
            "Bye {{contact.name}}{{contact.email}}" to "Bye",
        ).forEach { (body, expected) -> assertEquals(expected, CannedText.interpolate(body, anonymous)) }
    }

    @Test fun `a blank value counts as no value`() {
        val blank = CannedText.Context(contactName = "   ")
        assertEquals("Hello, thanks", CannedText.interpolate("Hello {{contact.name}}, thanks", blank))
        assertEquals("Hi there", CannedText.interpolate("""Hi {{contact.name|default:"there"}}""", blank))
    }

    @Test fun `the word an older anonymous contact was called is no name`() {
        val unnamed = CannedText.Context(contactName = "Visitor ")
        assertEquals("Hi, thanks", CannedText.interpolate("Hi {{contact.name}}, thanks", unnamed))
        assertEquals("Hi there", CannedText.interpolate("""Hi {{contact.name|default:"there"}}""", unnamed))
    }

    @Test fun `a name with no value takes its default, in either quote style`() {
        mapOf(
            """Hi {{contact.name|default:"there"}}, thanks!""" to "Hi there, thanks!",
            "سلام {{ contact.name | default: 'دوست عزیز' }}، خوش آمدید" to "سلام دوست عزیز، خوش آمدید",
            """Hi {{contact.name|fallback:"friend"}}""" to "Hi friend",
            """Hi {{contact.name|default:" "}}!""" to "Hi!",
        ).forEach { (body, expected) -> assertEquals(expected, CannedText.interpolate(body, anonymous)) }
    }

    @Test fun `a value wins over the default`() {
        val known = anonymous.copy(contactName = "Ali", contactEmail = "ali@x.test")
        assertEquals(
            "Hi Ali, ali@x.test",
            CannedText.interpolate("""Hi {{contact.name|default:"there"}}, {{contact.email}}""", known),
        )
    }

    @Test fun `a typo stays as written and is reported before sending`() {
        val typo = CannedText.interpolate("Hi {{contact.nmae}}, thanks", anonymous)
        assertEquals("Hi {{contact.nmae}}, thanks", typo)
        assertEquals(
            listOf("{{contact.nmae}}", "{{ Agent.x }}"),
            CannedText.unresolved("$typo {{contact.nmae}} {{ Agent.x }}"),
        )
        assertEquals(emptyList<String>(), CannedText.unresolved("Hi, thanks"))
        // Braces of another kind (a template the operator talks about) are not ours.
        assertEquals(emptyList<String>(), CannedText.unresolved("Use {{order.id}} in your theme"))
    }

    @Test fun `an unknown name is left exactly as written`() {
        assertEquals("{{order.total}}", CannedText.interpolate("{{order.total}}", full))
    }

    @Test fun `spaces inside the braces are allowed, as on the web`() {
        assertEquals("Sample Workspace", CannedText.interpolate("{{  workspace.name  }}", full))
    }

    @Test fun `a name is read in any case, and one that is not dotted is not a placeholder`() {
        assertEquals("مریم حسینی", CannedText.interpolate("{{Contact.Name}}", full))
        // Anything else in braces is text somebody wrote, and rewriting it
        // would be the app editing a reply.
        assertEquals("{{name}}", CannedText.interpolate("{{name}}", full))
    }

    @Test fun `several placeholders in one body all resolve independently`() {
        assertEquals(
            "Sara — Sample Workspace —",
            CannedText.interpolate(
                "{{agent.first_name}} — {{workspace.name}} — {{contact.name}}",
                CannedText.Context(agentName = "Sara Karimi", workspaceName = "Sample Workspace"),
            ),
        )
    }

    @Test fun `a body with no placeholders is returned untouched`() {
        assertEquals("همین الان بررسی می‌کنم.", CannedText.interpolate("همین الان بررسی می‌کنم.", full))
    }

    @Test fun `the agent's first name is the first word, not the first letter`() {
        val context = CannedText.Context(agentName = "  Ali Reza Ahmadi ")
        assertEquals("Ali", CannedText.interpolate("{{agent.first_name}}", context))
    }
}

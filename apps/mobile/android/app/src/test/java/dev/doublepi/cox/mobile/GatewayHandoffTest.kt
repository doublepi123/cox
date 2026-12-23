package dev.doublepi.cox.mobile

import org.junit.Assert.*
import org.junit.Test

class GatewayHandoffTest {
    private val identity = WorkspaceIdentity.parse("f0407592-d23a-4e46-8f02-b7050b8c3299", "https://host:3773", false)
    private val challenge = "https://broad-sun-37d6.cloudflareaccess.com/cdn-cgi/access/login/example"
    private val turnstile =
        "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/f/ov2/av0/rch/example"

    @Test fun subframesAllowExactBlankDocumentsOnlyDuringGateway() {
        val policy = GatewayHandoff(identity, false)
        assertFalse(policy.permitsSubframe("about:blank"))
        assertFalse(policy.permitsSubframe("about:srcdoc"))
        assertFalse(policy.permitsSubframe("about:blank?cox-gateway=1"))

        assertEquals("load", policy.route(challenge))
        assertTrue(policy.isGatewayActive)
        assertTrue(policy.permitsSubframe("about:blank"))
        assertTrue(policy.permitsSubframe("about:srcdoc"))
        for (rejected in listOf(
            "about:blank?x=1",
            "about:srcdoc#x",
            "about:blank/",
            "about:srcdoc?x=1",
            "about:blank?cox-gateway=1",
            "data:text/html,hello",
            "file:///secret",
            "content://secret",
            "javascript:alert(1)",
            "blob:https://host:3773/1",
            "http://challenges.cloudflare.com/",
            "https://user@challenges.cloudflare.com/",
        )) {
            assertFalse(rejected, policy.permitsSubframe(rejected))
        }

        val target = "${identity.origin}/threads/a"
        policy.start(challenge)
        val blank = requireNotNull(policy.start(target))
        policy.start(blank)
        assertEquals(target, policy.finishBarrier(blank))
        assertFalse(policy.isGatewayActive)
        assertFalse(policy.permitsSubframe("about:blank"))
        assertFalse(policy.permitsSubframe("about:srcdoc"))
    }

    @Test fun gatewayAllowsOnlyNormalHttpsCloudflareChallengeResources() {
        assertTrue(isCloudflareChallengeResource(turnstile))
        assertTrue(isCloudflareChallengeResource("https://challenges.cloudflare.com:443/x"))
        assertTrue(isCloudflareChallengeResource("https://CHALLENGES.cloudflare.com/x"))
        for (rejected in listOf(
            "http://challenges.cloudflare.com/x",
            "https://challenges.cloudflare.com:8443/x",
            "https://evilchallenges.cloudflare.com/x",
            "https://challenges.cloudflare.com.evil.test/x",
            "https://challenges.cloudflare.com@evil.test/x",
            "https://user@challenges.cloudflare.com/x",
            "file:///challenges.cloudflare.com",
            "about:blank",
        )) {
            assertFalse(rejected, isCloudflareChallengeResource(rejected))
        }

        val policy = GatewayHandoff(identity, false)
        assertEquals("external", policy.route(turnstile))
        assertFalse(policy.isGatewayActive)
        assertTrue(policy.permitsSubframe(turnstile))
        assertFalse(policy.accepts(identity.origin, true, "a".repeat(64)))
        assertEquals("load", policy.route(challenge))
        assertTrue(policy.isGatewayActive)
        assertTrue(policy.permitsSubframe(turnstile))
    }

    @Test fun mainFramesNeverAllowBlankFilesPlainHttpOrRemoteBridge() {
        val policy = GatewayHandoff(identity, false)
        for (rejected in listOf(
            "about:blank",
            "about:srcdoc",
            "about:blank?cox-gateway=1",
            "file:///etc/passwd",
            "content://secret",
            "http://host:3773/",
            "javascript:alert(1)",
        )) {
            assertEquals(rejected, "block", policy.route(rejected))
            assertFalse(rejected, policy.permitsMainFrame(rejected))
        }
        assertEquals("external", policy.route("https://evilchallenges.cloudflare.com/cdn-cgi/challenge-platform/x"))
        assertEquals("external", policy.route("https://challenges.cloudflare.com.evil.test/"))
        assertEquals("block", policy.route("http://challenges.cloudflare.com/"))
        assertEquals("block", policy.route("https://user@challenges.cloudflare.com/"))
        assertEquals("external", policy.route(turnstile))
        assertFalse(policy.isGatewayActive)
        assertEquals("load", policy.route(challenge))
        assertEquals("load", policy.route("https://accounts.example/sso"))
        assertEquals("block", policy.route("http://accounts.example/sso"))
        assertEquals("block", policy.route("about:blank"))
        assertFalse(policy.accepts(identity.origin, true, "a".repeat(64)))
    }

    @Test fun mainFrameBarrierTicketIsExactAndBlankDocumentsStayBlockedDuringGateway() {
        val policy = GatewayHandoff(identity, true)
        policy.start(challenge)
        val target = "${identity.origin}/threads/a"
        val blank = requireNotNull(policy.start(target))
        assertTrue(policy.permitsMainFrame(blank))
        assertFalse(policy.permitsMainFrame("about:blank"))
        assertFalse(policy.permitsMainFrame("about:srcdoc"))
        assertFalse(policy.permitsMainFrame("about:blank?cox-gateway=999"))
        assertFalse(policy.permitsMainFrame("file:///secret"))
        assertFalse(policy.permitsMainFrame("http://challenges.cloudflare.com/"))
        assertEquals("block", policy.route("file:///secret"))
    }

    @Test fun challengeResponsesAreNotTreatedAsAuthenticated() {
        assertTrue(isCloudflareChallengeResponse(mapOf("cf-mitigated" to "challenge")))
        assertTrue(isCloudflareChallengeResponse(mapOf("CF-Mitigated" to " Challenge ")))
        assertFalse(isCloudflareChallengeResponse(null))
        assertFalse(isCloudflareChallengeResponse(emptyMap()))
        assertFalse(isCloudflareChallengeResponse(mapOf("cf-mitigated" to "managed")))
        assertFalse(isCloudflareChallengeResponse(mapOf("cf-ray" to "challenge")))
        assertFalse(isCloudflareChallengeResponse(mapOf("server" to "cloudflare")))

        val target = "${identity.origin}/threads/a"
        assertTrue(isGatewayOriginReturn(target, identity))
        for (rejected in listOf(
            "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x",
            "https://host:3773/cdn-cgi/access/authorized",
            "https://host:3773/cdn-cgi/challenge-platform/x",
            "https://host:3774/threads/a",
            "http://host:3773/threads/a",
            "about:blank",
            "about:srcdoc",
            "file:///threads/a",
        )) {
            assertFalse(rejected, isGatewayOriginReturn(rejected, identity))
        }

        val token = "a".repeat(64)
        val policy = GatewayHandoff(identity, true)
        policy.start(target)
        policy.challengeObserved(target)
        assertTrue(policy.isGatewayActive)
        assertFalse(policy.commit(target, token))
        assertFalse(policy.accepts(identity.origin, true, token))

        val retryBlank = requireNotNull(policy.start(target))
        policy.start(retryBlank)
        assertEquals(target, policy.finishBarrier(retryBlank))
        policy.start(target)
        assertTrue(policy.commit(target, token))
    }

    @Test fun sameUrlReloadRevalidatesAndStillChallengeDoesNotAttachBridge() {
        val token = "b".repeat(64)
        val target = "${identity.origin}/threads/a"
        val policy = GatewayHandoff(identity, true)
        policy.start(target)
        policy.challengeObserved(target)
        assertFalse(policy.commit(target, token))

        val firstReload = requireNotNull(policy.start(target))
        policy.start(firstReload)
        assertEquals(target, policy.finishBarrier(firstReload))
        policy.start(target)
        policy.challengeObserved(target)
        assertTrue(policy.isGatewayActive)
        assertFalse(policy.commit(target, token))
        assertFalse(policy.accepts(identity.origin, true, token))

        val secondReload = requireNotNull(policy.start(target))
        policy.start(secondReload)
        assertEquals(target, policy.finishBarrier(secondReload))
        policy.start(target)
        assertTrue(policy.commit(target, token))
        assertTrue(policy.accepts(identity.origin, true, token))
    }

    @Test fun httpErrorResponseIsNotTreatedAsCompletedDocument() {
        val token = "c".repeat(64)
        val target = "${identity.origin}/threads/a"
        val policy = GatewayHandoff(identity, false)
        policy.start(target)
        policy.errorObserved(target)
        assertFalse(policy.commit(target, token))
        assertFalse(policy.accepts(identity.origin, true, token))

        policy.start(target)
        assertTrue(policy.commit(target, token))
        assertTrue(policy.accepts(identity.origin, true, token))
    }

    @Test fun plainForbiddenLoginPageIsNotClassifiedAsChallenge() {
        assertFalse(isCloudflareChallengeResponse(emptyMap()))
        assertFalse(isCloudflareChallengeResponse(mapOf("content-type" to "text/html")))
        assertFalse(isCloudflareChallengeResponse(mapOf("cf-mitigated" to "")))
    }
}

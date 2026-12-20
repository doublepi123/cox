# Connection recovery

The client validates the current server's descriptor and orchestration protocol
before opening a replacement session. Descriptor requests bypass HTTP caches,
preserve the caller's cookie and redirect policy, and abort at their deadline.
No cached identity authorizes a replacement session.

Transient failures use jittered exponential backoff, capped at 15 seconds. An
explicit retry, application return or network change wakes that wait. Returning
online resets the retry ladder. Authentication and configuration failures remain
blocked rather than being retried continuously.

Browser focus, visibility and page-restoration events are coalesced within 500 ms.
After 30 seconds in the background, a restored page requests the existing fast
long-resume probe instead of the ordinary foreground probe. Browser freeze/resume
and persisted page restoration also select that path. Visible network changes,
including supported Wi-Fi/cellular change events, request a quick health check.
A healthy session is retained; a stalled setup can be cancelled and replaced,
while an in-progress snapshot synchronization is not restarted for duplicate
network notices.

A socket that died while the app was suspended gives no close event, so a
mobile resume whose probe is still unanswered after 500 ms connects a
replacement beside it. Whichever answers first wins: the live socket keeps
its session and the replacement is closed, or the connected replacement takes
over without the session on screen reading as disconnected.

The ordinary descriptor, connection setup and snapshot synchronization budgets
remain unchanged. Shortening retry backoff does not make an unavailable server
reachable or bypass authentication. Session recovery only reconnects transport
and resubscribes state; it does not replay agent turns, tool calls or mutations.

Each session estimates its round trip from Ping replies and health-check probes
(RFC 6298 smoothing). A measured slow route stretches the foreground probe budget
to twice the retransmission timeout, up to 15 seconds, and the silence allowed
before a socket counts as dead to one ping interval plus two timeouts, between
15 and 45 seconds. A long-resume probe keeps its short budget.

A foreground probe that times out no longer drops its socket. The supervisor
connects a replacement beside it: the live socket keeps its session if its probe
answers first, the connected replacement takes over without the session on screen
reading as disconnected. A replacement that fails ends the session; one still
connecting after the 15-second setup budget ends it too and continues as the next
connection attempt.

When a session is lost or replaced, the next session sends the server a
`server.reportConnectionLoss` report (reason, detail, connected time, silence
before the loss, round-trip timeout and network status) if the server advertises
`connectionLossReports`. The server records each report on its RPC span and every
closed socket as a `ws.connection.closed` span with its close code, initiator,
lifetime and inbound silence.

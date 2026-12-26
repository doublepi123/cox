# Connection recovery

The client validates the current server's descriptor and orchestration protocol
before opening a replacement session. Descriptor requests bypass HTTP caches,
preserve the caller's cookie and redirect policy, and abort at their deadline.
No cached identity authorizes a replacement session.

Transient failures use jittered exponential backoff, capped at 15 seconds. An
explicit retry, application return or network change wakes that wait. Returning
online resets the retry ladder. If discovery loses the primary server and then
finds it again during backoff, the client retries immediately. Further successful
discovery polls do not interrupt backoff if the WebSocket still cannot connect.
Authentication and configuration failures remain
blocked rather than being retried continuously.

Background timer throttling is not treated as a dead server. Ping timeouts are
armed only after a Ping is actually sent; if a throttled timer wakes with an
outstanding Ping, that Ping gets one fresh bounded reply window during the same
silence instead of timing out the socket. Overlapping wake events do not
endlessly postpone the timeout. A sent idle Ping also feeds the
unanswered-request check, so silence with an outstanding request starts the
quick probe before the default 15-second hard liveness deadline, which remains
unchanged. When the supervisor's foreground liveness check runs late for the
same reason, it performs an active check instead of immediately dropping the
socket.

Browser focus, visibility and page-restoration events are coalesced within 500 ms.
After 30 seconds in the background, a restored page requests the long-resume
probe instead of the ordinary foreground probe. Browser freeze/resume and
persisted page restoration also select that path. A short background return on
desktop or mobile selects `application-active-probe`; focus alone still uses
the ordinary foreground probe. Visible network
changes, including supported Wi-Fi/cellular change events, request a quick
health check; quality-only changes within the same network type are filtered
out. A healthy session is retained; a stalled setup can be cancelled and
replaced, while an in-progress snapshot synchronization is not restarted for
duplicate network notices.

Each session estimates its round trip from Ping replies and health-check probes
(RFC 6298 smoothing). Foreground probes start at 3 seconds and long-resume probes
at 1.5 seconds; either stretches to twice the retransmission timeout, capped at
15 seconds, including when a new wake overlaps a running probe. The silence
allowed before a foreground socket counts as dead is one ping interval plus two
timeouts, between 15 and 45 seconds.

A socket that died while the app was suspended gives no close event, so a
background return, desktop or mobile, whose probe is still unanswered after
500 ms connects a replacement beside it. The replacement races the original
probe: a successful fresh HTTP descriptor or raw WebSocket open does not
constitute takeover, and a failed speculative replacement before the probe
deadline lets the original socket answer. The live socket keeps its session if
it answers or shows a frame first, and the losing replacement is closed.
Replacement readiness means the initial server configuration is synchronized; a
ready replacement takes over without the session on screen reading as
disconnected. While a replacement is pending, the old session stays connected
until it is ready, unless the transport really fails, the user disconnects, or
the bounded probe or setup deadline expires. A pending dial adopted after a
probe timeout keeps its opening deadline measured from the actual dial start, so
opening stays bounded to 15 seconds in total including time before adoption,
while a connection that has actually opened and reached snapshot synchronization
keeps its synchronization budget. During a stalled probe, an explicit retry or a
real network return or network-type change restarts a stale opening on the new
path promptly instead of waiting on the old dial, coalescing duplicate signals;
a healthy session or a replacement already synchronizing its snapshot is not
torn down by network churn. A failed replacement after that deadline recovers
promptly instead of waiting for the old socket.

The ordinary descriptor, connection setup and snapshot synchronization budgets
remain unchanged. Shortening retry backoff does not make an unavailable server
reachable or bypass authentication. Session recovery only reconnects transport
and resubscribes state; it does not replay agent turns, tool calls or mutations.

When a session is lost or replaced, the next session sends the server a
`server.reportConnectionLoss` report (reason, detail, recovery, connected time,
silence before the loss, round-trip timeout and network status) if the server
advertises `connectionLossReports`. When the loss followed a probe, the report
also carries the probe trigger, timeout, elapsed time and replacement state; the
server records these on the report's RPC span as
`connection.loss.probe_trigger`, `connection.loss.probe_timeout_ms`,
`connection.loss.probe_elapsed_ms` and `connection.loss.replacement`, and records
every closed socket as a `ws.connection.closed` span with its close code,
initiator, lifetime and inbound silence.

# Focus Points leaderboard service

This is the shared service used by the extension's optional friends leaderboard. It needs a computer or hosting provider that can keep a Node.js process running, persistent disk storage, and a public HTTPS address reachable by all friends. Everyone must use the same service URL. This folder does not deploy or host the service automatically; hosting providers may charge for their services.

The service requires Node.js 18 or newer and has no external dependencies. From the project root, start it with:

```sh
node leaderboard-server/server.mjs
```

By default it listens on `127.0.0.1:8787` and keeps its database at `./leaderboard-data/data.json` relative to the current directory. Set `PORT`, `HOST`, and `LEADERBOARD_DATA_FILE` as needed. Store the data file on persistent storage, restrict access to the service account, and back it up. Run only one server process against a given file: the JSON file is not a multi-process database.

For remote use, put an HTTPS reverse proxy in front of the service and point it to `http://127.0.0.1:8787`. Keep the Node process bound to localhost; never expose its unencrypted HTTP endpoint to the internet. Configure the proxy with a valid TLS certificate, request-size limits, connection timeouts, and rate limiting. Configure it not to log `Authorization` headers or request bodies, which can contain secret tokens and invitation codes. The built-in IP limit applies to the proxy's connection address when proxied, so set an appropriate rate limit at the proxy for actual clients. Use a process supervisor to restart the service and persistent disk rather than an ephemeral filesystem. The service is a small single-process implementation intended for a trusted group, not a large public service.

Once it is running, each person enables the leaderboard in their extension, enters the same HTTPS service URL and chooses a display name. One friend creates an invitation code and shares it privately; the other enters it in the extension. Codes expire after 24 hours, can be used once, and generating a new code invalidates the previous one. Friends can remove one another or delete their leaderboard account. Each installation uses a secret token; losing it means the account cannot be recovered. The server stores only a hash of the token, name, friendship links, and daily net scores, not browsing history or site rules. Scores are self-reported by the extension and can be altered by its user. A score uses the submitter's local calendar day, which may differ between time zones. The service retains at most 400 scored dates per account.

The extension sends the most recent daily net score, including losses; the service replaces that day's previously received value. An account sees its own scores and those of its connected friends only. Missing scores appear as unavailable rather than zero.

To run the service's integration tests:

```sh
node --test leaderboard-server/server.test.mjs
```

The tests start an HTTP server bound to loopback on a randomly assigned local port and create temporary data files.

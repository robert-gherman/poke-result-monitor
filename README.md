# Pokésearch

A mobile-first Pokémon GO search page for Robert Gherman's GitHub Pages site. Plain HTML, CSS and JavaScript; no npm installation or build step. The existing Python monitor in the parent directory is separate and is not published.

## Features

- **Events** page ([events.html](./site/events.html), linked from the header): every event in the [LeekDuck](https://leekduck.com/events/) calendar, read from the public [ScrapedDuck](https://github.com/bigfoott/ScrapedDuck) JSON mirror straight from the browser (no Worker requests). A featured hero (Community Day, GO Tour, Raid Day…) shows dates, bonuses with icons, featured Pokémon with shiny markers, special research and notes. **Happening now** lists events live in your time zone and local-time events already live in other time zones (they start at UTC+14 and end at UTC−12); **Upcoming** is grouped by start day; undated events appear under **Date to be announced**, so nothing is dropped. Community Days spanning two days are treated as two 2–5 PM sessions. Also lists current raid bosses by tier (raid-egg artwork, types, CP and weather-boosted CP), the egg pool by distance (egg artwork, Adventure Sync and gift pools), field research rewards and Team GO Rocket lineups. Filter by type or by event/Pokémon name. Feeds are cached in local storage for 30 minutes and kept for up to 7 days as an offline fallback; a section that fails is retried after 5 minutes, and the others still render. Feed text is shown only as text; links are limited to leekduck.com and images to known HTTPS artwork hosts.
- Every Pokémon in the UI shows its image next to its name: suggestions, selected chips, the Browse picker, results and the Events page. Species use PokeAPI sprites (<1 KB); forms and costumes try the Pokémon GO form icon from [PokeMiners](https://github.com/PokeMiners/pogo_assets) first and fall back to the species sprite, then to the Pokédex number. Images load lazily.
- Pokémon and specific form/costume selection; include/exclude modes.
- Type a name or Pokédex number for suggestions on every keystroke. Add several Pokémon or forms to a removable list; suggestions use the downloaded catalogue and make no API requests. Keyboard arrows/Enter and touch selection are supported.
- **Favorite searches** appears at the top of the filter panel. **Save favorite** works even with no Pokémon selected and saves the full active search: Pokémon/forms, inclusion/exclusion, stats/IV, location/coordinates/radius, PvP, sizes, weather, gender, flags, advanced filters and sorting. Load restores those filters without making an API request. Existing Pokémon-only presets still load their lists while preserving other filters. Up to 50 presets with 60-character names are supported; guest presets stay in the current browser. Signed-in favorites, including the Community Day toggle, are saved to the Pokésearch account and available on other devices. **Import device presets** copies missing names without overwriting existing account favorites. Use **Refresh favorites** to see edits from another open device. Older sessions must sign in once to enable sync. Favorites are retained when the 30-day provider token expires. Connection tokens, API URLs and result data are excluded.
- Shiny and background flags, location text or coordinates/radius, IV percentage/raw IV, CP, level, PvP, size, weather, form, gender, minimum time left, trainer ID and sorting.
- Every item in the API's `results` array is shown in one list, regardless of `cap` or `total_matches` metadata. The page reports the actual array count without inferring an account limit from `cap`. No ten-item pagination, extra pages, automatic searches, polling, or hidden retries. If the provider itself returns only 5 or 10 rows, the UI cannot reconstruct encounters absent from the response.
- **Community Day · 2–5 PM local** shows the returned encounters whose local time is at least 14:00 and before 17:00 right now. It starts a normal search if none has run yet; after that, toggling or crossing a time boundary just updates the list. It uses IANA time zones and city/region information, not the visitor's time or a country's capital. Ambiguous locations are counted separately. This is a time-window filter, not an event-calendar or featured-species lookup.
- **Sign in → Create account or replace token** saves a provider token under a Pokésearch username and password. **Sign in** on another device with the same credentials; no provider token is needed again during the 30-day window unless the provider revokes or expires it sooner. Reopening or signing in does not renew the window. **Account → Sign out** clears this device's login; the encrypted account copy remains until expiry. To renew, use the same username and password and save a current provider token. Passwords cannot be reset. Guest use and the existing device-only connection settings remain available.
- Each search result shows the **current local time** beside its location, updated every minute. When the place spans multiple possible local times, the card lists them rather than guessing; **Find** or already remembered coordinates resolve the time zone offline. Unknown locations without coordinates are labeled. Explicit provider time zones take precedence. The coordinate map is approximate near borders ([tz-lookup 11.8.0](https://github.com/photostructure/tz-lookup), [license](./site/vendor/tz-lookup-LICENSE.txt)); no location is sent to a geocoder.
- **✓ Clicked** remembers each encounter you pressed Find on, even if the reveal failed. The marker stays on this browser across searches, refreshes and signing back into the same account. Guest and named-account histories are separate; clearing site data removes them. Only encounter identifiers are kept for this marker, not coordinates or tokens.
- **Find** reveals coordinates and immediately attempts to copy them. The revealed encounter stays saved in this browser: after a new search or reopening the page, the same active encounter shows **Copy again** and does not spend another reveal. Another spawn of the same species still requires its own reveal. Clipboard failures show selectable coordinates. Reveals run one at a time. A provider 429 pauses every unrevealed result for the supplied cooldown, including results from a new search, with no automatic retries. Previously revealed coordinates can still be copied.
- Guest searches may work while guest reveals are blocked, especially through a shared serverless connection. Connection settings can verify your own provider token before using it. After verification, your token and its API server URL are saved together in this browser's local storage and restored on your next visit. Tokens are never built into assets, logged, included in search presets, or read from the monitor's private files. Disconnect removes the saved connection; other open tabs also clear their account access and cached results. Changing connections clears old encounters and cancels pending requests so a fresh search uses the current account.
- Identical searches are reused in tab memory for up to 15 seconds (5 seconds for empty results), shortened by any known encounter expiry. Results show the original fetch time and a cached label. Up to 500 revealed encounters survive new searches and reopening the browser until despawn, capped at one hour; unknown despawn times use 60 seconds. Reopening never extends expiry, and an earlier corrected despawn shortens the saved lifetime. Coordinates are scoped to the current account and API server with a random connection ID, without duplicating tokens in the coordinate cache. Nothing automatically searches, reveals or copies on a cache hit. Changing account/server or disconnecting clears both caches; reloading clears only search responses. If saving coordinates fails, copies still work in the tab and a toast explains that persistence is unavailable.
- The bridge briefly shares successful, unpersonalized guest searches within each warm server instance and combines concurrent identical requests. Authenticated searches, trainer-specific searches, account checks, reveals, errors and malformed responses bypass shared storage. This best-effort memory cache has no new service or storage charge; cold starts/other instances miss it. Browser hits avoid Worker requests; bridge hits still count as Worker requests but avoid another provider search. Caching cannot unblock a first reveal rejected by the provider.

## Local development

Use Node.js 22 or newer:

```sh
npm run dev
```

Open http://127.0.0.1:4173 in standalone Chromium. The local server serves only [site](./site/) and the API bridge; parent monitor credentials are never served. Search requests reach the real provider only when you click Search. Find consumes a provider reveal request. On localhost, the page defaults to its local bridge; the published site defaults to the deployed Cloudflare Worker. A URL saved in connection settings overrides either default.

```sh
npm test            # unit tests, including performance budgets for hot paths
npm run check
npm run test:browser  # needs Chromium + npm run dev, see below
```

`npm test` includes [tests/performance.test.mjs](./tests/performance.test.mjs): per-keystroke catalogue filtering, image URL generation, 5,000-result payloads and caches, the largest favorites list, and a 1,000-event calendar. [tests/chromium-perf.mjs](./tests/chromium-perf.mjs) drives both pages in Chromium with every request served from fixtures: keystroke-to-paint, picker open, 1,000 rendered results, long tasks during countdown ticks, DOM/listener/heap growth across repeated searches, full event coverage, image beside every Pokémon name, live/elsewhere transitions, caching, partial and full feed outages, hostile feed data, CSP violations and 11 viewport widths. It writes `.test-artifacts/perf-report.json`.

Start the browser for the Chromium tests with, for example, Playwright's headless shell: `chrome-headless-shell --remote-debugging-port=9222 --user-data-dir=/tmp/pokesearch-test about:blank`. On this machine the bundled `chrome-mac/Chromium.app` (Chrome 160) hung on every navigation in headless mode, including `data:` URLs.

## Free hosting

The provider rejects the GitHub Pages origin in its CORS policy. GitHub Pages serves static files and cannot execute the required API bridge. Host the page on GitHub Pages and deploy the small bridge on **one** of these free services. Hosting limits and provider account limits continue to apply.

### GitHub Pages

This repository is public under the personal `robert-gherman` account and uses free GitHub Pages at https://robert-gherman.github.io/poke-result-monitor/. Only static website assets are published; the API bridge must be deployed separately as described below.

The live site is connected to https://poke-result-monitor.gherman-robert01.workers.dev. Cloudflare's GitHub integration redeploys the Worker when `main` changes. Frontend changes still need the `gh-pages` publication below.

Push this directory as the repository root. Publish just [site](./site/) to a `gh-pages` branch and select that branch, path `/`, in Settings → Pages. All asset paths are relative, so both a root site and `/poke-result-monitor/` work. Do not copy the parent monitor's private files into this repository.

After changes, republish the static files:

```sh
git add site
git commit -m "Update search page"
git push origin main
git subtree push --prefix=site origin gh-pages
```

### Vercel

1. Import this repository into your Vercel account, use the **Other** framework preset, and leave the build command empty. [vercel.json](./vercel.json) selects the static output and API function.
2. Deploy. The same Vercel URL hosts a working preview and the bridge at `https://YOUR-PROJECT.vercel.app/api/bridge`.
3. Set `apiEndpoint` in [site/config.js](./site/config.js) to that bridge URL and republish the static files using the commands above. Alternatively, save that URL in the page's connection settings for your device.
4. The bridge permits `https://robert-gherman.github.io` by default. For a custom domain, set the Vercel environment variable `ALLOWED_ORIGINS` to a comma-separated list of exact HTTPS origins and redeploy.

No shared provider token is required or supported in server configuration. If needed, enter your own provider token in the page's optional connection field. Use only a server you control; a supplied token is sent to that server.

### Cloudflare Workers alternative

Deploy [server/worker.mjs](./server/worker.mjs) using [wrangler.toml](./wrangler.toml), then set `apiEndpoint` to the resulting Worker URL. Update `ALLOWED_ORIGINS` for custom domains. No Cloudflare package is needed at runtime.

The ongoing [Workers Free plan](https://developers.cloudflare.com/workers/platform/pricing/) currently permits 100,000 requests per account/day, resetting at midnight UTC, with 10 ms of CPU time per invocation. Network waiting does not count as CPU time. Requests fail when the free daily quota is exhausted; paid usage requires a paid plan. Searches, reveals and CORS preflights count toward Worker usage. Typing suggestions and saving/loading presets run locally and do not call the Worker. Provider result/reveal limits apply separately.

Account storage uses the Cloudflare Worker’s `SEARCH_ACCOUNTS` SQLite Durable Object binding and migration in [wrangler.toml](./wrangler.toml). The browser derives separate login-proof and AES-GCM keys from the password with PBKDF2; it never sends the password or decryption key. The Worker verifies the provider token before saving, stores the encrypted copy and hashed proof, enforces expiry on reads, and removes expired ciphertext with an alarm. The username and verifier are kept so another user cannot take over an expired account. The active browser still stores its verified provider token locally; use a trusted browser and sign out on shared devices. The Vercel/local bridge without a Durable Object binding supports device-only connections, not cloud account storage. The account dialog uses the configured public bridge.

For provider operations, the bridge allows only `POST search`, `GET reveal/<code>`, authenticated `GET account` (a sanitized check of the provider's `/users/me` route), and its own `GET health`. Account verification returns only whether the token was accepted and the free/VIP tier; profile and trainer data are discarded. The bridge never accepts arbitrary upstream URLs, refreshes authentication, changes account tiers, or retries calls. Authentication and provider limits remain enforced upstream. A serverless bridge shares provider-visible outbound IPs, so anonymous rate limits may be shared among visitors.

## Resolving provider reveal limits

HTTP 429 from the provider is separate from Cloudflare's free hosting quota. A guest may receive it on their first reveal through Cloudflare even when searches succeed. A diagnostic on 16 November 2026 returned coordinates through a direct connection from the development computer, while one search/reveal through the deployed Cloudflare Worker returned 429 with `retry_after: 179`. This isolates the observed failure to the Cloudflare request path, but does not establish how the provider counts or groups IPs. Repeating requests or waiting one cooldown did not establish reliable guest access through that path.

The original provider UI offers account login after a guest reveal limit. To use your own account here:

1. Sign in at https://pogocoordinates.com/search.
2. On desktop Chromium, open DevTools → Application → Local storage → `https://pogocoordinates.com` and copy your own `jwt` value. Never share it in chat or commit it.
3. Open this page's connection settings, retain your own bridge URL, paste the token, and save once for this browser. The bridge verifies it without returning private profile data. Search again to obtain fresh encounters. Provider account limits still apply; successful account verification does not guarantee reveal availability.

Your verified token stays saved on this browser/device for up to 30 days after saving, including after reloading or closing the tab. Disconnect removes it, and saving an empty token switches back to guest access. Use this on a device you trust; clearing site data also removes the token and saved search presets. If browser storage is full or blocked, saving shows an error and keeps the current connection. The provider can still expire or revoke a token; if access is rejected, sign in on the provider again and save a fresh token. There is no automatic refresh or extra account request when you revisit. A Discord account ID cannot authenticate. Sign in with Discord on the provider website first, then connect your own provider token here. A login on the provider's domain does not transfer automatically to GitHub Pages; a direct OAuth integration needs provider support and a registered callback. Your account may have a separate allowance, but it does not sign in other public visitors or guarantee reveals work through Cloudflare. The mobile alternative is to sign in and reveal directly on the provider's website, linked from the limit notice.

For personal use from a computer, the existing local server is also a direct connection option: run `npm run dev` and open http://127.0.0.1:4173. The local page defaults to `http://127.0.0.1:4173/api/bridge`; if you previously saved a different connection URL, update it in settings. It uses that computer's connection and still respects the provider's guest/account limits. It only listens on loopback and is available while running; this is not an always-on public backend. No IP rotation, forwarding-header spoofing, or shared credentials are implemented. Reliable public access may require provider-approved API access or a backend you control with suitable provider limits.

## Manual standalone Chromium checks

1. Test 320, 360, 375, 390, 430, 768 and 1280 CSS pixel widths, plus landscape and 200% zoom. Verify there is no horizontal page scroll, clipped control or overlapping result text. Inputs use at least 16px fonts to avoid mobile focus zoom.
2. Select Pokémon by name and ID, a species form, exclusions and several sizes; reopen the pickers and verify selection. Reset, switch IV/Stats/PvP/Area/Coordinates modes, and confirm hidden filters do not block submission.
3. Search zero, one and more than ten returned encounters; verify every returned encounter appears. A response with `total_matches: 0` and nonempty `results` must still display results.
4. Find an active encounter and paste into another app. Deny clipboard permission and verify the selectable coordinate fallback. Copy again and verify it reuses the already-revealed coordinates. Check expiry, provider 429 and authentication failures.
5. Disable the network during search; an error must appear without reporting zero matches or discarding previous results. Reset during a pending search; a late response must not replace the results.

Public Pokémon and form catalog snapshots are from the provider. Pokémon species thumbnails load from PokeAPI's public sprite collection (including shiny variants) and form icons from PokeMiners, with a Pokédex-number fallback on failure. Event data and event/bonus/Pokémon artwork come from LeekDuck via ScrapedDuck; egg and raid-egg artwork is drawn locally as SVG. Pokémon GO and Pokémon are trademarks of their respective owners; this project is unaffiliated.

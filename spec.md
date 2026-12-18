# Three Marks — running specification

In Three Marks, two sides alternate marks on a chalk slate. The first to complete a line of the required length wins. A full board with no line is a draw. The StarHermit engine runs the same package natively and in browsers.

## Modes and content
- **Learn** — five interactive lessons (Making a Mark, Taking Turns, Complete a Line, The Block, The Honest Draw). Every step needs the player's own action, checked through the rules' legality API; a failed step resets.
- **Journey** — 40 authored stages in five chapters (sealed cells, move limits, misère, wider boards, clocks, series), each chapter ending in a mastery stage. A stage unlocks when the previous one has a star; stars: 1 for a win, 2 for winning a round within par marks, 3 for also staying within par time.
- **Daily** — one ruleset and seed per UTC day (platform clock when it has answered, else the device's). The first attempt is ranked; replays and assisted runs are unranked.
- **Practice** — free play against Casual, Skilled, or Expert AI on a 3×3, 4×4, 5×5, 6×6, 9×9, or 11×11 board. Choose a line of three to six that fits the board, either mark, and a single round or series. Undo and Hint are available. **Play** starts a practice match with the current setup. **Practice Setup** opens the options directly from the title.
- **Pass and Play** — two players alternate marks on the same device. Choose the board size, line length, and series. The board names the current mark and the result offers a rematch.
- **Challenge** — six constrained standalone goals (10-second clock, four-mark limit, hollow centre, grand board, comeback, misère).
- **Hosted Play** — sign in to queue for a classic 3×3 match or invite a StarHermit friend to a private board. Both are unranked. The server validates each move and enforces a one-minute turn limit. Active matches can be reopened from the lobby.
- Five visual themes (Slate & Chalk, Ink & Paper, Night Grid, Sunbaked Dune, Deep Current); Journey chapters, challenges and dailies pick their own, Practice uses the chosen theme.
- Scoring (rules.js scoreBreakdown): round completed, objective, speed and efficiency bonuses, clean play, difficulty multiplier, series bonus. Six achievements (First Line, Quick Study, Journey Master, Five Days Running, Grand Slate, Century of Marks).
- Completed rounds update a win, loss, and draw record with a current streak per ruleset. Records appear on results and in the Practice and Pass and Play setup screens for the selected rules. Pass and Play names X and O in the record.

## Screens
Startup shows download progress for the menu styles and sound effects before opening the title. The title gives direct access to Play, Practice Setup, Pass and Play, and Hosted Play. All Modes also lists Learn, Journey, Daily, and Challenges. Profile shows identity, statistics, and shortcuts to Achievements, Settings, and How to Play. Settings covers theme, camera angle, left-handed controls, move confirmation, timing assistance, and palette. It also links to StarHermit Options and lets players reset progress. How to Play explains the rules and controls.

Sheets: match setup (rules summary, opponent, series, par, best; Start / Cancel), pause (Resume, Settings, How to play — both return to the pause sheet —, Leave match), results (headline, stars, score breakdown, series score, achievement badges, recommendation, leaderboard line; Retry / Play again (unranked), Next stage, Back to modes), lesson complete (Next lesson / Start playing, All lessons).

The HUD: objective, turn banner, both clocks on timed rulesets, Pause, the player's name and the cloud line (Synced / Saving… / Offline / Local); the match rail (content, round or series, rules, seed) and the actions rail (Undo, Hint, Camera) beside the slate from 1024 logical px (swapped for left-handed play); narrower windows show only the actions as a bottom bar, and portrait phones put the objective on its own row. Toasts at the bottom.

## Controls
- Pointer / finger: tap or click a cell to place a mark (with *Confirm before placing*, the first tap selects, the second places). A mouse shows a ghost mark under the pointer (red over an illegal cell). A drag tilts the camera slightly.
- Keys (rebindable in Options): arrows move the selection ring, Enter/Space place, Escape cancels / goes back / pauses, P pauses, U undoes, H hints, C cycles the camera angle (standard, top-down, low). The action formerly named `cameraReset` is `camera` now (custom bindings of it start from the default).
- Gamepad: D-pad / left stick moves, South places, East cancels, Start pauses, West undoes, North hints, right stick press changes the camera.
- Screen readers and play scripts see every cell as a named target ("Row 2, column 3: empty, available").

## Rules, AI and time
- js/rules.js (pure, deterministic), js/session.js (state machine, series, clocks, undo, lessons, progress) and js/content.js are the browser build's; the session takes injected timers and an AI hook.
- The session's timers run on the runtime's fixed steps (60 a second), so matches replay exactly; its platform time is the platform clock at start plus that clock.
- The practice AI and the hint (js/ai.js) search on a `starhermit:script` worker (native/ai-worker.js). The search runs on a compact board that makes exactly the browser build's choices (same order, node cap, terminal rules, evaluation, seeded stream; checked against the old ai.js in tests/ai.test.mjs) about 5× faster; Expert on the 5×5 board takes about a second natively.

## Look and sound
- The slate on `starhermit:scene` as the three.js r160 page drew it: wooden frame, procedural slate surface and etched grid, sealed-cell plugs, chalk X/O tubes drawn stroke by stroke, win line, ghost, selection and lesson rings, chalk dust and lamp-light motes, desk props, the authored camera with intro swoop and win pulse, fog fitted to the camera.
- Minor 23 follows three r185 lights and shadows, so the page's own values are used (key 2.6 with its fitted shadow box, bias −0.0005, normal bias 0.015, radius 4; rim 0.7; hemisphere 0.9 / 0.55 with reflections). Reflections: `new RoomEnvironment(renderer)` prefiltered at sigma 0.04, given to each lit material as its envMap with the page's envMapIntensity (r160 scaled scene.environment by each material's intensity; minor 23 scene.environment does not).
- Graphics follow the runtime's quality tier (native/quality.ts = gfx.js presets and budgets: shadows, GTAO, bloom, the display-space grade and vignette, antialiasing, particles, detail). Bloom is the r160 page's UnrealBloomPass (model "r160", strength 0.3); the grade is the page's S-curve (contrastCurve "s", 0.22) with its 0.98/+0.012 lift as display-space levels. The runtime owns Auto, render scale, frame-rate limit and readout. Chalk dust uses native GPU particles with automatic CPU fallback; static desk scenery is marked for the engine's shadow cache, and automatic ray-traced shadows are enabled on supported Vulkan devices. Packaged PNG/WebP textures and glTF images use block compression.
- The title, help and hosted screens replay through retained native UI when their contents are unchanged. Toasts use the engine's native stack, styling, accessibility announcements and lifetime management. Browser play requires WebGPU.
- Sound: the authored one-shots (sfx/*.opus), the per-theme ambience and the adaptive two-sine music pad, rendered into looping clips. The ambience plays on the music bus (the runtime has no ambience bus).

## Platform
- Save: the sealed progression document (js/storage.js) as the engine save (schema 1, device + cloud); conflicts merge with mergeProgression; the browser build's cloud slot (game:<slug>) is merged in once as a foreign save. The interrupted-match snapshot stays on the device.
- The game's options are engine settings; the browser build's settings KV values (theme, camera, palette, left-handed, confirm moves, timing assist) are adopted once and the old keys removed. Volumes, graphics, language, key/pad bindings, reduced motion, high contrast, text size and vibration are the runtime's Options.
- Leaderboard: signed in, unassisted Journey, Daily and Challenge matches post their total through score-script.js (range-checked, `high-score`), and the results show the rank.
- The packaged regional string tables follow the runtime's interface language.
- server.js is the browser build's unused sandbox host-contract script; it is not the manifest's server and not packaged.

## Checks
- `npm test`: node unit tests (rules, session, progression, content, i18n keys in all locales, AI parity, save/options migration) and tests/native.mjs (web index up to date, tsc, `starhermit check` without warnings, the native play scripts: journey (desktop, won match), learn-phone (all lessons by touch at DPR 3), menus (every screen, pause flows), landscape-practice (keys, hint, undo, camera)).
- `npm run plays` regenerates the journey and lesson scripts from the real session in node.
- `npm run test:browser` plays the web package in Chrome on the GPU at desktop, phone and landscape sizes.

## Known limitations
- Hosted head-to-head requires signing in to StarHermit.
- The old Graphics panel's per-effect overrides and the in-game key-binding editor are replaced by the runtime's Options.
- Guests' old browser localStorage progress can't migrate; cloud saves do.

<!-- regional-localization:start -->

### Regional interface languages

The string tables include complete regional variants for `fr-BE`, `de-BE`, `en-SG`, `en-HK`, `en-BQ`, `es-CO`, `de-IT`, `fr-IT`, `es-CL`, `es-AR`, `es-EC`, `de-BR`. These reuse the corresponding existing translations in their language family. The runtime can resolve the exact regional tag. Language selection is available from the game’s Options panel or F2 and is saved per player in `ui.language`. Changes apply during play. Additional national, regional and indigenous language packs are only shipped once every English message has a translation with intact placeholders and markup. Complete additional language tables: `nl-BE`, `zh-SG`, `ms-SG`, `nl-NL`, `fi-FI`, `sv-FI`, `id-ID`, `vi-VN`, `ja-JP`, `ta-SG`, `zh-HK`, `yue-HK`, `et-EE`, `ru-FI`, `ru-EE`, `da-DE`, `lb-BE`, `co-FR`, `eu-FR`, `ca-FR`, `oc-FR`, `sl-IT`, `fur-IT`, `ca-IT`, `oc-IT`, `ca-ES`, `eu-ES`, `gl-ES`, `su-ID`, `bew-ID`, `km-VN`.

<!-- regional-localization:end -->

Browser rendering uses the engine's asynchronous pipeline creation so newly encountered materials do not stall the page. Native play retains the engine's synchronous pipeline behavior.

Higher graphics tiers use native per-object motion blur for moving pieces and effects. Camera motion stays sharp, lower tiers omit the effect, and the runtime's Motion blur and Reduce motion preferences remain authoritative.

On engine 1.53.0 and later, browser play through WebGL 2 compiles a frame's shader programs together and holds that frame until they are linked, blends skinned meshes in one pass, reuses the window pass's depth, and uses a hardware WebGL 2 context when WebGPU's adapter is software.

The package pins StarHermit 1.72.0 (host API minor 71). Slow devices get the engine's resolution and quality budget at the lowest graphics levels.

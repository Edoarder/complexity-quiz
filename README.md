# Complexity Quiz

A multiplayer web app for the Fostering Research Synergies workshop. The host opens a room and projects its QR code. Participants join from their phones and can resume in the same browser after a reload or a lost connection.

The **Game rules** switch in Host controls shows or hides the instructions on the projector and player views. It starts on for every room, including the demo, and applies across all games in the room.

## Try the solo demo

1. Open the home page and choose **Start demo**. Eight simulated players join a private practice room. The demo needs no host key.
2. Open **Player view** and **Projector view** in the same browser. Join with your name in Player view. Keep the host tab open to advance the game.
3. Open the research questions, submit your own profile, then choose a network. The simulated players supply profiles and estimates. Reveal the results from the host tab and move through all five questions.
4. In **Build the Bridges**, pick one of the suggested names and write a research idea. The simulated player replies automatically. You can also try the optional second round.
5. In **Pizza Model vs Laplaciano**, enter a simulated neighbour’s two-digit code from the player view. Use **Simulate an encounter** in Host controls to let a simulated player take a turn. **End idea game** reveals the final result.

The demo lasts up to two hours and survives page reloads in the browser that started it. Starting a new demo replaces the previous one in that browser. Demo rooms are held in memory and disappear when the server restarts.

## Run locally

Requires Node.js 22 or later.

```sh
npm ci
npm start
```

1. On the host laptop, open the **same-network host address** ending in `/host` printed by the server. It uses the laptop’s local IP. For a test with just one laptop, use `http://localhost:3000/host`.
2. Enter the host key printed in the terminal. Create a room and select **Open projector view**.
3. Put the projector and phones on a network that permits devices to reach the laptop. Scan the QR or open the link shown under it. Join using the name you want others to call you. Names must be unique within the room. A QR created from a localhost URL only works on that same laptop.
4. Start the ready check, reveal results, and return to the lobby to repeat. The link stays the same for all rounds in a room.

## Build the first network

1. From the host console select **Open research questions**. For each question, players choose the one option closest to their research and submit all three answers together.
2. The host sees the number of submitted profiles and three private previews. Compare the graphs with at least one match, at least two matches, and the fixed 24-node backup. Each preview includes links, density, components, largest component, isolates, and triangles.
3. Choose **Use network** to freeze the selected graph. The projector shows three anonymous bar charts of the room’s answers before the estimation quiz. The host console displays the graph throughout the quiz. The projector starts with the graph hidden, and the host can show or hide it explicitly. A newer submission invalidates an older preview selection. To revisit the choice, select **Reopen research questions**. Existing submissions are retained.
4. Only submitted profiles create vertices in the live network. “Other” never counts as a match. The backup graph uses fictional anonymous vertices. Late arrivals can still join the room after the graph has been frozen.

## Run the collective estimation quiz

1. After selecting the frozen network, choose **Start estimation quiz** in the host console.
2. Players submit one number on each phone. In question four they submit both maximum degree and mean degree. Players can revise their estimates until the host chooses **Reveal estimates**. A reload resumes the current question and restores the player's saved vote.
3. The projector hides the graph when each question opens. The host can show or hide it as needed. Each reveal shows the distribution, exact value, and room mean. On their phone, players also see their own estimate marked on the chart and how far above or below the exact value it was. Use **Next question** and then **Show summary** for the recap.
4. Links count once, components include isolated nodes, and mean degree includes every node. The diameter applies to the highlighted largest component. If two components tie in size, the component containing the earliest node in the frozen graph is highlighted.

## Run Build the Bridges

1. From the quiz summary choose **Start Build the Bridges**. The host can also run it directly after showing a network for rehearsals. Each round lasts six minutes, or until the host chooses **End bridge round**.
2. Both players enter the name the other person joined with and write a short research idea (up to 160 characters). The bridge counts once both have submitted. They can enter the same idea or contribute one each. Either participant can cancel a pending request. Each player can confirm one bridge per round.
3. Each round's results show the number of connected components before and after the round, and how many pairs went from farther apart to within two links. When the roster has two or more identified topics, the metric includes pairs with two different known topics. Players who selected **Other** can still form links and help connect people as intermediaries. With fewer than two known topics, the metric includes all pairs.
4. The host console, projector and phones show the live graph with confirmed bridges highlighted. The graph keeps the real links chosen in the quiz. If the quiz used the fictional backup graph, the app rebuilds a real graph with the two-match rule. The roster includes players already in the room when this game opens and is visible in the host console.
5. The host can review the confirmed ideas, show them to the room, and download them as JSON. The room sees the ideas without names. The host export includes the pair’s nicknames.
6. After round one, the host can choose **Start second bridge round**. Each phone lists participants without a direct link to its player. The second round starts from the graph built in the first round, and both rounds' ideas are available at the end.
7. After a bridge round closes, the host can use **Connect two components** to add links between groups that are still disconnected. The results count host-added links separately and carry them into the idea game.

## Run Pizza Model vs Laplaciano

1. After Build the Bridges, the host can choose an online starting supporter for each idea or leave either choice on **Random**. Both must be in the same connected component. Set a time limit (six minutes by default) and choose **Start Pizza Model vs Laplaciano**. Everyone else starts neutral.
2. Players with a colour can choose someone of a different colour or a neutral player from the **Your neighbours** list, ask them for their two-digit game code, and enter it on their phone. Only the demo shows neighbours’ codes in that list. Codes run from 00 to 99, so the room holds up to 100 participants. Both phones show the outcome with a horizontal blue/red split that resolves to the winning colour. The split moves in opposite directions on the two phones. The same link can be used again if the players have different colours and both have finished their 7-second cooldowns.
3. For each encounter, the server counts both players and their immediate neighbours once each. It draws among Pizza Model supporters (blue) and Laplaciano supporters (red) in proportion to these counts. Neutrals contribute no votes. Both participants adopt the selected colour, even when the initiator is the one who changes. The seed players follow the same rules as everyone else.
4. The phones and projector show colours, supporter counts and time. The game ends when a colour disappears, the countdown reaches zero, or the host ends it. The host can use **Add time** while the countdown is running. The idea with more current supporters wins. Equal totals are a draw. The bridge ideas remain available for host download.

The pre-existing ready check is available from the lobby.

Research option labels are maintained in `network.js`. They were informed by the FRS Parma audience, including research at [City Science Laboratory](https://physycom.github.io/team/), [CREF](https://www.cref.it/en/news-en/economic-complexity-and-matrix-factorization-inferring-hidden-capabilities-in-municipal-production-networks/), [Groningen](https://www.rug.nl/research/department-of-sociology/research/research-themes/statistical-methods-analysis-social-networks?lang=en) and the [Statistical Physics and Complex Systems community in Parma](https://www.fisicastatistica.unipr.it/conf/PARMA2026/welcome_E.php). Participants choose their own profiles.

## Host it for phones on different networks

For a rehearsal, connect the private GitHub repository to Render and create a Blueprint from `main`. The included `render.yaml` creates a free Node web service in Frankfurt, generates the host key, and leaves app deploys under manual control. Once the service is live, share its HTTPS homepage for **Start demo**. The host key is under **Environment** on the service dashboard.

The free service sleeps after inactivity and its filesystem is temporary. For a live workshop that needs to keep room state across restarts, use an always-on service with a persistent volume and point `QUIZ_DATA_DIR` at its mount path.

Deploy this repository as a **single Node web service** reachable over HTTPS. Set the build command to `npm ci`, start command to `npm start`, and health-check path to `/health`. The process listens on the platform’s `PORT`. Set these variables on the host:

| Variable | Purpose |
| --- | --- |
| `QUIZ_HOST_KEY` | A strong private key for the host console. Locally it defaults to a random key printed at startup. |
| `PUBLIC_ORIGIN` | The HTTPS origin participants can reach, for example `https://quiz.example.org`. It determines what the QR encodes. If omitted, the app uses the incoming origin. |
| `QUIZ_DATA_DIR` | A writable directory for session state. Set it to a mounted persistent volume to retain rooms across deployments and instances being replaced. The local default is `data/`. |

Keep a single server instance for this version. Rooms, player identities, and answers are stored in one atomically replaced JSON file, and recent presence is held in memory. Players resume using a room-specific cookie retained by their browser. A different browser or cleared cookies starts a new player identity. Connection failures leave the latest view in place, and the client retries until it can load the current phase.

## Extend the quiz

After the final game, **Download all game data (JSON)** in Host controls exports the room, participant names with export-specific IDs, research profiles, graph choices, estimation votes and reveals, bridge ideas and results, and contagion encounters with UTC timestamps, local support and outcomes. The event history tracks recorded submissions, revisions and phase changes. Older rooms include surviving data and any timestamps already recorded.

Graph edges and bridge endpoint indices refer to the order in `nodePlayers` or `roster`. Backup nodes have no participant IDs. Since the export includes names and individual responses, handle it as identifiable participant data.

- `rounds.js` defines the ready check text and choices.
- `estimation.js` defines the five questions, accepted answers, and anonymous vote aggregation.
- `network.js` defines the research questions, matching rules, backup topology, and preview metrics.
- `server.js` owns the room state, phase transitions, answers, and projected results. The transition flow is lobby → round → results → lobby. A round number guards against actions from an earlier round.
- `public/app.js` has the three client views. Polling reloads a snapshot of the current room, so clients can skip directly to the latest phase after a disconnection.
- `npm test` exercises the HTTP flow with two isolated players, late reconnection, a stale answer, and a server restart.

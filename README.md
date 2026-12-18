# Ziggurat relay

The server that lets two (up to eight) players meet over the internet. Both games connect **out** to it, so nobody
has to open ports or touch a router, and it works behind mobile networks and CGNAT too. It keeps rooms with
four-letter codes and passes messages between the players of a room. It knows nothing about any game, so every
Ziggurat game can share one relay.

It is one file, `server.js` (Node 18 or newer, one package: `ws`).

## On your own computer (to try it)

    cd relay
    npm install
    node server.js                 # ziggurat relay on port 8080

Then start the game with `--relay ws://localhost:8080` (or set `ZGI_RELAY=ws://localhost:8080`), twice: host in one,
join in the other. Over your home network a friend can use `ws://<your computer's address>:8080`.

## Free on Render (for playing with friends over the internet)

1. Put the project on GitHub (the whole project is fine; private is fine too).
2. On https://render.com sign in (with GitHub is easiest), then **New > Web Service** and pick the repository.
3. Settings:
   - **Root Directory**: `relay`
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `node server.js`
   - **Instance Type**: Free
   - **Region**: Frankfurt (the closest one to Norway)
4. Create it. When it is live, the dashboard shows its address, like `https://ziggurat-relay.onrender.com`
   (Render adds a few letters when the name is taken). Opening it in a browser shows `ziggurat relay: 0 rooms...`.
5. Tell the game: in the game's `defs.lua`, `NET = { relay = "wss://ziggurat-relay.onrender.com", version = 1 }`
   (the same address with `wss://` instead of `https://`), then build or package again. Or, without rebuilding,
   put the address in a file `relay.txt` beside the game's .exe (`./build-msys2.sh iso-package` copies
   `iso/games/<game>/relay.txt` there if you keep one).

`render.yaml` here does the same as a Blueprint (**New > Blueprint**).

What the free plan means: the server goes to sleep after 15 minutes with nobody on it, and the first game that comes
along wakes it up, which takes about a minute (the game says "Reaching the relay..." meanwhile). While anyone is
playing it stays awake. A new deploy of the relay ends the games running on it.

## Protocol

See the top of `server.js`. In short: JSON text messages to make or join a room (`host`, `join`, `resume`, `lock`,
`kick`), and binary messages whose first byte is the slot they are for (the relay changes it to the slot they came
from). A player whose connection drops keeps their place for 30 seconds and can `resume` it with the token they got.

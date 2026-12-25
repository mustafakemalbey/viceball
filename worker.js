
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("WebSocket gerekli", { status: 426 });
      }

      const roomId = env.ROOM.idFromName("viceball-room");
      const room = env.ROOM.get(roomId);
      return room.fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};

export class Room {
  constructor(state) {
    this.state = state;
    this.clients = new Map();
    this.players = {};
    this.nextId = 1;
    this.ball = { x: 480, y: 270, vx: 0, vy: 0 };
    this.redScore = 0;
    this.blueScore = 0;
    this.goalMessage = "";
    this.goalTimer = 0;
    this.loop = null;
  }

  startLoop() {
    if (this.loop) return;

    this.loop = setInterval(() => {
      this.update();
    }, 1000 / 30);
  }

  stopLoop() {
    if (this.loop) {
      clearInterval(this.loop);
      this.loop = null;
    }
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    server.accept();

    const id = String(this.nextId++);
    const redCount = Object.values(this.players)
      .filter(p => p.team === "red").length;
    const blueCount = Object.values(this.players)
      .filter(p => p.team === "blue").length;

    const team = redCount <= blueCount ? "red" : "blue";

    this.players[id] = {
      id,
      name: "Oyuncu " + id,
      team,
      x: team === "red" ? 180 : 780,
      y: 90 + (Object.keys(this.players).length % 5) * 90,
      up: false,
      down: false,
      left: false,
      right: false,
      shoot: false
    };

    this.clients.set(id, server);

    server.send(JSON.stringify({
      type: "welcome",
      id,
      team
    }));

    server.addEventListener("message", event => {
      try {
        const data = JSON.parse(event.data);
        const player = this.players[id];
        if (!player) return;

        if (data.type === "input") {
          player.up = !!data.up;
          player.down = !!data.down;
          player.left = !!data.left;
          player.right = !!data.right;
          player.shoot = !!data.shoot;
        }

        if (data.type === "name") {
          player.name = String(data.name || "Oyuncu")
            .slice(0, 14);
        }
      } catch {}
    });

    const removePlayer = () => {
      this.clients.delete(id);
      delete this.players[id];

      if (this.clients.size === 0) {
        this.stopLoop();
      } else {
        this.broadcast();
      }
    };

    server.addEventListener("close", removePlayer);
    server.addEventListener("error", removePlayer);

    this.startLoop();
    this.broadcast();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  update() {
    const players = Object.values(this.players);

    for (const p of players) {
      let dx = Number(p.right) - Number(p.left);
      let dy = Number(p.down) - Number(p.up);
      const length = Math.hypot(dx, dy) || 1;

      p.x = Math.max(30, Math.min(930, p.x + dx / length * 4));
      p.y = Math.max(30, Math.min(510, p.y + dy / length * 4));

      if (p.shoot && Math.hypot(p.x - this.ball.x, p.y - this.ball.y) < 48) {
        const angle = Math.atan2(this.ball.y - p.y, this.ball.x - p.x);
        this.ball.vx = Math.cos(angle) * 11;
        this.ball.vy = Math.sin(angle) * 11;
      }
    }

    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        const a = players[i];
        const b = players[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distance = Math.hypot(dx, dy);

        if (distance < 38) {
          if (distance === 0) {
            dx = 1;
            distance = 1;
          }

          const overlap = (38 - distance) / 2;
          const nx = dx / distance;
          const ny = dy / distance;

          a.x -= nx * overlap;
          a.y -= ny * overlap;
          b.x += nx * overlap;
          b.y += ny * overlap;
        }
      }
    }

    this.ball.x += this.ball.vx;
    this.ball.y += this.ball.vy;

    this.ball.vx *= 0.985;
    this.ball.vy *= 0.985;

    if (this.ball.y >= 226 && this.ball.y <= 314 &&
        this.ball.x <= 10) {
      this.score("blue");
    } else if (this.ball.y >= 226 && this.ball.y <= 314 &&
               this.ball.x >= 950) {
      this.score("red");
    } else {
      if (this.ball.x < 21) {
        this.ball.x = 21;
        this.ball.vx = Math.abs(this.ball.vx) * 0.8;
      }
      if (this.ball.x > 939) {
        this.ball.x = 939;
        this.ball.vx = -Math.abs(this.ball.vx) * 0.8;
      }
    }

    if (this.ball.y < 21) {
      this.ball.y = 21;
      this.ball.vy = Math.abs(this.ball.vy) * 0.8;
    }

    if (this.ball.y > 519) {
      this.ball.y = 519;
      this.ball.vy = -Math.abs(this.ball.vy) * 0.8;
    }

    if (this.goalTimer > 0) this.goalTimer--;

    this.broadcast();
  }

  score(team) {
    if (team === "red") this.redScore++;
    else this.blueScore++;

    this.goalMessage = team === "red" ? "KIRMIZI TAKIM GOL!" : "MAVİ TAKIM GOL!";
    this.goalTimer = 90;
    this.ball = { x: 480, y: 270, vx: 0, vy: 0 };
  }

  broadcast() {
    const message = JSON.stringify({
      type: "state",
      players: Object.values(this.players),
      ball: this.ball,
      redScore: this.redScore,
      blueScore: this.blueScore,
      goalMessage: this.goalTimer > 0 ? this.goalMessage : ""
    });

    for (const [id, socket] of this.clients) {
      try {
        socket.send(message);
      } catch {
        this.clients.delete(id);
        delete this.players[id];
      }
    }
  }
}
